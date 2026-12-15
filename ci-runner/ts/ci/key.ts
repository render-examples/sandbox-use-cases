// The snapshot key: a name that changes exactly when the snapshot's contents would.
import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";

/** Everything ci/setup.sh bakes into the snapshot. Change any of these and the next run re-warms. */
export const KEY_INPUTS = ["package-lock.json", "ci/setup.sh", "compose.yaml", "app/migrations"];

/** Snapshot names are at most 64 characters and can't start with `snp-`. */
export const MAX_KEY_LENGTH = 64;

/** `ci-runner-ts-4c-8g-1a2b3c4d5e6f`: the plan is in the key because runtime snapshots restore only on their own plan. */
export async function snapshotKey(root: string, lang: string, plan: string): Promise<string> {
  const hash = createHash("sha256");
  for (const file of await keyFiles(root)) {
    hash.update(`${file}\0`);
    hash.update(await readFile(join(root, file)));
    hash.update("\0");
  }
  const key = `ci-runner-${lang}-${plan}-${hash.digest("hex").slice(0, 12)}`;
  if (key.length > MAX_KEY_LENGTH) throw new Error(`snapshot key too long: ${key}`);
  return key;
}

/** KEY_INPUTS with folders expanded, as sorted POSIX paths relative to `root`. */
export async function keyFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  for (const input of KEY_INPUTS) {
    if ((await stat(join(root, input))).isDirectory()) {
      const entries = await readdir(join(root, input), { recursive: true, withFileTypes: true });
      for (const entry of entries) {
        if (entry.isFile()) files.push(relative(root, join(entry.parentPath, entry.name)));
      }
    } else {
      files.push(input);
    }
  }
  return files.sort();
}
