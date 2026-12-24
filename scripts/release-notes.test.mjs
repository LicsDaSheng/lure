import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { parseNotes, renderBody } from './release-notes.mjs';

const version = '0.10.0';
const tag = `v${version}`;
const title = `Lure ${version} — 从失败处继续`;
const body = '重试失败时，可以切换模型。';
const source = `# ${title}\r\n\r\n${body}\r\n`;
const notes = parseNotes(tag, version, source);
const files = [
  'Lure-0.10.0-macos-arm64.dmg',
  'Lure-0.10.0-macos-x64.dmg',
  'Lure-0.10.0-windows-x64.exe',
];

it('标题与正文分离，标签可带 v，清单文件名和标题使用裸版本号', () => {
  expect(notes).toEqual({ tag, version, title, body });
  expect(parseNotes(version, version, source).title).toBe(title);
  expect(() => parseNotes('0.9.9', version, source)).toThrow('不匹配');
  expect(() => parseNotes('0.10.0-rc', version, source)).toThrow();
  expect(() =>
    parseNotes(tag, version, source.replace(version, '0.9.0')),
  ).toThrow();
});

it.each([
  '',
  '   ',
  '## 空章节',
  '<!-- 草稿 -->',
  'TODO',
  '待补充',
  '{{摘要}}',
])('拒绝空内容或模板占位符：%s', (text) => {
  expect(() => parseNotes(tag, version, `# ${title}\n\n${text}`)).toThrow();
});

it('首次发布只链接完整安装包与校验清单，不展示不存在的补丁、基线或重复标题', () => {
  const md = renderBody(notes, 'example/lure', [], files);
  for (const file of [...files, 'SHA256SUMS']) {
    expect(md).toContain(
      `https://github.com/example/lure/releases/download/${tag}/${file}`,
    );
  }
  expect(md).not.toContain(title);
  expect(md).not.toContain('/compare/');
  expect(md).not.toContain('zstd');
  expect(() => renderBody(notes, 'example/lure', [], files.slice(1))).toThrow(
    files[0],
  );
});

it('模拟标签校验和补丁生成后的第二次调用，比较基线与补丁基线相互独立', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'lure-notes-'));
  const script = join(import.meta.dirname, 'release-notes.mjs');
  const run = (...args) =>
    spawnSync(process.execPath, [script, ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, GITHUB_REPOSITORY: 'example/lure' },
    });
  try {
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({ version }));
    mkdirSync(join(cwd, 'release-notes'));
    expect(run(tag).status).not.toBe(0);
    writeFileSync(join(cwd, `release-notes/${version}.md`), source);
    expect(run(tag).status).toBe(0);
    const releases = [
      [{ tag_name: '0.11.0' }, { tag_name: '0.9.9', prerelease: true }],
      [
        { tag_name: '0.9.8', draft: true },
        { tag_name: '0.9.0' },
        { tag_name: 'v0.9.2' },
      ],
    ];
    writeFileSync(join(cwd, 'history.json'), JSON.stringify(releases));
    const output = join(cwd, 'updates');
    mkdirSync(output);
    const patch = 'Lure-0.9.0-to-0.10.0-windows-x64.exe.patch.zst';
    const checksums = [...files, `${files[0]}.blockmap`, patch]
      .map((name) => `${'0'.repeat(64)}  ${name}\n`)
      .join('');
    writeFileSync(join(output, 'SHA256SUMS'), checksums);
    const result = run(tag, 'history.json');
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(output, 'RELEASE_TITLE'), 'utf8')).toBe(title);
    const md = readFileSync(join(output, 'RELEASE.md'), 'utf8');
    expect(md).toContain(body);
    expect(md).toContain(`/compare/v0.9.2...${tag}`);
    expect(md).toContain(`/download/${tag}/${patch}`);
    expect(md).toContain('zstd -d');
    expect(md).not.toContain('blockmap');
    expect(readFileSync(join(output, 'SHA256SUMS'), 'utf8')).toBe(checksums);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
