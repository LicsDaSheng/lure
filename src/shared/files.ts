import { z } from 'zod';

// 工作区文件接口一律使用相对路径，根目录只允许出现在目录查询中。
export const relativeFile = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (path) =>
      !/[\\:]/.test(path) &&
      !path.includes('\0') &&
      path
        .split('/')
        .every(
          (part) => part && part !== '.' && part !== '..' && part !== '.git',
        ),
  );
const scope = { projectId: z.uuid(), workspaceId: z.uuid() };
export const fileRequest = z.discriminatedUnion('action', [
  z.strictObject({
    ...scope,
    action: z.literal('list'),
    path: z.union([z.literal(''), relativeFile]),
  }),
  z.strictObject({ ...scope, action: z.literal('read'), path: relativeFile }),
  z.strictObject({
    ...scope,
    action: z.literal('search'),
    query: z.string().trim().min(1).max(256),
  }),
  z.strictObject({ ...scope, action: z.literal('watch'), token: z.uuid() }),
  z.strictObject({ action: z.literal('stop'), token: z.uuid() }),
]);
export const fileEntry = z.strictObject({
  path: relativeFile,
  directory: z.boolean(),
});
export const fileListing = z.strictObject({
  entries: z.array(fileEntry),
  truncated: z.boolean(),
});
export const fileContent = z.union([
  z.strictObject({
    text: z.string().max(1024 * 1024),
    partial: z.boolean().optional(),
  }),
  z.strictObject({ reason: z.enum(['large', 'binary']) }),
]);
export type FileRequest = z.infer<typeof fileRequest>;
export type FileEntry = z.infer<typeof fileEntry>;
export type FileListing = z.infer<typeof fileListing>;
export type FileContent = z.infer<typeof fileContent>;
export type FileScope = { projectId: string; workspaceId: string };
export interface FileBridge {
  // 仅解析用户选择的系统文件，不提供按任意绝对路径读文件的接口。
  pathForFile(file: File): string;
  list(scope: FileScope, path: string): Promise<FileListing>;
  search(scope: FileScope, query: string): Promise<FileListing>;
  read(scope: FileScope, path: string): Promise<FileContent>;
  watch(scope: FileScope, refresh: () => void, failed: () => void): () => void;
}
