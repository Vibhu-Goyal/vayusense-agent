"""Deterministic + Gaussian-noise flight telemetry simulator for VayuSense.

Produces TelemetrySnapshot dicts matching the shared contract in ../CLAUDE.md.
The same (fault_mode, step) pair always yields the same snapshot: noise is drawn
from an RNG seeded on those inputs, so the frontend can replay or scrub freely.
"""

from __future__ import annotations

import json
import math
import random
from functools import lru_cache
from pathlib import Path
from typing import Any

SPECS_PATH = Path(__file__).with_name("specs.json")

FAULT_MODES = ("NORMAL", "MOTOR_BEARING_DRAG", "BATTERY_THERMAL_SAG")
STATUS_RANK = {"NORMAL": 0, "WARNING": 1, "CRITICAL": 2}


@lru_cache(maxsize=1)
def load_specs() -> dict[str, Any]:
    with SPECS_PATH.open(encoding="utf-8") as f:
        return json.load(f)


def _exp_curve(progress: float, sharpness: float) -> float:
    """Map progress in [0, 1] to [0, 1] with exponential acceleration."""
    return (math.exp(sharpness * progress) - 1.0) / (math.exp(sharpness) - 1.0)


def _baseline(step: int, specs: dict[str, Any]) -> dict[str, float]:
    """Smooth, healthy hover values oscillating around nominal."""
    batt, motor = specs["battery"], specs["motors"]
    t = float(step)
    current = (
        motor["nominalHoverCurrentA"]
        + 0.6 * math.sin(2 * math.pi * t / 20)  # gusts / attitude corrections
        + 0.25 * math.sin(2 * math.pi * t / 7 + 0.5)
    )
    return {
        "currentA": current,
        "motorTempC": motor["temperatureC"]["nominalHover"] + 1.5 * math.sin(2 * math.pi * t / 45 + 1.0),
        "batteryTempC": batt["temperatureC"]["nominalHover"] + 0.8 * math.sin(2 * math.pi * t / 60),
        # Terminal voltage dips with load through pack internal resistance.
        "voltageV": batt["nominalHoverVoltageV"]
        - batt["internalResistanceOhm"] * (current - motor["nominalHoverCurrentA"]),
    }


def _apply_fault(values: dict[str, float], fault_mode: str, progress: float, specs: dict[str, Any]) -> None:
    batt, motor = specs["battery"], specs["motors"]

    if fault_mode == "MOTOR_BEARING_DRAG":
        # Bearing friction raises the torque needed to hold hover -> more current,
        # more I^2R + friction heat in the motor, slight pack sag under extra load.
        extra_current = 10.0 * progress  # 14A -> 24A
        values["currentA"] += extra_current
        values["motorTempC"] += (90.0 - motor["temperatureC"]["nominalHover"]) * _exp_curve(progress, 3.0)
        values["voltageV"] -= batt["internalResistanceOhm"] * extra_current

    elif fault_mode == "BATTERY_THERMAL_SAG":
        # A degrading cell heats up and its internal resistance climbs, so the
        # pack voltage collapses faster than the load would explain.
        values["batteryTempC"] += (59.5 - batt["temperatureC"]["nominalHover"]) * _exp_curve(progress, 2.0)
        values["voltageV"] -= (batt["nominalHoverVoltageV"] - 20.0) * _exp_curve(progress, 2.5)


def classify(snapshot: dict[str, Any], specs: dict[str, Any] | None = None) -> str:
    """Return the worst status across all monitored channels."""
    specs = specs or load_specs()
    batt, motor = specs["battery"], specs["motors"]
    checks = [
        (snapshot["motorTempC"] > motor["temperatureC"]["criticalAbove"], "CRITICAL"),
        (snapshot["motorTempC"] > motor["temperatureC"]["warningAbove"], "WARNING"),
        (snapshot["currentA"] > motor["currentThresholds"]["criticalAboveA"], "CRITICAL"),
        (snapshot["currentA"] > motor["currentThresholds"]["warningAboveA"], "WARNING"),
        (snapshot["batteryTempC"] > batt["temperatureC"]["criticalAbove"], "CRITICAL"),
        (snapshot["batteryTempC"] > batt["temperatureC"]["warningAbove"], "WARNING"),
        (snapshot["voltageV"] < batt["voltageThresholds"]["criticalBelowV"], "CRITICAL"),
        (snapshot["voltageV"] < batt["voltageThresholds"]["warningBelowV"], "WARNING"),
    ]
    status = "NORMAL"
    for tripped, level in checks:
        if tripped and STATUS_RANK[level] > STATUS_RANK[status]:
            status = level
    return status


def generate_tick(fault_mode: str, step: int) -> dict[str, Any]:
    """Generate one TelemetrySnapshot for the given fault mode and step."""
    if fault_mode not in FAULT_MODES:
        raise ValueError(f"Unknown faultMode {fault_mode!r}; expected one of {FAULT_MODES}")
    if step < 0:
        raise ValueError(f"step must be >= 0, got {step}")

    specs = load_specs()
    sim = specs["simulation"]
    progress = min(step / sim["faultRampSteps"], 1.0)

    values = _baseline(step, specs)
    _apply_fault(values, fault_mode, progress, specs)

    rng = random.Random(f"{fault_mode}:{step}")  # str seeds are stable across runs
    for key, sigma in sim["noiseSigma"].items():
        values[key] += rng.gauss(0.0, sigma)

    snapshot: dict[str, Any] = {
        "timestamp": sim["baseTimestamp"] + step * sim["tickIntervalS"],
        "flightPhase": specs["aircraft"]["defaultFlightPhase"],
        "batteryTempC": round(values["batteryTempC"], 1),
        "motorTempC": round(values["motorTempC"], 1),
        "voltageV": round(values["voltageV"], 2),
        "currentA": round(values["currentA"], 1),
    }
    status = classify(snapshot, specs)
    snapshot["status"] = status
    # Only surface the fault once it is observable in the telemetry.
    snapshot["activeFault"] = fault_mode if fault_mode != "NORMAL" and status != "NORMAL" else None
    return snapshot


if __name__ == "__main__":
    ramp = load_specs()["simulation"]["faultRampSteps"]
    steps = [round(i * (ramp + 2) / 14) for i in range(15)]  # 15 ticks spanning the full fault ramp

    header = f"{'step':>4}  {'battC':>6}  {'motorC':>6}  {'volts':>6}  {'amps':>5}  {'status':<8}  activeFault"
    for mode in FAULT_MODES:
        print(f"\n=== {mode} ===")
        print(header)
        for step in steps:
            s = generate_tick(mode, step)
            print(
                f"{step:>4}  {s['batteryTempC']:>6.1f}  {s['motorTempC']:>6.1f}  {s['voltageV']:>6.2f}  "
                f"{s['currentA']:>5.1f}  {s['status']:<8}  {s['activeFault']}"
            )

    assert generate_tick("MOTOR_BEARING_DRAG", 17) == generate_tick("MOTOR_BEARING_DRAG", 17), "not deterministic"
    print("\nSample JSON:", json.dumps(generate_tick("NORMAL", 0)))
