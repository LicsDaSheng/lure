import type { Layout, Row } from './conversation-model';
import { withSkillLabels } from './skill-labels';

// Only a committed assistant row at the very end of a turn can be a final answer.
export function finalAnswer(turn: Row[], answering?: string) {
  const last = turn.findLast((row) => row.role !== 'compaction');
  const final = last?.content.read();
  if (final?.role === 'assistant' && final.sender) return undefined;
  return last?.role === 'assistant' && last.id !== answering ? last : undefined;
}

export function navigationTurns(layout: Layout) {
  return layout.turns.flatMap((turn, index) => {
    const first = turn[0]?.content.read();
    // A truncated page can start halfway through a turn with no question to jump to.
    if (first?.role !== 'user') return [];
    const answer = finalAnswer(turn, layout.answering);
    return [
      {
        id: first.id,
        number: index + 1,
        question: withSkillLabels(first.text, first.skills) || '图片消息',
        answer: answer?.content.read().text,
        generating: layout.running && turn === layout.turns.at(-1) && !answer,
      },
    ];
  });
}

export type NavigationTurn = ReturnType<typeof navigationTurns>[number];
