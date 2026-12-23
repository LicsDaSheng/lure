import type { Locator } from '@playwright/test';

export const png = {
  mimeType: 'image/png' as const,
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
};

export const imagePart = {
  type: 'image_url',
  image_url: { url: `data:image/png;base64,${png.data}` },
};

// 模拟 Chromium 粘贴图片，不替换开发者的系统剪贴板。
export function pasteImage(input: Locator) {
  return input.evaluate((field, encoded) => {
    const data = new DataTransfer();
    const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
    data.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
    field.dispatchEvent(
      new ClipboardEvent('paste', {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, png.data);
}
