// Moves files between your working tree and the sandbox: the tree goes up, reports/ comes back.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { SandboxesClient } from "@renderinc/sdk";
import { WORKDIR } from "./config.ts";

const UPLOAD_PATH = "/tmp/ci-runner-sync.tgz";
const REPORTS_PATH = "/tmp/ci-runner-reports.tgz";

/** Used only when the folder isn't in a git repo. Mirrors the repo's .gitignore. */
const IGNORED = new Set([".git", "node_modules", ".venv", "reports", "test-results", "playwright-report"]);

/**
 * The files to sync: tracked and untracked, minus ignored ones, exactly as `git` sees them.
 * Uncommitted changes are included; that's the point. Deleted files are skipped.
 */
export function listFiles(root: string): string[] {
  let files: string[];
  try {
    const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    files = out.split("\0").filter(Boolean);
  } catch {
    files = walk(root, root);
  }
  return files.filter((file) => existsSync(join(root, file))).sort();
}

function walk(root: string, dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (IGNORED.has(entry.name)) return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return walk(root, path);
    return entry.isFile() ? [relative(root, path)] : [];
  });
}

/** A gzipped tar of `files`, made with the system `tar`. */
export function packFiles(root: string, files: string[]): Buffer {
  const result = spawnSync("tar", ["-C", root, "-czf", "-", "--null", "-T", "-"], {
    input: files.map((file) => `${file}\0`).join(""),
    env: { ...process.env, COPYFILE_DISABLE: "1" }, // no macOS ._ files
    maxBuffer: 1024 ** 3,
  });
  if (result.status !== 0) throw new Error(`tar failed: ${result.stderr}`);
  return result.stdout;
}

/** Uploads the working tree and unpacks it over the copy in the sandbox. */
export async function syncTree(
  sandboxes: SandboxesClient,
  sandboxId: string,
  root: string,
  signal?: AbortSignal,
): Promise<{ files: number; bytes: number }> {
  const files = listFiles(root);
  const archive = packFiles(root, files);
  await sandboxes.upload(sandboxId, UPLOAD_PATH, archive, undefined, { signal });
  const { exitCode, stderr } = await sandboxes
    .exec(
      sandboxId,
      `mkdir -p "${WORKDIR}" && tar -xzf ${UPLOAD_PATH} -C "${WORKDIR}" --no-same-owner --warning=no-timestamp && rm ${UPLOAD_PATH}`,
      undefined,
      signal,
    )
    .result();
  if (exitCode !== 0) throw new Error(`unpacking the tree failed: ${stderr}`);
  return { files: files.length, bytes: archive.length };
}

/** Runs in `finally`, after Ctrl-C too, so it gets its own deadline instead of the run's AbortSignal. */
const REPORTS_TIMEOUT_MS = 60_000;

/** Downloads reports/ (JUnit, Playwright traces) into the local reports/. Returns false if there were none. */
export async function fetchReports(sandboxes: SandboxesClient, sandboxId: string, root: string): Promise<boolean> {
  const signal = AbortSignal.timeout(REPORTS_TIMEOUT_MS);
  const { exitCode } = await sandboxes
    .exec(sandboxId, `cd "${WORKDIR}" && test -d reports && tar -czf ${REPORTS_PATH} reports`, undefined, signal)
    .result();
  if (exitCode !== 0) return false;
  const { data } = await sandboxes.download(sandboxId, REPORTS_PATH, undefined, signal);
  rmSync(join(root, "reports"), { recursive: true, force: true });
  const result = spawnSync("tar", ["-C", root, "-xzf", "-"], { input: data });
  if (result.status !== 0) throw new Error(`unpacking reports failed: ${result.stderr}`);
  return true;
}

export type TestCounts = { passed: number; failed: number; skipped: number };

/** Counts test cases in reports/*.xml (JUnit from Vitest, Playwright or pytest). */
export function countTests(reportsDir: string): TestCounts | undefined {
  if (!existsSync(reportsDir)) return undefined;
  const xml = readdirSync(reportsDir)
    .filter((name) => name.endsWith(".xml") && statSync(join(reportsDir, name)).isFile())
    .map((name) => readFileSync(join(reportsDir, name), "utf8"))
    .join("\n");
  const count = (pattern: RegExp) => xml.match(pattern)?.length ?? 0;
  const total = count(/<testcase\b/g);
  if (total === 0) return undefined;
  const failed = count(/<(failure|error)\b/g);
  const skipped = count(/<skipped\b/g);
  return { passed: total - failed - skipped, failed, skipped };
}
