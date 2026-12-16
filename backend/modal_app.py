"""Modal deployment for the VayuSense backend.

    uv run modal serve modal_app.py    # hot-reloading dev URL
    uv run modal deploy modal_app.py   # persistent URL

Requires a Modal secret named "anthropic-secret" containing ANTHROPIC_API_KEY:
    uv run modal secret create anthropic-secret ANTHROPIC_API_KEY=sk-ant-...
"""

from __future__ import annotations

import time
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FuturesTimeout
from pathlib import Path
from typing import Any, Literal

import anthropic
import modal
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field

import agent
from agent import answer_operator_question, diagnose_telemetry
from horizon import build_rollout_params, simulate_rollout, summarize
from simulator import generate_tick

HERE = Path(__file__).parent

image = (
    modal.Image.debian_slim(python_version="3.13")
    .uv_pip_install("anthropic>=2.21.0", "fastapi[standard]>=0.168.1", "pydantic>=2.14.4")
    .add_local_file(HERE / "specs.json", "/root/specs.json")
    .add_local_python_source("simulator", "horizon", "agent")
)

app = modal.App("vayusense-backend", image=image)

FaultMode = Literal["NORMAL", "MOTOR_BEARING_DRAG", "BATTERY_THERMAL_SAG"]


# --------------------------------------------------------------------------- Monte Carlo fan-out


# min_containers=1 keeps one rollout worker always warm so a fault injection never waits on a cold start.
@app.function(cpu=1.0, timeout=60, scaledown_window=300, min_containers=1)
def run_monte_carlo_rollout(params: dict) -> dict:
    """One 120-step randomized rollout from the live snapshot (runs in its own Modal container)."""
    return simulate_rollout(params)


# If the fan-out stalls (e.g. inputs routed to a container that is still cold-starting), recompute
# in-process. Rollouts are seeded, so the local result is identical to what Modal would return.
HORIZON_DEADLINE_S = 2.5
_fanout_pool = ThreadPoolExecutor(max_workers=8)


def run_parallel_horizon(
    snapshot: dict, num_rollouts: int = 48, history: list[dict] | None = None
) -> dict:
    """Fan out num_rollouts rollouts concurrently with .map() on Modal; local loop elsewhere."""
    params = build_rollout_params(snapshot, history or [], num_rollouts)
    start = time.perf_counter()
    if modal.is_local():
        results, backend = [simulate_rollout(p) for p in params], "local"
    else:
        future = _fanout_pool.submit(lambda: list(run_monte_carlo_rollout.map(params)))
        try:
            results, backend = future.result(timeout=HORIZON_DEADLINE_S), "modal"
        except FuturesTimeout:
            results, backend = [simulate_rollout(p) for p in params], "local-fallback"
    return summarize(results, time.perf_counter() - start, backend)


agent.register_horizon_runner(run_parallel_horizon)


# --------------------------------------------------------------------------- request models


class TickRequest(BaseModel):
    faultMode: FaultMode = "NORMAL"
    step: int = Field(0, ge=0)


class TelemetrySnapshot(BaseModel):
    model_config = ConfigDict(extra="allow")

    timestamp: int
    flightPhase: str
    batteryTempC: float
    motorTempC: float
    voltageV: float
    currentA: float
    status: Literal["NORMAL", "WARNING", "CRITICAL"]
    activeFault: str | None = None


class DiagnoseRequest(TelemetrySnapshot):
    recentHistory: list[TelemetrySnapshot] = Field(default_factory=list)


class AskRequest(BaseModel):
    question: str = Field(min_length=1, max_length=1000)
    latestTelemetry: TelemetrySnapshot


# --------------------------------------------------------------------------- FastAPI app

web_app = FastAPI(title="VayuSense API")
web_app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def _anthropic_error(e: Exception) -> HTTPException:
    if isinstance(e, anthropic.RateLimitError):
        return HTTPException(429, "Claude rate limit reached; retry shortly")
    if isinstance(e, anthropic.APIStatusError):
        return HTTPException(502, f"Claude API error ({e.status_code}): {e.message}")
    if isinstance(e, anthropic.APIConnectionError):
        return HTTPException(503, "Could not reach the Claude API")
    return HTTPException(500, str(e))


@web_app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@web_app.post("/api/tick")
def tick(req: TickRequest) -> dict[str, Any]:
    return generate_tick(req.faultMode, req.step)


@web_app.get("/api/tick")
def tick_get(faultMode: FaultMode = "NORMAL", step: int = 0) -> dict[str, Any]:
    return tick(TickRequest(faultMode=faultMode, step=step))


@web_app.post("/api/diagnose")
def diagnose(req: DiagnoseRequest) -> dict[str, Any]:
    snapshot = req.model_dump(exclude={"recentHistory"})
    history = [h.model_dump() for h in req.recentHistory]
    try:
        return diagnose_telemetry(snapshot, history)
    except (anthropic.APIError, RuntimeError, ValueError) as e:
        raise _anthropic_error(e) from e


class HorizonRequest(TelemetrySnapshot):
    recentHistory: list[TelemetrySnapshot] = Field(default_factory=list)
    numRollouts: int = Field(48, ge=1, le=256)


@web_app.post("/api/horizon")
def horizon(req: HorizonRequest) -> dict[str, Any]:
    """Debug/demo endpoint: run the Monte Carlo fan-out directly, without Claude."""
    snapshot = req.model_dump(exclude={"recentHistory", "numRollouts"})
    return run_parallel_horizon(snapshot, req.numRollouts, [h.model_dump() for h in req.recentHistory])


@web_app.post("/api/ask")
def ask(req: AskRequest) -> dict[str, Any]:
    try:
        return answer_operator_question(req.question, req.latestTelemetry.model_dump())
    except (anthropic.APIError, ValueError) as e:
        raise _anthropic_error(e) from e


@app.function(secrets=[modal.Secret.from_name("anthropic-secret")], scaledown_window=300)
@modal.concurrent(max_inputs=50)
@modal.asgi_app()
def fastapi_app() -> FastAPI:
    # Runs once per container start: resolve model IDs (models.list) and open the HTTPS
    # connection now, so the first /api/diagnose after a cold start doesn't pay for it.
    agent.resolve_model(agent.DIAGNOSIS_MODEL_PREFERRED, "haiku")
    agent.resolve_model(agent.QA_MODEL_PREFERRED, "haiku")
    return web_app
