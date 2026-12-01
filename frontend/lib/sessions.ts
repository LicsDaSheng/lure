export interface GridSize {
  columns: number;
  rows: number;
  pixelWidth: number;
  pixelHeight: number;
}
export type RunEvent =
  | { kind: "started" | "cleaned" }
  | { kind: "output"; bytes: number[] }
  | { kind: "exited"; code: number }
  | { kind: "error"; message: string };
export interface Bridge {
  start(
    id: string,
    path: string,
    size: GridSize,
    receive: (event: RunEvent) => void,
  ): Promise<void>;
  stop(id: string): Promise<void>;
  write(id: string, bytes: number[]): Promise<void>;
  resize(id: string, size: GridSize): Promise<void>;
}
export interface Session {
  id: string;
  alive: boolean;
  status: "starting" | "running" | "exited" | "error" | "stopping";
  error?: string;
  code?: number;
}
export class Sessions {
  private entries = new Map<string, Session>();
  private starting = new Map<string, Promise<void>>();
  constructor(
    private bridge: Bridge,
    private changed: () => void,
  ) {}
  get(path: string) {
    return this.entries.get(path);
  }
  async open(
    path: string,
    size: GridSize,
    output: (bytes: Uint8Array) => void,
  ) {
    if (this.entries.has(path)) return;
    const session: Session = {
      id: crypto.randomUUID(),
      alive: false,
      status: "starting",
    };
    this.entries.set(path, session);
    this.changed();
    try {
      const starting = this.bridge.start(session.id, path, size, (event) => {
        if (this.entries.get(path) !== session) return;
        switch (event.kind) {
          case "output":
            output(new Uint8Array(event.bytes));
            return;
          case "started":
            session.alive = true;
            session.status = "running";
            break;
          case "exited":
            session.alive = false;
            session.status = "exited";
            session.code = event.code;
            break;
          case "error":
            session.status = "error";
            session.error = event.message;
            break;
          case "cleaned":
            return;
        }
        this.changed();
      });
      this.starting.set(session.id, starting);
      await starting;
    } catch (error) {
      this.fail(session, error);
    } finally {
      this.starting.delete(session.id);
    }
  }
  private fail(session: Session, error: unknown) {
    session.status = "error";
    session.error = String(error);
    this.changed();
  }
  async close(path: string) {
    const session = this.entries.get(path);
    if (!session) return;
    session.status = "stopping";
    this.changed();
    try {
      const starting = this.starting.get(session.id);
      if (starting) await starting.catch(() => {});
      await this.bridge.stop(session.id);
      if (this.entries.get(path) === session) this.entries.delete(path);
      this.changed();
    } catch (error) {
      this.fail(session, error);
      throw error;
    }
  }
  async restart(
    path: string,
    size: GridSize,
    output: (bytes: Uint8Array) => void,
  ) {
    await this.close(path);
    await this.open(path, size, output);
  }
  async write(path: string, text: string | Uint8Array) {
    const session = this.entries.get(path);
    if (session?.status !== "running") return;
    try {
      await this.bridge.write(
        session.id,
        Array.from(
          typeof text === "string" ? new TextEncoder().encode(text) : text,
        ),
      );
    } catch (error) {
      this.fail(session, error);
    }
  }
  async resize(path: string, size: GridSize) {
    const session = this.entries.get(path);
    if (!session || session.status === "stopping") return;
    try {
      await this.bridge.resize(session.id, size);
    } catch (error) {
      this.fail(session, error);
    }
  }
}
