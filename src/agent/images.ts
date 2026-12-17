import type { Api, Model } from '@earendil-works/pi-ai';
import type { UserInput } from '@earendil-works/pi-durable';
import { fitImage } from '@earendil-works/pi-durable/images/fit';
import { createNodePiImages } from '@earendil-works/pi-durable/images/pi-images/node';
import { imageLimits } from '@earendil-works/pi-durable/tools';
import { type ChatImage, chatImage, imageType } from '../shared/chat';

// Durable starts its worker on first use and frees the WASM heap after idle.
const processor = createNodePiImages();

export async function withImages(
  text: string,
  images: ChatImage[],
  model: Model<Api> | undefined,
  signal: AbortSignal,
): Promise<UserInput> {
  if (!model?.input.includes('image')) throw Error('当前模型不支持图片输入');
  const limits = imageLimits(model);
  const content: Exclude<UserInput, string> = [];
  if (text.trim()) content.push({ type: 'text', text });
  // Decode sequentially. Never commit an omitted or broken picture as a successful send.
  for (const { data, mimeType } of images) {
    signal.throwIfAborted();
    const result = await fitImage(
      Buffer.from(data, 'base64'),
      mimeType,
      limits,
      await processor,
    );
    if (
      result.kind !== 'fitted' ||
      !imageType.safeParse(result.image.mimeType).success
    )
      throw Error('无法处理图片');
    content.push(result.image);
  }
  signal.throwIfAborted();
  return content;
}

// No bytes in progress frames, queued summaries or transcript pages.
export function userSummary(content: UserInput) {
  if (typeof content === 'string') return { text: content };
  let text = '';
  let imageCount = 0;
  for (const part of content) {
    if (part.type === 'text') text += part.text;
    else if (part.type === 'image') imageCount++;
  }
  return { text, ...(imageCount && { imageCount }) };
}

export function userImage(content: UserInput | undefined, index: number) {
  if (content && typeof content !== 'string') {
    const image = content.filter((part) => part.type === 'image')[index];
    if (image)
      return chatImage.parse({ mimeType: image.mimeType, data: image.data });
  }
  throw Error('图片不存在');
}
