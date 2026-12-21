import type { Extension } from '@earendil-works/pi-durable';
import { CodingTools } from '@earendil-works/pi-durable/tools';
import { subagents } from '../../plugins/subagents/worker';
import type { ProjectContext } from '../shared/chat';
import { codemode } from './codemode';
import { type NoteAccess, noteTools } from './notes';

// Registry 与 root.configure 共用同一批注册项。
export function projectTools(
  project?: ProjectContext,
  notes?: NoteAccess,
  mcp?: Extension,
) {
  const extensions: Extension[] = project ? [CodingTools] : [];
  if (mcp) extensions.push(mcp);
  const knowledge = !!(project?.agentKnowledge && notes);
  if (project && notes)
    extensions.push({ name: 'lure.notes', tools: noteTools(notes, knowledge) });
  const tools = extensions.flatMap((ext) => ext.tools ?? []);
  if (project) {
    const agents = subagents(tools, project);
    extensions.push(agents.extension);
    tools.push(agents.tool);
  }
  const runtime = project
    ? codemode(new Set(tools.map((tool) => tool.name)))
    : undefined;
  if (runtime) {
    extensions.unshift(runtime.extension);
    extensions.push(runtime.policy);
    tools.push(...(runtime.extension.tools ?? []));
  }
  return {
    extensions,
    tools,
    close: async () => runtime?.close(),
  };
}
export type ProjectToolPlan = ReturnType<typeof projectTools>;
