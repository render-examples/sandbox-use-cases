// Settings for the runner. Everything comes from the environment, so `make test-remote PLAN=8c-16g` works.
import { fileURLToPath } from "node:url";
import { PLANS, type Plan } from "./cost.ts";

export const LANG = "ts";

/** The project folder: the one with the Makefile. Everything is relative to it. */
export const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Where the project lives inside the sandbox. Used in shell commands, so `$HOME` expands there. */
export const WORKDIR = "$HOME/ci-runner";

/** A snapshot lives this long after its last restore. Every restore resets the clock. */
export const SNAPSHOT_TTL_SECONDS = 7 * 24 * 60 * 60;

/** Warming installs Docker, browsers and deps, so it gets more time than a test run. */
export const WARM_TIMEOUT_SECONDS = 30 * 60;

export type Egress = "allow-all" | "deny-all";

export type Config = {
  root: string;
  lang: string;
  plan: Plan;
  /** Name of the sandbox group that scopes our snapshots. */
  group: string;
  /** Hard cap on a test sandbox's lifetime, so a hung test can't keep billing. */
  timeoutSeconds: number;
  /** `deny-all` cuts the restored sandbox off from the internet. Warming always needs it. */
  egress: Egress;
  /**
   * Environment for the restored sandbox. Put per-run secrets here, never in ci/setup.sh: a runtime
   * snapshot captures memory, so anything the warm sandbox saw is in the snapshot.
   */
  env: Record<string, string>;
};

export class ConfigError extends Error {}

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const plan = env.PLAN || "4c-8g";
  if (!(plan in PLANS)) {
    throw new ConfigError(`PLAN must be one of ${Object.keys(PLANS).join(", ")} (got "${plan}")`);
  }
  const timeoutSeconds = Number(env.TIMEOUT_SECONDS || 600);
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 60) {
    throw new ConfigError(`TIMEOUT_SECONDS must be a whole number of seconds, at least 60`);
  }
  const egress = env.EGRESS || "allow-all";
  if (egress !== "allow-all" && egress !== "deny-all") {
    throw new ConfigError(`EGRESS must be allow-all or deny-all (got "${egress}")`);
  }
  return {
    root: ROOT,
    lang: LANG,
    plan: plan as Plan,
    group: env.SANDBOX_GROUP || "ci-runner",
    timeoutSeconds,
    egress,
    env: { CI: "true" },
  };
}

/** The SDK reads both variables itself; check them up front for a clearer message. */
export function checkCredentials(env: NodeJS.ProcessEnv = process.env): void {
  for (const name of ["RENDER_API_KEY", "RENDER_WORKSPACE_ID"]) {
    if (!env[name]) {
      throw new ConfigError(`${name} is not set. See README.md#prerequisites`);
    }
  }
}
