// Pure input validation, so it can be unit tested without a database.

export const MAX_TITLE_LENGTH = 200;

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export function parseTitle(input: unknown): Result<string> {
  if (typeof input !== "string") return { ok: false, error: "title must be a string" };
  const title = input.trim().replace(/\s+/g, " ");
  if (title.length === 0) return { ok: false, error: "title is required" };
  if (title.length > MAX_TITLE_LENGTH) {
    return { ok: false, error: `title must be at most ${MAX_TITLE_LENGTH} characters` };
  }
  return { ok: true, value: title };
}

export function parseId(input: unknown): Result<number> {
  const id = Number(input);
  if (!Number.isSafeInteger(id) || id < 1) return { ok: false, error: "id must be a positive integer" };
  return { ok: true, value: id };
}
