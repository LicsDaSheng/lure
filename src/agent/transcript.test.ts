import { expect, test } from 'vitest';
import { thoughtOf } from './transcript';

test('仅合并可见的思考文本，不传递签名、脱敏块或空白占位', () => {
  const hidden = [
    { type: 'thinking' as const, thinking: '不可见', redacted: true },
    { type: 'thinking' as const, thinking: '  ', thinkingSignature: 'opaque' },
  ];
  expect(thoughtOf({ timestamp: 123, content: hidden })).toBeUndefined();
  expect(
    thoughtOf({
      timestamp: 123,
      content: [
        {
          type: 'thinking',
          thinking: '第一段',
          thinkingSignature: 'signature',
        },
        ...hidden,
        { type: 'thinking', thinking: '第二段' },
        { type: 'text', text: '回答' },
      ],
    }),
  ).toEqual({ id: 'thought:123', role: 'thought', text: '第一段\n\n第二段' });
});
