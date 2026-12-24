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

// 只有明确选择候选时才消费末尾的 @ 查询，不解析正文中的字面量。
export function withoutFileQuery(draft: string) {
  const query = fileQuery(draft);
  return query === undefined ? draft : draft.slice(0, -query.length - 1);
}

export function insertFileReference(draft: string, path: string) {
  const start = withoutFileQuery(draft).length;
  return insertFileReferences(draft, [path], start, draft.length).draft;
}
