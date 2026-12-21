import {
  hostKind,
  int,
  type Link,
  map,
  method,
  nul,
  obj,
  opt,
  remote,
  str,
  union,
  unknown,
} from '@earendil-works/chord';

export const conversationChannel = 'lure:conversation-port';
export const Desktop = hostKind('desktop');
const session = { projectId: str(), sessionId: str(), agentId: opt(int()) };
// Only the isolated preload holds this reference. Payloads also pass through the same
// strict Zod schemas as the original desktop controller; there is no arbitrary invoke method.
export const ConversationReads = remote('lure.conversations', {
  version: 2,
  params: {},
  hostAddress: () => Desktop(),
  state: { active: map(unknown()) },
  methods: {
    history: method(
      obj({
        projectId: str(),
        sessionId: opt(union([str(), nul()])),
        waitFor: opt(str()),
      }),
      unknown(),
    ),
    older: method(obj({ ...session, maxEntryId: int() }), unknown()),
    toolDetail: method(obj({ ...session, request: unknown() }), unknown()),
    image: method(obj({ ...session, ref: unknown() }), unknown()),
  },
});

// Electron's MessagePortMain and Chromium's MessagePort both queue before start().
// Unlike Node's child_process channel, neither implements ipcLink's send/disconnect API.
export function portLink(
  port: { postMessage(bytes: Uint8Array): void; start(): void; close(): void },
  listen: (receive: (data: unknown) => void, close: () => void) => void,
  disconnected?: () => void,
): Link {
  let closed = false;
  let end: (() => void) | undefined;
  function close() {
    if (closed) return;
    closed = true;
    port.close();
    end?.();
    disconnected?.();
  }
  return {
    send(bytes) {
      if (closed) return;
      try {
        port.postMessage(bytes);
      } catch {
        close();
      }
    },
    onMessage(listener) {
      if (closed) return;
      listen((data) => {
        if (closed) return;
        if (data instanceof Uint8Array) listener(data);
        else close();
      }, close);
      port.start();
    },
    onClose(listener) {
      if (closed) listener();
      else end = listener;
    },
    close,
  };
}
