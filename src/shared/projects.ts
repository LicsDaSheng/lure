import { z } from 'zod';

export const project = z.strictObject({
  id: z.string().min(1),
  path: z.string().min(1),
  name: z.string().min(1),
});
export const projectList = z.strictObject({ projects: z.array(project) });
export const projectSelection = z.strictObject({ project: project.nullable() });
export type Project = z.infer<typeof project>;
