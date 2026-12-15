import { describe, expect, it } from "vitest";
import { MAX_TITLE_LENGTH, parseId, parseTitle } from "../../src/todos.ts";

describe("parseTitle", () => {
  it("trims and collapses whitespace", () => {
    expect(parseTitle("  buy   milk ")).toEqual({ ok: true, value: "buy milk" });
  });

  it("rejects empty and non-string titles", () => {
    expect(parseTitle("   ")).toEqual({ ok: false, error: "title is required" });
    expect(parseTitle(42)).toEqual({ ok: false, error: "title must be a string" });
    expect(parseTitle(undefined).ok).toBe(false);
  });

  it("rejects titles over the limit", () => {
    expect(parseTitle("x".repeat(MAX_TITLE_LENGTH)).ok).toBe(true);
    expect(parseTitle("x".repeat(MAX_TITLE_LENGTH + 1)).ok).toBe(false);
  });
});

describe("parseId", () => {
  it("accepts positive integers", () => {
    expect(parseId("7")).toEqual({ ok: true, value: 7 });
  });

  it.each(["0", "-1", "1.5", "abc", ""])("rejects %j", (input) => {
    expect(parseId(input).ok).toBe(false);
  });
});
