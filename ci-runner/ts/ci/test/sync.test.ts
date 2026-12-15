import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { countTests, listFiles, packFiles } from "../sync.ts";

function tree(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "sync-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir, stdio: "ignore" });

describe("listFiles", () => {
  it("includes committed, modified and untracked files but not ignored or deleted ones", () => {
    const dir = tree({
      ".gitignore": "node_modules/\nreports/\n",
      "app/a.ts": "a",
      "app/gone.ts": "gone",
      "node_modules/x/index.js": "x",
      "reports/junit.xml": "<testsuites/>",
    });
    git(dir, "init", "-q");
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "init");
    writeFileSync(join(dir, "app/a.ts"), "changed");
    writeFileSync(join(dir, "app/new.ts"), "untracked");
    rmSync(join(dir, "app/gone.ts"));

    expect(listFiles(dir)).toEqual([".gitignore", "app/a.ts", "app/new.ts"]);
  });

  it("falls back to walking the folder outside a git repo", () => {
    const dir = tree({ "app/a.ts": "a", "node_modules/x.js": "x", ".venv/y.py": "y", "reports/r.xml": "r" });
    expect(listFiles(dir)).toEqual(["app/a.ts"]);
  });
});

describe("packFiles", () => {
  it("makes a gzipped tar of exactly the listed files", () => {
    const dir = tree({ "a.txt": "a", "sub/b.txt": "b", "skip.txt": "s" });
    const archive = packFiles(dir, ["a.txt", "sub/b.txt"]);
    expect(archive.subarray(0, 2)).toEqual(Buffer.from([0x1f, 0x8b])); // gzip magic
    const listing = execFileSync("tar", ["-tzf", "-"], { input: archive, encoding: "utf8" });
    expect(listing.trim().split("\n")).toEqual(["a.txt", "sub/b.txt"]);
  });
});

describe("countTests", () => {
  it("counts passed, failed and skipped test cases across JUnit files", () => {
    const dir = tree({
      "junit-vitest.xml": `<testsuites tests="3" failures="1"><testsuite>
        <testcase name="a"/><testcase name="b"><failure message="x"/></testcase><testcase name="c"/>
      </testsuite></testsuites>`,
      "junit-e2e.xml": `<testsuites><testsuite errors="0"><testcase name="d"><skipped/></testcase>
        <testcase name="e"><error message="boom"/></testcase></testsuite></testsuites>`,
      "test-results/trace.zip": "not xml",
    });
    expect(countTests(dir)).toEqual({ passed: 2, failed: 2, skipped: 1 });
  });

  it("returns undefined when there are no reports", () => {
    expect(countTests(join(tmpdir(), "does-not-exist"))).toBeUndefined();
    expect(countTests(tree({ "notes.txt": "" }))).toBeUndefined();
  });
});
