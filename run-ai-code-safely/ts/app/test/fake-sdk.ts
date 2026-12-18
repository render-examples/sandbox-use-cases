// An in-memory stand-in for `new Render().sandboxes`, with just the calls the runner makes.
// Tests script what the user's code does when it runs, then inspect what happened.
import {
  type SandboxCreateInput,
  type SandboxExecEvent,
  type SandboxesClient,
  SandboxNotFoundError,
} from "@renderinc/sdk";

type Script = (command: string, signal?: AbortSignal) => AsyncGenerator<SandboxExecEvent>;

type FakeSandbox = SandboxCreateInput & { id: string; status: string };

export class FakeSandboxes {
  sandboxes = new Map<string, FakeSandbox>();
  calls: string[] = [];
  execs: string[] = [];
  /** path → content, for every upload. */
  uploads = new Map<string, string>();
  /** Files the "guest" left in /out: path relative to /out → content. */
  out = new Map<string, string>();
  /** Thrown by `upload`, if set. */
  uploadError?: Error;
  /** Thrown by `terminate`, if set. Cleanup must swallow it. */
  terminateError?: Error;
  /** What `python3 /work/main.py` does. Default: prints a line and exits 0. */
  userCode: Script = async function* () {
    yield { type: "output", stream: "stdout", data: "hello from the sandbox\n" };
    yield { type: "exit", exit_code: 0 };
  };

  asClient(): SandboxesClient {
    return this as unknown as SandboxesClient;
  }

  live(): string[] {
    return [...this.sandboxes.values()].filter((s) => s.status !== "terminated").map((s) => s.id);
  }

  /** The input the runner passed to the one `create()` call. */
  created(): FakeSandbox {
    const [sandbox] = this.sandboxes.values();
    if (!sandbox) throw new Error("no sandbox was created");
    return sandbox;
  }

  async create(input: SandboxCreateInput) {
    this.calls.push("create");
    const sandbox = { ...input, id: `sbx-${this.sandboxes.size + 1}`, status: "running" };
    this.sandboxes.set(sandbox.id, sandbox);
    return sandbox;
  }

  async list({ name }: { name?: string }) {
    return [...this.sandboxes.values()]
      .filter((s) => s.name === name)
      .map((sandbox) => ({ sandbox, cursor: sandbox.id }));
  }

  async get(id: string) {
    const sandbox = this.sandboxes.get(id);
    if (!sandbox || sandbox.status === "terminated") throw new SandboxNotFoundError(`sandbox ${id} not found`, 404);
    return sandbox;
  }

  async terminate(id: string) {
    this.calls.push(`terminate ${id}`);
    if (this.terminateError) throw this.terminateError;
    const sandbox = this.sandboxes.get(id);
    if (sandbox) sandbox.status = "terminated";
  }

  async upload(_id: string, path: string, data: string | Buffer) {
    this.calls.push(`upload ${path}`);
    if (this.uploadError) throw this.uploadError;
    this.uploads.set(path, String(data));
  }

  async download(_id: string, path: string, _ownerId?: string, options?: { maxSizeBytes?: number }) {
    this.calls.push(`download ${path}`);
    const content = this.out.get(path.replace(/^\/out\//, ""));
    if (content === undefined) throw new Error(`no such file ${path}`);
    const data = Buffer.from(content);
    if (options?.maxSizeBytes !== undefined && data.length > options.maxSizeBytes) throw new Error("too large");
    return { data, size: data.length };
  }

  exec(_id: string, command: string, _ownerId?: string, signal?: AbortSignal) {
    this.execs.push(command);
    const events = this.script(command, signal);
    const execution = Object.assign(events, {
      result: async () => {
        let stdout = "";
        let stderr = "";
        let exitCode = -1;
        for await (const event of events) {
          if (event.type === "exit") exitCode = event.exit_code;
          else if (event.stream === "stderr") stderr += event.data;
          else stdout += event.data;
        }
        return { stdout, stderr, exitCode };
      },
    });
    const promise = Promise.resolve(execution);
    return Object.assign(promise, { result: () => promise.then((e) => e.result()) });
  }

  private script(command: string, signal?: AbortSignal): AsyncGenerator<SandboxExecEvent> {
    if (command.includes("python3 /work/main.py")) return this.userCode(command, signal);
    const out = this.out;
    return (async function* () {
      if (command.startsWith("find /out")) {
        const listing = [...out].map(([path, content]) => `${Buffer.byteLength(content)}\t${path}\0`).join("");
        if (listing) yield { type: "output", stream: "stdout", data: listing };
      }
      yield { type: "exit", exit_code: 0 } as SandboxExecEvent;
    })();
  }
}
