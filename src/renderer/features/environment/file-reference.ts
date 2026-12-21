export function fileQuery(draft: string) {
  return draft.match(/(?:^|\s)@([^\s@"]{0,256})$/)?.[1];
}

export function insertFileReference(draft: string, path: string) {
  const query = fileQuery(draft);
  const prefix =
    query === undefined
      ? draft + (!draft || /\s$/.test(draft) ? '' : ' ')
      : draft.slice(0, -1 - query.length);
  return `${prefix}@${JSON.stringify(path)} `;
}
