// 仅接收 xterm.js 已解析的 OSC 记录，不扫描终端文字。
export class Activity {
  private records = new Map<string, string>();
  get working() {
    return [...this.records.values()].includes("working");
  }
  handle(payload: string): string | undefined {
    if (payload === "?")
      return "\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\";
    if (payload.length > 4096) return;
    const fields = new Map(
      payload.split(":").map((field) => {
        const equal = field.indexOf("=");
        return [field.slice(0, equal), field.slice(equal + 1)];
      }),
    );
    const state = fields.get("state");
    const id = fields.get("id") ?? "";
    if (state === "clear") {
      if (!id) this.records.clear();
      else
        for (const key of this.records.keys())
          if (key === id || key.startsWith(id + "/")) this.records.delete(key);
    } else if (
      state &&
      ["idle", "working", "done", "blocked", "error"].includes(state)
    ) {
      if (this.records.has(id) || this.records.size < 1024)
        this.records.set(id, state);
    }
  }
  prompt() {
    for (const [id, state] of this.records)
      if (state === "working" || state === "blocked") this.records.delete(id);
  }
  reset() {
    this.records.clear();
  }
}
