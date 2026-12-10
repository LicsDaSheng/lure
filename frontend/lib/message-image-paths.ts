const imageExtension = /\.(?:png|jpe?g|gif|webp|bmp)$/i;
const drivePath = /^[a-z]:[\\/]/i;
const scheme = /^[a-z][a-z\d+.-]*:/i;
const pathPrefix = /^(?:[\\/]|[^\s\\/]+[\\/])/;
const inlinePaths =
  /`([^`]+)`|"([^"]+)"|'([^']+)'|([^\s`"',，。；、！？：;<>()\[\]{}]+)/g;

export function messageImagePaths(text: string): string[] {
  const files = new Set<string>();
  const add = (value: string) => {
    if (
      value.length > 4096 ||
      !imageExtension.test(value) ||
      /[\x00-\x1f]/.test(value) ||
      value.startsWith("//") ||
      value.startsWith("\\\\") ||
      value.includes("://") ||
      (scheme.test(value) && !drivePath.test(value))
    )
      return false;
    files.add(value);
    return true;
  };
  for (const [raw] of text.matchAll(/[^\r\n]+/g)) {
    const line = raw.trim();
    // 路径单占一行时保留其中的空格和标点，兼容粘贴图片生成的路径。
    const firstToken = line.split(/\s+/, 1)[0];
    if (!(
      (pathPrefix.test(line) || drivePath.test(line)) &&
      (firstToken === line || !imageExtension.test(firstToken)) &&
      add(line)
    )) {
      for (const [, code, doubleQuoted, singleQuoted, token] of line.matchAll(
        inlinePaths,
      )) {
        add(
          code ?? doubleQuoted ?? singleQuoted ?? token.replace(/[.!?]+$/, ""),
        );
        if (files.size >= 8) break;
      }
    }
    if (files.size >= 8) break;
  }
  return [...files];
}
