"""Modal deployment for the VayuSense backend.

    uv run modal serve modal_app.py    # hot-reloading dev URL
    uv run modal deploy modal_app.py   # persistent URL

Requires a Modal secret named "anthropic-secret" containing ANTHROPIC_API_KEY:
    uv run modal secret create anthropic-secret ANTHROPIC_API_KEY=sk-ant-...
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Literal

import anthropic
import modal
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field

from agent import answer_operator_question, diagnose_telemetry
from simulator import generate_tick

HERE = Path(__file__).parent

image = (
    modal.Image.debian_slim(python_version="3.13")
    .uv_pip_install("anthropic>=2.21.0", "fastapi[standard]>=0.168.1", "pydantic>=2.14.4")
    .add_local_file(HERE / "specs.json", "/root/specs.json")
    .add_local_python_source("simulator", "agent")
)

app = modal.App("vayusense-backend", image=image)

FaultMode = Literal["NORMAL", "MOTOR_BEARING_DRAG", "BATTERY_THERMAL_SAG"]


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
    return web_app
