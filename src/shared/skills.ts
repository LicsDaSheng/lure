import { z } from 'zod';

export const maxSkills = 4;
export const maxSkillBytes = 32 * 1024;
export const maxSkillTotalBytes = 64 * 1024;
export const maxSkillFiles = 256;

// 与 ~/.agents/skills 共用用户技能开关。按此顺序查找，已有同名技能优先。
export const compatibleSkillSources = [
  { folder: '.claude', name: 'Claude Code' },
  { folder: '.codex', name: 'Codex' },
  { folder: '.dsh', name: 'DeepSeek Harness' },
  { folder: '.hermes', name: 'Hermes' },
] as const;

export const skillPolicy = z.strictObject({
  user: z.boolean(),
  project: z.boolean(),
  roam: z.boolean(),
});
export type SkillPolicy = z.infer<typeof skillPolicy>;
export const skillPatch = z.strictObject({
  user: z.boolean().nullish(),
  project: z.boolean().nullish(),
  roam: z.boolean().nullish(),
});
export type SkillPatch = z.infer<typeof skillPatch>;
export const skillSettings = z.strictObject({
  global: skillPolicy,
  overrides: skillPatch,
  effective: skillPolicy,
});
export type SkillSettings = z.infer<typeof skillSettings>;

// 消息只接受发现结果的身份，不接受读取路径或由渲染进程拼装的指令。
const source = z.enum(['user', 'project']);
export const skillRef = z.strictObject({
  id: z.string().regex(/^[0-9a-f]{64}$/),
  name: z
    .string()
    .min(1)
    .max(128)
    .refine((name) => !!name.trim() && !/[\0\r\n]/.test(name)),
  source,
});
export type SkillRef = z.infer<typeof skillRef>;
export const skillRefs = z
  .array(skillRef)
  .min(1)
  .max(maxSkills)
  .refine(
    (items) =>
      new Set(items.map((item) => item.name)).size === items.length &&
      new Set(items.map((item) => item.id)).size === items.length,
  );
export const skillInfo = skillRef.extend({
  description: z.string().min(1).max(1024),
  path: z.string().min(1).max(4096),
  manual: z.boolean(),
});
export type SkillInfo = z.infer<typeof skillInfo>;
export const skillListing = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('ready'),
    skills: z.array(skillInfo).max(maxSkillFiles),
    skipped: z
      .array(z.strictObject({ path: z.string(), source, reason: z.string() }))
      .max(maxSkillFiles),
  }),
  z.strictObject({ status: z.literal('failed'), reason: z.string() }),
]);
export type SkillListing = z.infer<typeof skillListing>;

export const skillError = z.enum(['skill', 'skill_budget']);
export class SkillFailure extends Error {
  constructor(readonly code: z.infer<typeof skillError> = 'skill') {
    super(
      code === 'skill_budget'
        ? `技能文件总计超过 ${maxSkillTotalBytes / 1024} KiB`
        : code,
    );
  }
}
