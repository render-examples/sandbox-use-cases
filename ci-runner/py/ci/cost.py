"""What a run costs, printed after every run. Prices: https://render.com/pricing"""

CPU_USD_PER_HOUR = 0.12
SNAPSHOT_USD_PER_GB_MONTH = 0.08

# CPUs and memory price per plan. A plan's name is its size: `4c-8g` = 4 CPUs, 8 GB.
PLANS = {
    "1c-2g": {"cpus": 1, "memory_usd_per_hour": 0.038},
    "2c-4g": {"cpus": 2, "memory_usd_per_hour": 0.076},
    "4c-8g": {"cpus": 4, "memory_usd_per_hour": 0.152},
    "8c-16g": {"cpus": 8, "memory_usd_per_hour": 0.304},
}


def usd_per_hour(plan: str) -> float:
    return PLANS[plan]["cpus"] * CPU_USD_PER_HOUR + PLANS[plan]["memory_usd_per_hour"]


def run_cost_usd(plan: str, seconds: float) -> float:
    """Upper bound for `seconds` of sandbox lifetime: CPU is billed only while active, and this
    assumes every CPU is busy the whole time."""
    return usd_per_hour(plan) * seconds / 3600


def storage_usd_per_month(size_bytes: int) -> float:
    return size_bytes / 1e9 * SNAPSHOT_USD_PER_GB_MONTH


def format_usd(usd: float) -> str:
    if usd < 0.001:
        return "<$0.001"
    return f"~${usd:.3f}" if usd < 1 else f"~${usd:.2f}"


def format_bytes(size: int) -> str:
    if size < 1e6:
        return f"{-(-size // 1000)} KB"
    if size < 1e9:
        return f"{size / 1e6:.1f} MB"
    return f"{size / 1e9:.1f} GB"


def format_seconds(seconds: float) -> str:
    return f"{seconds:.1f}s"
