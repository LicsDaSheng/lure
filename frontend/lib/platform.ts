/** 桌面 WebView 的宿主平台；网页预览采用相同的布局。 */
export function isMacOS(): boolean {
  return /^Mac/.test(navigator.platform);
}
