import { readFileSync, writeFileSync } from 'node:fs';
import { selectBase, stable } from './release-patches.mjs';

const platforms = {
  'macos-arm64.dmg': 'macOS · Apple 芯片',
  'macos-x64.dmg': 'macOS · Intel 芯片',
  'windows-x64.exe': 'Windows · x64',
};

export function parseNotes(tag, version, markdown) {
  if (!version || stable.exec(tag)?.[1] !== version)
    throw Error(`标签 ${tag} 与 package.json 版本 ${version} 不匹配`);
  const prefix = `# Lure ${version} — `;
  const [heading, ...lines] = markdown.trim().split(/\r?\n/);
  const body = lines.join('\n').trim();
  const content = body.replace(/<!--[\s\S]*?-->|^#+ .*$/gm, '').trim();
  if (!heading.startsWith(prefix) || !heading.slice(prefix.length).trim())
    throw Error(`发布说明首行应为「${prefix}本版亮点」`);
  if (
    !/[\p{L}\p{N}]/u.test(content) ||
    /\b(TODO|TBD|FIXME)\b|待(填写|补充|编写)|\{\{.*?\}\}/i.test(markdown)
  )
    throw Error(`请填写 ${version} 的发布说明，不能留空或使用模板占位符`);
  return { tag, version, title: heading.slice(2).trim(), body };
}

export function renderBody(notes, repo, releases, files) {
  const { tag, version, body } = notes;
  const url = `https://github.com/${repo}`;
  const link = (name) => `[${name}](${url}/releases/download/${tag}/${name})`;
  const rows = Object.entries(platforms).map(([target, label]) => {
    const name = `Lure-${version}-${target}`;
    if (!files.includes(name)) throw Error(`校验清单中缺少安装包：${name}`);
    return `| ${label} | ${link(name)} |`;
  });
  const lines = [
    body,
    '',
    '## 下载安装',
    '',
    '| 系统与芯片 | 完整安装包 |',
    '| --- | --- |',
    ...rows,
    '',
    '<details>',
    '<summary>校验安装包与手动更新</summary>',
    '',
    `请将安装包的 SHA-256 与 [校验清单](${url}/releases/download/${tag}/SHA256SUMS) 中的同名文件对照。`,
    'macOS 使用 `shasum -a 256 文件名`，Windows PowerShell 使用 `Get-FileHash 文件名 -Algorithm SHA256`。',
  ];
  const patches = files.filter((name) => name.endsWith('.patch.zst'));
  if (patches.length) {
    lines.push(
      '',
      '已有补丁起始版本的**原始安装包**时，可下载匹配系统和芯片的增量补丁。否则请直接下载完整安装包。',
      '',
      ...patches.map((name) => `- ${link(name)}`),
      '',
      '安装 zstd 后，将下列命令中的旧安装包、补丁和新安装包替换为实际文件名，执行后再校验新安装包：',
      '',
      '```sh',
      'zstd -d -M1024MB --patch-from=旧安装包 补丁 -o 新安装包',
      '```',
    );
  }
  lines.push('', '</details>');
  const previous = selectBase(releases, version);
  if (previous) {
    const range = `${previous.tag}...${tag}`;
    lines.push('', `[查看全部代码变更：${range}](${url}/compare/${range})`);
  }
  return `${lines.join('\n')}\n`;
}

// 无历史文件时只校验；CI 生成补丁后复用同一份 Release 列表，不再请求 API。
if (process.argv[1] === import.meta.filename) {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
  const [tag = version, history] = process.argv.slice(2);
  const source = readFileSync(`release-notes/${version}.md`, 'utf8');
  const notes = parseNotes(tag, version, source);
  if (history) {
    const repo = process.env.GITHUB_REPOSITORY;
    if (!repo) throw Error('缺少 GITHUB_REPOSITORY');
    const releases = JSON.parse(readFileSync(history, 'utf8')).flat();
    const files = readFileSync('updates/SHA256SUMS', 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((line) => line.split('  ')[1]);
    const body = renderBody(notes, repo, releases, files);
    writeFileSync('updates/RELEASE_TITLE', notes.title);
    writeFileSync('updates/RELEASE.md', body);
  }
  console.log(`发布说明校验通过：${notes.title}`);
}
