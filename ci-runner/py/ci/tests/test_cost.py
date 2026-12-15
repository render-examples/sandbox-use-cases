import pytest

from ci.cost import format_bytes, format_seconds, format_usd, run_cost_usd, storage_usd_per_month, usd_per_hour


def test_prices_each_plan_as_cpus_times_12_cents_plus_memory():
    assert usd_per_hour("1c-2g") == pytest.approx(0.158)
    assert usd_per_hour("2c-4g") == pytest.approx(0.316)
    assert usd_per_hour("4c-8g") == pytest.approx(0.632)
    assert usd_per_hour("8c-16g") == pytest.approx(1.264)


def test_costs_about_a_third_of_a_cent_for_a_20_second_run():
    assert run_cost_usd("4c-8g", 19.8) == pytest.approx(0.003476, abs=1e-6)
    assert format_usd(run_cost_usd("4c-8g", 19.8)) == "~$0.003"
    assert format_usd(run_cost_usd("4c-8g", 22)) == "~$0.004"


def test_prices_snapshot_storage_per_gb_month():
    assert storage_usd_per_month(2_000_000_000) == pytest.approx(0.16)


def test_formats_money_sizes_and_durations():
    assert format_usd(0.0004) == "<$0.001"
    assert format_usd(0.0172) == "~$0.017"
    assert format_usd(1.234) == "~$1.23"
    assert format_bytes(800) == "1 KB"
    assert format_bytes(48_200) == "49 KB"
    assert format_bytes(3_400_000) == "3.4 MB"
    assert format_bytes(1_520_000_000) == "1.5 GB"
    assert format_seconds(17.34) == "17.3s"
