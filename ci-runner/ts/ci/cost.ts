// What a run costs, printed after every run. Prices: https://render.com/pricing

const CPU_USD_PER_HOUR = 0.12;
const SNAPSHOT_USD_PER_GB_MONTH = 0.08;

/** CPUs and memory price per plan. A plan's name is its size: `4c-8g` = 4 CPUs, 8 GB. */
export const PLANS = {
  "1c-2g": { cpus: 1, memoryUsdPerHour: 0.038 },
  "2c-4g": { cpus: 2, memoryUsdPerHour: 0.076 },
  "4c-8g": { cpus: 4, memoryUsdPerHour: 0.152 },
  "8c-16g": { cpus: 8, memoryUsdPerHour: 0.304 },
} as const;

export type Plan = keyof typeof PLANS;

export function usdPerHour(plan: Plan): number {
  const { cpus, memoryUsdPerHour } = PLANS[plan];
  return cpus * CPU_USD_PER_HOUR + memoryUsdPerHour;
}

/**
 * Upper bound for `seconds` of sandbox lifetime: CPU is billed only while active, and this
 * assumes every CPU is busy the whole time.
 */
export function runCostUsd(plan: Plan, seconds: number): number {
  return (usdPerHour(plan) * seconds) / 3600;
}

export function storageUsdPerMonth(bytes: number): number {
  return (bytes / 1e9) * SNAPSHOT_USD_PER_GB_MONTH;
}

export function formatUsd(usd: number): string {
  if (usd < 0.001) return "<$0.001";
  return `~$${usd.toFixed(usd < 1 ? 3 : 2)}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1e6) return `${Math.ceil(bytes / 1e3)} KB`;
  if (bytes < 1e9) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${(bytes / 1e9).toFixed(1)} GB`;
}

export function formatSeconds(seconds: number): string {
  return `${seconds.toFixed(1)}s`;
}
