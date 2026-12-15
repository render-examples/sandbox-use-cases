import { describe, expect, it } from "vitest";
import { formatBytes, formatSeconds, formatUsd, runCostUsd, storageUsdPerMonth, usdPerHour } from "../cost.ts";

describe("cost", () => {
  it("prices each plan as CPUs × $0.12/h plus memory", () => {
    expect(usdPerHour("1c-2g")).toBeCloseTo(0.158);
    expect(usdPerHour("2c-4g")).toBeCloseTo(0.316);
    expect(usdPerHour("4c-8g")).toBeCloseTo(0.632);
    expect(usdPerHour("8c-16g")).toBeCloseTo(1.264);
  });

  it("costs about $0.004 for a 20-second run on 4c-8g", () => {
    expect(runCostUsd("4c-8g", 19.8)).toBeCloseTo(0.003476, 6);
    expect(formatUsd(runCostUsd("4c-8g", 19.8))).toBe("~$0.003");
    expect(formatUsd(runCostUsd("4c-8g", 22))).toBe("~$0.004");
  });

  it("prices snapshot storage per GB-month", () => {
    expect(storageUsdPerMonth(2e9)).toBeCloseTo(0.16);
  });

  it("formats money, sizes and durations", () => {
    expect(formatUsd(0.0004)).toBe("<$0.001");
    expect(formatUsd(0.0172)).toBe("~$0.017");
    expect(formatUsd(1.234)).toBe("~$1.23");
    expect(formatBytes(800)).toBe("1 KB");
    expect(formatBytes(48_200)).toBe("49 KB");
    expect(formatBytes(3_400_000)).toBe("3.4 MB");
    expect(formatBytes(1_520_000_000)).toBe("1.5 GB");
    expect(formatSeconds(17.34)).toBe("17.3s");
  });
});
