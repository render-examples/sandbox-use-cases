import { cpSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "../config.ts";
import { PLANS } from "../cost.ts";
import { keyFiles, MAX_KEY_LENGTH, snapshotKey } from "../key.ts";

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), "key-"));
  for (const path of ["package-lock.json", "ci/setup.sh", "compose.yaml", "app/migrations"]) {
    cpSync(join(ROOT, path), join(dir, path), { recursive: true });
  }
  return dir;
}

describe("snapshotKey", () => {
  it("is stable for the same inputs", async () => {
    const dir = project();
    expect(await snapshotKey(dir, "ts", "4c-8g")).toBe(await snapshotKey(dir, "ts", "4c-8g"));
    expect(await snapshotKey(dir, "ts", "4c-8g")).toBe(await snapshotKey(project(), "ts", "4c-8g"));
  });

  it("has the documented shape", async () => {
    expect(await snapshotKey(project(), "ts", "4c-8g")).toMatch(/^ci-runner-ts-4c-8g-[0-9a-f]{12}$/);
  });

  it("changes when the lockfile changes", async () => {
    const dir = project();
    const before = await snapshotKey(dir, "ts", "4c-8g");
    writeFileSync(join(dir, "package-lock.json"), "{}\n");
    expect(await snapshotKey(dir, "ts", "4c-8g")).not.toBe(before);
  });

  it("changes when a migration is added", async () => {
    const dir = project();
    const before = await snapshotKey(dir, "ts", "4c-8g");
    writeFileSync(join(dir, "app/migrations/999_more.sql"), "SELECT 1;\n");
    expect(await snapshotKey(dir, "ts", "4c-8g")).not.toBe(before);
  });

  it("ignores files outside the key inputs", async () => {
    const dir = project();
    const before = await snapshotKey(dir, "ts", "4c-8g");
    writeFileSync(join(dir, "README.md"), "changed\n");
    expect(await snapshotKey(dir, "ts", "4c-8g")).toBe(before);
  });

  it("differs per plan and stays within 64 characters", async () => {
    const dir = project();
    const keys = await Promise.all(Object.keys(PLANS).map((plan) => snapshotKey(dir, "ts", plan)));
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) expect(key.length).toBeLessThanOrEqual(MAX_KEY_LENGTH);
  });

  it("lists folder contents as sorted relative paths", async () => {
    expect(await keyFiles(project())).toEqual([
      "app/migrations/001_create_todos.sql",
      "ci/setup.sh",
      "compose.yaml",
      "package-lock.json",
    ]);
  });
});
