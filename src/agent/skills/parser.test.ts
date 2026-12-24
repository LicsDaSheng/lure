import { expect, it } from 'vitest';
import { parseSkill, SkillIssue } from './parser';

function parse(text: string) {
  return parseSkill(Buffer.from(text), 'fallback');
}

it('解析 BOM、CRLF、折叠描述和手动标记，不改写正文', () => {
  const body = '    示例\r\n---\r\n正文\r\n';
  expect(
    parse(
      `\uFEFF---\r\ndescription: >-\r\n  示例:\r\n  文本\r\ndisable-model-invocation: true\r\nextra: [a,b]\r\n---\r\n${body}`,
    ),
  ).toEqual({
    name: 'fallback',
    description: '示例: 文本',
    manual: true,
    body,
  });
  expect(
    parse(
      '---\nname: " 0 "\ndescription: "a & b * c"\ndisable-model-invocation: false\n---\nx',
    ),
  ).toEqual({
    name: '0',
    description: 'a & b * c',
    manual: false,
    body: 'x',
  });
});

it.each([
  'name: missing-description',
  'description: "  "',
  'description: hello\nname:',
  'description: hello\nname: "a\\nb"',
  'description: []',
  'description: hello\ndisable-model-invocation: wrong',
  'description: one\ndescription: two',
  'description: !unsafe value',
  'description: &text value\nother: *text',
  'description: value\ncycle: &cycle [*cycle]',
  'description: value\nextra: [[[[[[[[[[[[[n]]]]]]]]]]]]]',
  'description: value\nextra: {__proto__: {hidden: true}}',
  'description: value\nextra: [{constructor: {prototype: bad}}]',
  'description: value\n<<: {name: bad}',
  `description: ${'d'.repeat(1025)}`,
  `description: value\nname: ${'n'.repeat(129)}`,
])('拒绝无效字段与不安全 YAML %#', (header) => {
  expect(() => parse(`---\n${header}\n---\nbody`)).toThrow(SkillIssue);
});

it('拒绝无前言、未结束前言、空正文、二进制及非法 UTF-8', () => {
  for (const text of [
    'body',
    '---\ndescription: hi',
    '---\ndescription: hi\n---\n \t\n',
    '---\ndescription: hi\n---\nb\0ody',
  ])
    expect(() => parse(text)).toThrow(SkillIssue);
  expect(() => parseSkill(new Uint8Array([0xff]), 'fallback')).toThrow('UTF-8');
});
