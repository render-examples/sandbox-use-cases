// An in-memory stand-in for `new Render().sandboxes` with just the calls this example makes. It
// models the lifecycle rules the helpers depend on: suspend() returns while the sandbox is still
// `suspending`, get() never wakes a sandbox, waitUntilRunning() throws on a suspended one, and an
// exec resumes it (or fails with 429 when the group is full).
import { ClientError, type SandboxesClient, SandboxNotFoundError, SandboxNotRunningError } from "@renderinc/sdk";

type Status = "running" | "suspending" | "suspended" | "terminated";

export class FakeSandboxes {
  sandboxes = new Map<string, { id: string; name?: string; status: Status; getsUntilSuspended: number }>();
  calls: string[] = [];
  /** How many get() calls a suspend takes to finish. */
  suspendPolls = 2;
  /** The next N execs on a suspended sandbox fail with HTTP 429. */
  fullGroupFor = 0;

  asClient(): SandboxesClient {
    return this as unknown as SandboxesClient;
  }

  async create(input: { name?: string } = {}) {
    this.calls.push("create");
    const sandbox = {
      id: `sbx-${this.sandboxes.size + 1}`,
      name: input.name,
      status: "running" as Status,
      getsUntilSuspended: 0,
    };
    this.sandboxes.set(sandbox.id, sandbox);
    return { ...sandbox };
  }

  private find(id: string) {
    const sandbox = this.sandboxes.get(id);
    if (!sandbox || sandbox.status === "terminated") throw new SandboxNotFoundError(`sandbox ${id} not found`, 404);
    return sandbox;
  }

  async get(id: string) {
    this.calls.push(`get ${id}`);
    const sandbox = this.find(id);
    if (sandbox.status === "suspending" && --sandbox.getsUntilSuspended <= 0) sandbox.status = "suspended";
    return { id, status: sandbox.status };
  }

  async suspend(id: string) {
    this.calls.push(`suspend ${id}`);
    const sandbox = this.find(id);
    if (sandbox.status === "running") {
      sandbox.status = "suspending";
      sandbox.getsUntilSuspended = this.suspendPolls;
    }
  }

  async waitUntilRunning(id: string) {
    this.calls.push(`waitUntilRunning ${id}`);
    const sandbox = this.find(id);
    if (sandbox.status !== "running")
      throw new SandboxNotRunningError(`sandbox ${id} is ${sandbox.status}`, id, sandbox.status);
    return { id, status: sandbox.status };
  }

  exec(id: string, command: string) {
    this.calls.push(`exec ${id} ${command}`);
    return {
      result: async () => {
        const sandbox = this.find(id);
        if (sandbox.status !== "running") {
          if (this.fullGroupFor > 0) {
            this.fullGroupFor--;
            throw new ClientError("sandbox group is at its concurrency limit", 429);
          }
          sandbox.status = "running";
        }
        return { stdout: `ran ${command}`, stderr: "", exitCode: 0 };
      },
    };
  }

  async terminate(id: string) {
    this.calls.push(`terminate ${id}`);
    const sandbox = this.sandboxes.get(id);
    if (sandbox) sandbox.status = "terminated";
  }
}
