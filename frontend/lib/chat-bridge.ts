import { Channel, invoke } from "@tauri-apps/api/core";
import type { ChatBridge, ChatEvent } from "./chat";
export const chatBridge: ChatBridge = {
  start: (id, path, receive) => {
    const events = new Channel<ChatEvent>();
    events.onmessage = receive;
    return invoke("start_chat", { id, path, events });
  },
  send: (id, command) => invoke("send_chat", { id, command }),
  list: (id) => invoke("list_chat_sessions", { id }),
  change: (id, reference, stop) =>
    invoke("change_chat_session", { id, reference, stop }),
  stop: (id) => invoke("stop_terminal", { id }),
};
