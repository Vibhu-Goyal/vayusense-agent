"""Monte Carlo failure-horizon physics for VayuSense.

Pure Python (no Modal dependency) so it runs identically inside a Modal worker
container and in a local fallback loop. One rollout = 120 simulated 1-second
steps forward from the current telemetry snapshot, under randomized ambient
temperature, wind load and resistance drift.

Model (lumped, first-order, calibrated to specs.json nominal hover values):
  * Motor: dT/dt = (T_eq - T) / tau_m, with T_eq = ambient + rise * (I/I_nom)^2 * copper_tc(T) * drift.
    Extra current from bearing drag or wind pushes T_eq up quadratically (I^2 R heating).
  * Battery: internal resistance R is inferred from the voltage sag (OCV - V) / I. Self-heating
    scales with I^2 R, so a degrading high-R cell heats up, which raises R further.
  * Voltage: V = OCV(charge drawn) - I * R.
"""

from __future__ import annotations

import math
import random
import time
from typing import Any

from simulator import load_specs

HORIZON_STEPS = 120
REFERENCE_AMBIENT_C = 20.0
MOTOR_TAU_S = 30.0
BATTERY_TAU_S = 90.0
COPPER_TEMP_COEFF = 0.0039  # per degC
OCV_DROP_V_PER_AH = 1.0  # 6S pack, mid-SOC slope
CURRENT_EXCESS_GATE_A = 2.0  # healthy hover oscillates within about +/-1A of nominal
RESISTANCE_GATE_X = 1.5  # inferred pack resistance vs nominal before projecting drift


def _slope(values: list[float]) -> float:
    """Least-squares slope per tick (ticks are 1 s apart)."""
    n = len(values)
    if n < 2:
        return 0.0
    mean_x, mean_y = (n - 1) / 2, sum(values) / n
    num = sum((i - mean_x) * (v - mean_y) for i, v in enumerate(values))
    den = sum((i - mean_x) ** 2 for i in range(n))
    return num / den


def build_rollout_params(snapshot: dict[str, Any], history: list[dict[str, Any]], num_rollouts: int) -> list[dict[str, Any]]:
    """Derive trend estimates once, then emit one param dict per rollout (each with its own seed)."""
    specs = load_specs()
    batt = specs["battery"]
    ocv0 = batt["nominalHoverVoltageV"] + batt["internalResistanceOhm"] * specs["motors"]["nominalHoverCurrentA"]

    series = (history or [])[-10:] + [snapshot]
    resistances = [max((ocv0 - s["voltageV"]) / max(s["currentA"], 1.0), batt["internalResistanceOhm"]) for s in series]
    i_nom = specs["motors"]["nominalHoverCurrentA"]
    # Only extrapolate a trend once the channel is clearly outside its healthy band; otherwise
    # normal hover oscillation, extended linearly for 120 s, would look like a developing fault.
    drag_present = snapshot["currentA"] - i_nom > CURRENT_EXCESS_GATE_A
    cell_degraded = resistances[-1] > RESISTANCE_GATE_X * batt["internalResistanceOhm"]
    base = {
        "snapshot": {k: snapshot[k] for k in ("timestamp", "batteryTempC", "motorTempC", "voltageV", "currentA")},
        # Sustained load: the windowed mean when healthy (ignores oscillation peaks), latest value under drag.
        "baseCurrentA": snapshot["currentA"] if drag_present else sum(s["currentA"] for s in series) / len(series),
        "currentSlopeAps": max(_slope([s["currentA"] for s in series]), 0.0) if drag_present else 0.0,
        "resistanceSlopeOhmPs": max(_slope(resistances), 0.0) if cell_degraded else 0.0,
        "ocv0": ocv0,
    }
    return [{**base, "rolloutIndex": i} for i in range(num_rollouts)]


