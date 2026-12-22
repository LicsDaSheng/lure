export function fileQuery(draft: string) {
  return draft.match(/(?:^|\s)@([^\s@"]{0,256})$/)?.[1];
}

// 只在边界完整匹配时省略工作区前缀。POSIX 文件名里的反斜杠不是分隔符。
export function localReference(path: string, root?: string) {
  if (!root) return path;
  const normalize = (value: string) =>
    root.startsWith('/') ? value : value.replaceAll('\\', '/');
  const prefix = `${normalize(root).replace(/\/$/, '')}/`;
  const file = normalize(path);
  return file.startsWith(prefix) ? file.slice(prefix.length) : path;
}

export function insertFileReferences(
  draft: string,
  paths: string[],
  start: number,
  end: number,
) {
  const before = draft.slice(0, start);
  const after = draft.slice(end);
  const refs = paths.map((path) => `@${JSON.stringify(path)}`).join(' ');
  const left = before && !/\s$/.test(before) ? ' ' : '';
  const right = /^\s/.test(after) ? '' : ' ';
  const prefix = `${before}${left}${refs}${right}`;
  return { draft: prefix + after, caret: prefix.length };
}

export function insertFileReference(draft: string, path: string) {
  const query = fileQuery(draft);
  const end = draft.length;
  const start = query === undefined ? end : end - query.length - 1;
  return insertFileReferences(draft, [path], start, end).draft;
}
