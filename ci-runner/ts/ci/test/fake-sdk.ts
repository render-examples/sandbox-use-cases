// An in-memory stand-in for `new Render().sandboxes`, with just the calls the runner makes.
// Tests script what each `exec` does and then inspect what happened.
import {
  AbortError,
  type SandboxExecEvent,
  type SandboxesClient,
  SandboxNotFoundError,
  SandboxSnapshotNotFoundError,
} from "@renderinc/sdk";

type Script = (command: string, signal?: AbortSignal) => AsyncGenerator<SandboxExecEvent>;

export class FakeSandboxes {
  groups: { id: string; name: string }[] = [];
  snapshots = new FakeSnapshots(this);
  sandboxes = new Map<
    string,
    { id: string; name?: string; status: string; snapshotName?: string; env?: Record<string, string> }
  >();
  calls: string[] = [];
  execs: string[] = [];
  uploads: string[] = [];
  /** Archive returned for `download(reports)`, if any. */
  reports?: Buffer;
  /** Simulates Ctrl-C after the sandbox exists but before `create()` returns its ID. */
  interruptDuringCreate = false;
  /** What `make test` does. Default: prints a line and exits 0. */
  makeTest: Script = async function* () {
    yield { type: "output", stream: "stdout", data: "tests ran\n" };
    yield { type: "exit", exit_code: 0 };
  };

  asClient(): SandboxesClient {
    return this as unknown as SandboxesClient;
  }

  live(): string[] {
    return [...this.sandboxes.values()].filter((s) => s.status !== "terminated").map((s) => s.id);
  }

  /** Everything fits on the first page, so a cursor (asking for the next page) gets an empty one. */
  async listGroups({ cursor }: { cursor?: string } = {}) {
    if (cursor) return [];
    return this.groups.map((g) => ({ sandboxGroup: g, cursor: g.id }));
  }

  async createGroup({ name }: { name: string }) {
    const group = { id: `sbg-${this.groups.length + 1}`, name };
    this.groups.push(group);
    return group;
  }

  async create(input: { snapshotName?: string; name?: string; env?: Record<string, string> }) {
    this.calls.push(input.snapshotName ? `create from ${input.snapshotName}` : "create");
    if (input.snapshotName && !this.snapshots.names.has(input.snapshotName)) {
      throw new SandboxSnapshotNotFoundError(`snapshot ${input.snapshotName} not found`, 404);
    }
    const sandbox = { id: `sbx-${this.sandboxes.size + 1}`, name: input.name, status: "running", ...input };
    this.sandboxes.set(sandbox.id, sandbox);
    if (this.interruptDuringCreate) {
      process.emit("SIGINT", "SIGINT");
      throw new AbortError();
    }
    return sandbox;
  }

  async list({ name }: { name?: string }) {
    return [...this.sandboxes.values()]
      .filter((s) => s.name === name)
      .map((sandbox) => ({ sandbox, cursor: sandbox.id }));
  }

  async get(id: string) {
    const sandbox = this.sandboxes.get(id);
    if (!sandbox) throw new SandboxNotFoundError(`sandbox ${id} not found`, 404);
    return sandbox;
  }

  async terminate(id: string) {
    this.calls.push(`terminate ${id}`);
    const sandbox = this.sandboxes.get(id);
    if (sandbox) sandbox.status = "terminated";
  }

  async upload(_id: string, path: string) {
    this.uploads.push(path);
  }

  async download() {
    return { data: this.reports ?? Buffer.alloc(0), size: this.reports?.length ?? 0 };
  }

  exec(_id: string, command: string, _ownerId?: string, signal?: AbortSignal) {
    this.execs.push(command);
    const events = this.script(command, signal);
    const execution = Object.assign(events, {
      result: async () => {
        let stdout = "";
        let exitCode = -1;
        for await (const event of events) {
          if (event.type === "output") stdout += event.data;
          else exitCode = event.exit_code;
        }
        return { stdout, stderr: "", exitCode };
      },
    });
    const promise = Promise.resolve(execution);
    return Object.assign(promise, { result: () => promise.then((e) => e.result()) });
  }

  private script(command: string, signal?: AbortSignal): AsyncGenerator<SandboxExecEvent> {
    if (command.endsWith("make test")) return this.makeTest(command, signal);
    const failed = command.includes("tar -czf /tmp/ci-runner-reports.tgz") && !this.reports;
    return (async function* () {
      yield { type: "exit", exit_code: failed ? 1 : 0 } as SandboxExecEvent;
    })();
  }
}

class FakeSnapshots {
  names = new Set<string>();
  parent: FakeSandboxes;
  constructor(parent: FakeSandboxes) {
    this.parent = parent;
  }

  async create({ sandboxId, name }: { sandboxId: string; name: string }) {
    this.parent.calls.push(`snapshot ${name}`);
    this.names.add(name);
    return {
      id: `snp-${this.names.size}`,
      sandboxGroupId: "sbg-1",
      sourceSandboxId: sandboxId,
      name,
      sizeBytes: 1.5e9,
    };
  }

  async list({ cursor }: { cursor?: string } = {}) {
    if (cursor) return [];
    return [...this.names].map((name, i) => ({ snapshot: { id: `snp-${i + 1}`, name }, cursor: name }));
  }

  async delete({ snapshotId }: { snapshotId: string }) {
    this.parent.calls.push(`delete ${snapshotId}`);
  }
}
