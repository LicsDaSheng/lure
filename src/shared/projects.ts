import { z } from 'zod';

export const projectStatus = z.enum(['active', 'archived']);
export type ProjectStatus = z.infer<typeof projectStatus>;
export const project = z.strictObject({
  id: z.string().min(1),
  path: z.string().min(1),
  name: z.string().min(1),
});
export const projectList = z.strictObject({ projects: z.array(project) });
export const projectSelection = z.strictObject({ project: project.nullable() });
export type Project = z.infer<typeof project>;

const count = z.int().nonnegative();
export const gitStatus = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('not-repository') }),
  z.strictObject({ state: z.literal('unavailable') }),
  z.strictObject({
    state: z.literal('repository'),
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
