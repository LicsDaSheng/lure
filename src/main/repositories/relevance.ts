import {
  attachmentText,
  excerpt,
  type Material,
  suggestionBudget,
  suggestionLimit,
} from '../../shared/library';
// Literal words for identifiers; overlapping pairs for unsegmented Han text.
export function terms(text: string) {
  const result = new Set<string>();
  for (const token of text
    .normalize('NFKC')
    .toLowerCase()
    .match(/\p{Script=Han}+|[a-z0-9_+#.-]{2,}/gu) ?? []) {
    if (/\p{Script=Han}/u.test(token)) {
      const chars = Array.from(token);
      for (let i = 1; i < chars.length; i++)
        result.add(chars.slice(i - 1, i + 1).join(''));
    } else result.add(token);
  }
  return result;
}
export function overlap(a: Set<string>, b: Set<string>) {
  let matches = 0;
  for (const word of a) if (b.has(word)) matches++;
  return matches / Math.max(1, Math.min(a.size, b.size));
}

const concepts = [
  ['构建', '编译', 'build'],
  ['工作树', 'worktree'],
  ['回滚', 'rollback'],
  ['依赖', 'dependencies'],
  ['备份', 'backup'],
  ['上线', '部署', 'deploy'],
  ['数据库', 'database'],
];
const sensitive =
  /\/(?:users|home|private|var)\/|[a-z]:\\|(?:password|api[_ -]?key|token|secret|客户|凭据|密码)\s*[=:：]|sk-[a-z0-9_-]{10,}|-----BEGIN .*PRIVATE KEY/i;
export function sensitiveKnowledge(
  item: Pick<Material, 'title' | 'abstract' | 'body' | 'applicability'>,
) {
  return sensitive.test(
    `${item.title}\n${item.abstract}\n${item.applicability}\n${item.body}`,
  );
}
function expanded(text: string) {
  const tokens = terms(text);
  for (const group of concepts)
    if (group.some((t) => tokens.has(t) || text.includes(t)))
      for (const t of group) tokens.add(t);
  return tokens;
}
// Advisory only: lexical matches are not proof of applicability or consistency.
export function recommend(query: string, items: Material[]) {
  const tokens = expanded(query.toLowerCase());
  const ranked = items
    .flatMap((item) => {
      if (item.kind !== 'knowledge' || item.removed || sensitiveKnowledge(item))
        return [];
      const full = `${item.title}\n${item.abstract}\n${item.applicability}\n${item.body}`;
      const title = terms(item.title),
        scope = terms(item.applicability);
      const matches = [...terms(full)].filter((t) => tokens.has(t));
      const score = matches.reduce(
        (sum, t) => sum + (title.has(t) ? 3 : scope.has(t) ? 2 : 1),
        0,
      );
      return score >= 3
        ? [{ item, score, reason: matches.slice(0, 4).join('、') }]
        : [];
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.item.updated - a.item.updated ||
        a.item.id.localeCompare(b.item.id),
    );
  const selected: Material[] = [],
    reasons: string[] = [];
  let remaining = suggestionBudget;
  for (const { item, reason } of ranked) {
    const size = attachmentText([excerpt(item)]).length;
    if (size > remaining) continue;
    selected.push(item);
    reasons.push(reason);
    remaining -= size;
    if (selected.length === suggestionLimit) break;
  }
  return { items: selected, total: selected.length, reasons };
}
