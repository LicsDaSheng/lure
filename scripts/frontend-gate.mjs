import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { checkSource } from './frontend-rules.mjs';

const supported = /\.(?:css|html?|[cm]?[jt]sx?)$/i;
function git(args, input) {
  return execFileSync('git', args, { input, maxBuffer: 64 * 1024 * 1024 });
}

function* workingFiles() {
  const paths = git([
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--exclude-standard',
  ])
    .toString()
    .split('\0');
  for (const path of new Set(paths)) {
    if (
      supported.test(path) &&
      lstatSync(path, { throwIfNoEntry: false })?.isFile()
    )
      yield [path, readFileSync(path, 'utf8')];
  }
}

// Read the complete index in one batch. Worktree edits and partial staging
// must not change what the hook sees. Git gives blob sizes in bytes.
function* stagedFiles() {
  const entries = git(['ls-files', '-z', '--stage']).toString().split('\0');
  const files = [];
  for (const entry of entries) {
    if (!entry.startsWith('100')) continue;
    const tab = entry.indexOf('\t');
    const path = entry.slice(tab + 1);
    if (supported.test(path))
      files.push({ path, id: entry.slice(0, tab).split(' ')[1] });
  }
  if (!files.length) return;
  const data = git(
    ['cat-file', '--batch'],
    files.map((f) => `${f.id}\n`).join(''),
  );
  let offset = 0;
  for (const { path, id } of files) {
    const end = data.indexOf(10, offset);
    const [oid, type, size] = data.toString('ascii', offset, end).split(' ');
    if (id !== oid || type !== 'blob') throw Error(`无法读取暂存文件 ${path}`);
    offset = end + 1 + Number(size);
    yield [path, data.toString('utf8', end + 1, offset)];
    offset++;
  }
}

const staged = process.argv.includes('--staged');
let count = 0;
for (const [path, source] of staged ? stagedFiles() : workingFiles()) {
  count++;
  for (const error of checkSource(path, source)) {
    console.error(error);
    process.exitCode = 1;
  }
}
if (!process.exitCode)
  console.log(
    `前端门禁通过（${staged ? '暂存快照' : '工作区'}，${count} 个文件）`,
  );