def simulate_rollout(params: dict[str, Any]) -> dict[str, Any]:
    """Run one randomized 120-step rollout. Returns the first step a CRITICAL threshold is crossed."""
    specs = load_specs()
    batt, motor = specs["battery"], specs["motors"]
    snap = params["snapshot"]
    rng = random.Random(f"{snap['timestamp']}:{params['rolloutIndex']}")

    # Per-rollout scenario draws
    ambient = min(max(rng.gauss(22.0, 4.0), 10.0), 32.0)
    wind_mean = rng.uniform(0.0, 0.08)  # fractional extra thrust/current from sustained wind
    current_trend = params["currentSlopeAps"] * rng.uniform(0.6, 1.4)
    r_drift = params["resistanceSlopeOhmPs"] * rng.uniform(0.5, 1.5) + abs(rng.gauss(0.0, 2e-5))
    motor_drift = rng.uniform(0.97, 1.05)  # winding/bearing condition uncertainty

    i_nom = motor["nominalHoverCurrentA"]
    motor_rise = motor["temperatureC"]["nominalHover"] - REFERENCE_AMBIENT_C
    batt_rise = batt["temperatureC"]["nominalHover"] - REFERENCE_AMBIENT_C
    r_nom = batt["internalResistanceOhm"]

    motor_t, batt_t = snap["motorTempC"], snap["batteryTempC"]
    base_current = params["baseCurrentA"]
    ocv = params["ocv0"]
    r_int = max((ocv - snap["voltageV"]) / max(base_current, 1.0), r_nom)

    limits = (
        ("motorTempC", lambda: motor_t > motor["temperatureC"]["criticalAbove"]),
        ("batteryTempC", lambda: batt_t > batt["temperatureC"]["criticalAbove"]),
        ("voltageV", lambda: voltage < batt["voltageThresholds"]["criticalBelowV"]),
    )

    failure_step, failed_channel, voltage = None, None, snap["voltageV"]
    for step in range(1, HORIZON_STEPS + 1):
        gust = rng.gauss(0.0, 0.04)
        current = max((base_current + current_trend * step) * (1.0 + wind_mean + gust), 0.0)

        copper = 1.0 + COPPER_TEMP_COEFF * (motor_t - motor["temperatureC"]["nominalHover"])
        motor_eq = ambient + motor_rise * (current / i_nom) ** 2 * copper * motor_drift
        motor_t += (motor_eq - motor_t) / MOTOR_TAU_S

        # Degrading cells get worse faster when hot.
        r_int += r_drift + r_nom * 0.002 * max(batt_t - 50.0, 0.0)
        batt_eq = ambient + batt_rise * (current / i_nom) ** 2 * (r_int / r_nom)
        batt_t += (batt_eq - batt_t) / BATTERY_TAU_S

        ocv -= OCV_DROP_V_PER_AH * current / 3600.0
        voltage = ocv - current * r_int

        for channel, tripped in limits:
            if tripped():
                failure_step, failed_channel = step, channel
                break
        if failure_step is not None:
            break

    return {
        "rolloutIndex": params["rolloutIndex"],
        "failureStep": failure_step,
        "failedChannel": failed_channel,
        "ambientC": round(ambient, 1),
        "windLoad": round(wind_mean, 3),
        "final": {"motorTempC": round(motor_t, 1), "batteryTempC": round(batt_t, 1), "voltageV": round(voltage, 2)},
        "workerId": _worker_id(),
    }


def _worker_id() -> str:
    import os

    return os.environ.get("MODAL_TASK_ID", "local")


def _nearest_rank(sorted_values: list[float], pct: float) -> float:
    idx = max(math.ceil(pct * len(sorted_values)) - 1, 0)
    return sorted_values[idx]


def summarize(results: list[dict[str, Any]], elapsed_s: float, backend: str) -> dict[str, Any]:
    """Aggregate rollouts. Safe rollouts count as 'no failure within horizon' (right-censored),
    so a percentile is null when fewer than that fraction of rollouts failed."""
    n = len(results)
    times = sorted(r["failureStep"] if r["failureStep"] is not None else math.inf for r in results)
    failures = [r for r in results if r["failureStep"] is not None]

    def minutes(pct: float) -> float | None:
        t = _nearest_rank(times, pct) if times else math.inf
        return None if math.isinf(t) else round(t / 60.0, 2)

    channels: dict[str, int] = {}
    for r in failures:
        channels[r["failedChannel"]] = channels.get(r["failedChannel"], 0) + 1

    return {
        "failureProbability": round(len(failures) / n, 3) if n else 0.0,
        "p10MinutesToFailure": minutes(0.10),
        "medianMinutesToFailure": minutes(0.50),
        "rolloutsRun": n,
        "horizonSeconds": HORIZON_STEPS,
        "dominantFailureChannel": max(channels, key=channels.get) if channels else None,
        "failuresByChannel": channels,
        "workersUsed": len({r["workerId"] for r in results}),
        "computeBackend": backend,
        "elapsedSeconds": round(elapsed_s, 2),
    }


def run_local_horizon(snapshot: dict[str, Any], history: list[dict[str, Any]] | None = None, num_rollouts: int = 48) -> dict[str, Any]:
    """Sequential fallback used outside Modal."""
    start = time.perf_counter()
    results = [simulate_rollout(p) for p in build_rollout_params(snapshot, history or [], num_rollouts)]
    return summarize(results, time.perf_counter() - start, "local")
