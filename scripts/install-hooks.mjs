import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';

// Source archives have no Git metadata. Keep existing hooks in charge on
// checkouts with their own hooksPath or non-sample hooks.
if (existsSync('.git')) {
  const git = (...args) =>
    execFileSync('git', args, { encoding: 'utf8' }).trim();
  const hooks = git('rev-parse', '--git-path', 'hooks');
  if (hooks !== '.githooks') {
    const configured = git('config', '--list', '--name-only')
      .split('\n')
      .includes('core.hookspath');
    if (
      configured ||
      (existsSync(hooks) &&
        readdirSync(hooks).some((name) => !name.endsWith('.sample')))
    ) {
      console.warn(
        '已保留现有 Git 钩子。请在 pre-commit 中调用 node scripts/frontend-gate.mjs --staged',
      );
    } else {
      git('config', '--local', 'core.hooksPath', '.githooks');
    }
  }
}
