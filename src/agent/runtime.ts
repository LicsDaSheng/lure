import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';

import { offline, selection } from './models';
import { history, openHarness } from './sessions';
export async function probe(dir: string) {
  const source = offline();
  const harness = await openHarness(dir, source, false);
  try {
    // 离线自检不读取用户指令，也不将它们写入临时自检会话。
    const root = await harness.root(ctx, {
      agent: { model: selection, extensions: [] },
    });
    const submission = await root.submit(
      { type: 'input', content: '离线验证' },
      ctx,
    );
    const result = await submission.wait(ctx);
    if (result.status !== 'done') throw Error('验证未完成');
  } finally {
    await harness.close(ctx);
  }
  const [text] = await history(dir, source);
  return { calls: source.count(), text };
}
