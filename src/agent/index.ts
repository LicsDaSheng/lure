import { workerCommand } from '../shared/ipc';
import { probe } from './runtime';

const port = process.parentPort;
async function start() {
  const path = process.argv[2];
  if (!path) throw Error('缺少验证目录');
  const { calls, text } = await probe(path);
  if (calls !== 1 || text !== '离线验证成功') throw Error('历史验证失败');
  port.on('message', ({ data }) => {
    const parsed = workerCommand.safeParse(data);
    if (!parsed.success) return;
    const cmd = parsed.data;
    if (cmd.type === 'close') process.exit(0);
    else port.postMessage({ type: 'pong', requestId: cmd.requestId });
  });
  port.postMessage({ type: 'ready' });
}
start().catch(() => {
  console.error('Agent 离线自检失败');
  process.exit(1);
});
