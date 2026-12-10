export const MAX_CHAT_IMAGES = 8;
export const MAX_CHAT_IMAGE_BYTES = 16 * 1024 * 1024;
export const CHAT_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/bmp",
]);

export function readImageData(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reader.onabort = () =>
      reject(new Error("无法读取剪贴板图片"));
    reader.readAsDataURL(file);
  });
}
