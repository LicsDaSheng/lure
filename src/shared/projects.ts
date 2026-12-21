import { z } from 'zod';

export const projectStatus = z.enum(['active', 'archived']);
export type ProjectStatus = z.infer<typeof projectStatus>;
export const project = z.strictObject({
  id: z.string().min(1),
  path: z.string().min(1),
  name: z.string().min(1),
  machine: z.strictObject({ id: z.uuid(), name: z.string().min(1) }).optional(),
});
export const projectList = z.strictObject({ projects: z.array(project) });
export const projectSelection = z.strictObject({ project: project.nullable() });
export type Project = z.infer<typeof project>;

const workspaceFields = { id: z.uuid(), path: z.string().min(1) };
const worktree = z.strictObject({
  ...workspaceFields,
  kind: z.literal('worktree'),
  // The index stores the initial branch; workspace options show the current checkout.
  branch: z.string().min(1),
});
export const workspace = z.discriminatedUnion('kind', [
  z.strictObject({
    ...workspaceFields,
    kind: z.literal('local'),
    branch: z.null(),
  }),
  worktree,
]);
export type Workspace = z.infer<typeof workspace>;
export const workspaceOptions = z.strictObject({
  branches: z.array(z.string()),
  worktrees: z.array(worktree),
});
export type WorkspaceOptions = z.infer<typeof workspaceOptions>;
// Omitted means the project's local workspace. Paths are never input.
export const workspaceChoice = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('new'),
    base: z.string().min(1).max(1024).optional(),
  }),
  z.strictObject({ kind: z.literal('existing'), id: z.uuid() }),
]);
export type WorkspaceChoice = z.infer<typeof workspaceChoice>;

const count = z.int().nonnegative();
export const gitStatus = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('not-repository') }),
  z.strictObject({ state: z.literal('unavailable') }),
  z.strictObject({
    state: z.literal('repository'),
    workspace: worktree.optional(),
    name: z.string().min(1),
    branch: z.string().min(1),
    ahead: count,
    behind: count,
    changedFiles: count,
    changes: z.strictObject({
      modified: count,
      added: count,
      deleted: count,
      renamed: count,
      conflicted: count,
      staged: count,
      unstaged: count,
      untracked: count,
    }),
  }),
]);
export type GitStatus = z.infer<typeof gitStatus>;
