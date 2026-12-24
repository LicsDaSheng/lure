import { FAILSAFE_SCHEMA, load } from 'js-yaml';

// 只将可归因到单个文件的错误显示在跳过列表中，不暴露解析器附带的原文。
export class SkillIssue extends Error {}

function checkKeys(value: unknown) {
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    if (['__proto__', 'prototype', 'constructor', '<<'].includes(key))
      throw new SkillIssue('不安全的元数据字段');
    checkKeys(item);
  }
}

function metadata(header: string) {
  let value: unknown;
  try {
    value = load(header, {
      schema: FAILSAFE_SCHEMA,
      maxDepth: 8,
      maxTotalMergeKeys: 0,
      listener(_, state) {
        // 禁用锚点，别名无法复用标量、构成环或放大集合。
        if (state.anchor) throw new SkillIssue('元数据不支持 YAML 锚点与别名');
      },
    });
  } catch (error) {
    if (error instanceof SkillIssue) throw error;
    throw new SkillIssue('YAML 元数据无效或嵌套过深');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new SkillIssue('元数据必须为键值对');
  checkKeys(value);
  return value as Record<string, unknown>;
}

export function parseSkill(bytes: Uint8Array, folderName: string) {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new SkillIssue('不是有效的 UTF-8 文件');
  }
  if (text.includes('\0')) throw new SkillIssue('文件含空字符');
  const start = /^---[ \t]*\r?\n/.exec(text);
  if (!start) throw new SkillIssue('缺少 YAML 元数据');
  const rest = text.slice(start[0].length);
  const end = /^---[ \t]*(?:\r?\n|$)/m.exec(rest);
  if (!end) throw new SkillIssue('YAML 元数据未结束');
  const fields = metadata(rest.slice(0, end.index));
  const rawName = Object.hasOwn(fields, 'name') ? fields.name : folderName;
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (!name || name.length > 128 || /[\0\r\n]/.test(name))
    throw new SkillIssue('名称须为 1–128 个字符的单行文本');
  const description =
    typeof fields.description === 'string' ? fields.description.trim() : '';
  if (!description || description.length > 1024 || description.includes('\0'))
    throw new SkillIssue('描述须为 1–1024 个字符的文本');
  const flag = fields['disable-model-invocation'];
  const manual = typeof flag === 'string' ? flag.toLowerCase() : flag;
  if (manual !== undefined && manual !== 'true' && manual !== 'false')
    throw new SkillIssue('disable-model-invocation 须为 true 或 false');
  const body = rest.slice(end.index + end[0].length);
  if (!body.trim()) throw new SkillIssue('正文不能为空');
  return { name, description, manual: manual === 'true', body };
}
