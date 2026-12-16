// Electron 40 内置 Node 24.14；项目的 Node 22 类型尚未声明此 API。
import 'node:http';

declare module 'node:http' {
  function setGlobalProxyFromEnv(env?: NodeJS.ProcessEnv): () => void;
}
