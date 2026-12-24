import { z } from 'zod';
import { project } from './projects';
import { skillListing, skillPatch, skillPolicy, skillSettings } from './skills';

const word = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.:@-]*$/);
const port = z.int().min(1).max(65535);
const folder = z
  .string()
  .min(1)
  .max(4096)
  .refine((s) => !/[\0\r\n]/.test(s));
const address = z.strictObject({
  name: z.string().trim().min(1).max(80),
  host: word,
  user: word.optional(),
  port: port.optional(),
});
export const sshMachine = address.extend({
  id: z.uuid(),
  revision: z.int().positive(),
  platform: z.enum(['posix', 'windows']),
  home: folder,
});
export type Machine = z.infer<typeof sshMachine>;
// 仅接受用户在 Lure 中配置的完整 argv，不加载仓库提供的启动命令。
export const mcpProgram = z
  .array(
    z
      .string()
      .max(2048)
      .refine((v) => !v.includes('\0')),
  )
  .min(1)
  .max(32)
  .refine((args) => !!args[0]?.trim());
const relative = folder.refine(
  (p) =>
    !p.includes('\\') &&
    !p.includes(':') &&
    p.split('/').every((item) => item && item !== '.' && item !== '..'),
);
const projectTarget = { projectId: z.uuid() };
const scope = {
  ...projectTarget,
  sessionId: z.uuid().optional(),
  workspaceId: z.uuid().optional(),
};
const dimensions = {
  cols: z.int().min(2).max(600),
  rows: z.int().min(2).max(300),
};
const handle = { handle: z.uuid() };
const operations = [
  z.strictObject({ action: z.literal('search'), query: z.string().max(256) }),
  z.strictObject({ action: z.literal('browse'), path: relative.optional() }),
  z.strictObject({ action: z.literal('preview'), path: relative }),
  z.strictObject({ action: z.literal('terminal'), ...dimensions }),
  z.strictObject({ action: z.literal('read'), ...handle }),
  z.strictObject({
    action: z.literal('input'),
    ...handle,
    data: z.string().max(65536),
  }),
  z.strictObject({ action: z.literal('resize'), ...handle, ...dimensions }),
  z.strictObject({ action: z.enum(['detach', 'terminate']), ...handle }),
  z.strictObject({ action: z.literal('forward'), port }),
  z.strictObject({ action: z.literal('forwards') }),
  z.strictObject({ action: z.literal('stopForward'), ...handle }),
] as const;
export const environmentRequest = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list') }),
  z.strictObject({ action: z.literal('openSkills') }),
  z
    .strictObject({
      action: z.literal('skillSettings'),
      projectId: z.uuid().optional(),
      patch: skillPatch.optional(),
    })
    .refine(
      (request) =>
        !!request.projectId ||
        !Object.values(request.patch ?? {}).includes(null),
    ),
  z
    .strictObject({
      action: z.literal('skills'),
      ...scope,
      projectId: z.uuid().optional(),
      refresh: z.boolean().optional(),
    })
    .refine(
      (request) =>
        !(request.sessionId && request.workspaceId) &&
        (!!request.projectId || !(request.sessionId || request.workspaceId)),
    ),
  address.extend({ action: z.literal('scan') }),
  z.strictObject({ action: z.literal('trust'), token: z.uuid() }),
  z.strictObject({ action: z.enum(['remove', 'test']), machineId: z.uuid() }),
  z.strictObject({ action: z.literal('open'), machineId: z.uuid(), folder }),
  z.strictObject({
    action: z.literal('mcp'),
    ...projectTarget,
    argv: mcpProgram.nullable(),
  }),
  z.strictObject({ action: z.literal('program'), ...projectTarget }),
  ...operations.map((op) => op.extend(scope)),
]);
export type EnvironmentRequest = z.infer<typeof environmentRequest>;
export const executionTarget = z.strictObject({
  cwd: folder,
  machine: sshMachine.optional(),
  projectId: z.string().min(1),
  workspaceId: z.string().min(1),
});
export type ExecutionTarget = z.infer<typeof executionTarget>;
const target = { target: executionTarget };
// Worker 只接受主进程解析过的目标。文件树的相对路径与内部 Git / 目录操作分离。
export const environmentJob = z.discriminatedUnion('action', [
  address.extend({ action: z.literal('scan') }),
  z.strictObject({ action: z.literal('trust'), token: z.uuid() }),
  z.strictObject({ action: z.enum(['test', 'forget']), machine: sshMachine }),
  z.strictObject({ action: z.literal('place'), machine: sshMachine, folder }),
  z.strictObject({
    action: z.literal('skills'),
    ...target,
    policy: skillPolicy,
    refresh: z.boolean().optional(),
  }),
  z.strictObject({
    action: z.enum([
      'verify',
      'canonical',
      'mkdir',
      'reserve',
      'readLink',
      'rmdir',
    ]),
    ...target,
  }),
  z.strictObject({
    action: z.literal('git'),
    ...target,
    args: z.array(z.string()),
  }),
  ...operations.map((op) => op.extend(target)),
]);
export type EnvironmentJob = z.infer<typeof environmentJob>;
const entry = z.strictObject({ path: z.string(), directory: z.boolean() });
export const environmentResult = z.strictObject({
  skillSettings: skillSettings.optional(),
  skillListing: skillListing.optional(),
  machines: z.array(sshMachine).optional(),
  machine: sshMachine.optional(),
  project: project.optional(),
  fingerprints: z.array(z.string()).optional(),
  token: z.uuid().optional(),
  text: z.string().optional(),
  entries: z.array(entry).optional(),
  partial: z.boolean().optional(),
  handle: z.uuid().optional(),
  data: z.string().optional(),
  ended: z.boolean().optional(),
  cancelled: z.boolean().optional(),
  forwards: z
    .array(z.strictObject({ port, local: port, handle: z.uuid() }))
    .optional(),
  argv: mcpProgram.nullable().optional(),
});
export type EnvironmentResult = z.infer<typeof environmentResult>;
export type EnvironmentCall = (
  job: EnvironmentJob,
  signal?: AbortSignal,
) => Promise<EnvironmentResult>;
