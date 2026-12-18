// Request validation: every limit the guest is held to, and the messages a caller sees.
import { describe, expect, it } from "vitest";
import {
  checkHost,
  MAX_CODE_BYTES,
  MAX_FILES,
  MAX_FILES_TOTAL_BYTES,
  networkPolicy,
  parseRunRequest,
  ValidationError,
} from "../src/policy.ts";

const valid = { language: "python", code: "print(1)" };
const fails = (body: unknown, message: RegExp) => expect(() => parseRunRequest(body)).toThrow(message);

describe("parseRunRequest", () => {
  it("fills in the defaults: deny-all egress, 10 seconds, no files", () => {
    expect(parseRunRequest(valid)).toEqual({ ...valid, files: [], egress: "deny-all", timeoutSeconds: 10 });
  });

  it("keeps an allow-list, files and a timeout", () => {
    const body = { ...valid, files: [{ path: "input.csv", content: "a,b\n" }], egress: { allow: ["pypi.org"] } };
    expect(parseRunRequest({ ...body, timeoutSeconds: 60 })).toEqual({ ...body, timeoutSeconds: 60 });
  });

  it("rejects bodies that aren't objects, and unknown fields", () => {
    fails(undefined, /body must be a JSON object/);
    fails([valid], /body must be a JSON object/);
    fails({ ...valid, timeout: 5 }, /unknown field "timeout"/);
  });

  it("accepts only python", () => {
    fails({ ...valid, language: "bash" }, /language must be one of: python/);
    fails({ code: "x" }, /language/);
  });

  it("needs code, at most 64 KiB of it, counted in bytes", () => {
    fails({ language: "python" }, /code must be a non-empty string/);
    fails({ ...valid, code: "" }, /code must be a non-empty string/);
    expect(() => parseRunRequest({ ...valid, code: "x".repeat(MAX_CODE_BYTES) })).not.toThrow();
    fails({ ...valid, code: "x".repeat(MAX_CODE_BYTES + 1) }, /at most 65536 bytes/);
    fails({ ...valid, code: "é".repeat(MAX_CODE_BYTES / 2 + 1) }, /at most 65536 bytes/);
  });

  it("takes a whole number of seconds from 1 to 60", () => {
    for (const t of [1, 60]) expect(parseRunRequest({ ...valid, timeoutSeconds: t }).timeoutSeconds).toBe(t);
    for (const t of [0, 61, -1, 1.5, "10", null, true]) fails({ ...valid, timeoutSeconds: t }, /timeoutSeconds/);
  });

  describe("files", () => {
    const withFiles = (files: unknown) => ({ ...valid, files });

    it("must be plain file names: no traversal, no absolute paths, no folders", () => {
      for (const path of ["../etc/passwd", "/etc/passwd", "a/b.csv", "..", ".", ".env", "a..b", "", "a b", "a\\b"]) {
        fails(withFiles([{ path, content: "" }]), /must be a plain file name/);
      }
      expect(() => parseRunRequest(withFiles([{ path: "data_1.v2-final.csv", content: "" }]))).not.toThrow();
    });

    it("caps the count and the total size", () => {
      const many = Array.from({ length: MAX_FILES + 1 }, (_, i) => ({ path: `f${i}`, content: "" }));
      fails(withFiles(many), /at most 8 entries/);
      const big = [
        { path: "a", content: "x".repeat(MAX_FILES_TOTAL_BYTES / 2) },
        { path: "b", content: "x".repeat(MAX_FILES_TOTAL_BYTES / 2 + 1) },
      ];
      fails(withFiles(big), /total at most 1048576 bytes/);
    });

    it("rejects malformed entries and duplicates", () => {
      fails(withFiles("input.csv"), /files must be an array/);
      fails(withFiles([{ path: "a" }]), /files\[0\] must be/);
      fails(
        withFiles([
          { path: "a", content: "" },
          { path: "a", content: "" },
        ]),
        /listed twice/,
      );
    });
  });

  describe("egress", () => {
    const withEgress = (egress: unknown) => ({ ...valid, egress });

    it("is deny-all or { allow: [...] }", () => {
      expect(parseRunRequest(withEgress("deny-all")).egress).toBe("deny-all");
      for (const egress of ["allow-all", { allow: "pypi.org" }, { hosts: ["pypi.org"] }, { allow: [], x: 1 }]) {
        fails(withEgress(egress), /egress must be/);
      }
    });

    it("needs 1 to 10 distinct hosts", () => {
      fails(withEgress({ allow: [] }), /egress.allow is empty/);
      const eleven = Array.from({ length: 11 }, (_, i) => `h${i}.example.com`);
      fails(withEgress({ allow: eleven }), /at most 10 hosts/);
      fails(withEgress({ allow: ["pypi.org", "pypi.org"] }), /twice/);
    });
  });
});

describe("checkHost", () => {
  it("accepts hostnames and a leftmost wildcard", () => {
    for (const host of ["pypi.org", "files.pythonhosted.org", "*.example.com", "a-b.c0.io", "xn--bcher-kva.example"]) {
      expect(() => checkHost(host)).not.toThrow();
    }
  });

  it.each([
    ["https://pypi.org", /without a scheme, port or path/],
    ["pypi.org:443", /without a scheme, port or path/],
    ["pypi.org/simple", /without a scheme, port or path/],
    ["*", /wildcard needs a domain/],
    ["*.com", /wildcard needs a domain/],
    ["api.*.example.com", /only allowed as the whole leftmost label/],
    ["*api.example.com", /only allowed as the whole leftmost label/],
    ["*.*.example.com", /only allowed as the whole leftmost label/],
    ["PyPI.org", /lowercase/],
    ["-bad.example.com", /lowercase/],
    ["bad..example.com", /lowercase/],
    ["localhost", /not a domain/],
    ["10.0.0.1", /IP addresses/],
    [`${"a".repeat(64)}.com`, /1 to 63 characters/],
    [`${"a.".repeat(127)}com`, /longer than 253/],
    [42, /must be strings/],
  ])("rejects %s", (host, message) => {
    expect(() => checkHost(host)).toThrow(ValidationError);
    expect(() => checkHost(host)).toThrow(message);
  });
});

describe("networkPolicy", () => {
  it("maps deny-all and allow-lists to the SDK's shapes", () => {
    expect(networkPolicy("deny-all")).toEqual({ type: "deny-all" });
    expect(networkPolicy({ allow: ["pypi.org", "*.example.com"] })).toEqual({
      type: "allow-list",
      rules: [
        { domain: "pypi.org", protocol: "https" },
        { domain: "*.example.com", protocol: "https" },
      ],
    });
  });
});
