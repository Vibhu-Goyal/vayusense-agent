"""VayuSense maintenance agent: Claude tool-use diagnosis + operator Q&A.

Uses the official Anthropic SDK. Credentials come from ANTHROPIC_API_KEY
(or any other source the zero-arg Anthropic() client resolves).
"""

from __future__ import annotations

import json
import random
from functools import lru_cache
from typing import Any

import anthropic

from simulator import load_specs

DIAGNOSIS_MODEL_PREFERRED = "claude-sonnet-5-5"
QA_MODEL_PREFERRED = "claude-haiku-5-5"
MAX_AGENT_TURNS = 8
HISTORY_WINDOW = 12  # most recent snapshots sent to Claude

PRIORITIES = ["LOW", "MEDIUM", "HIGH", "CRITICAL"]
SEVERITIES = ["NORMAL", "WARNING", "CRITICAL"]


@lru_cache(maxsize=1)
def get_client() -> anthropic.Anthropic:
    return anthropic.Anthropic()


@lru_cache(maxsize=4)
def resolve_model(preferred: str, family: str) -> str:
    """Use `preferred` if the account can see it; otherwise the newest model in `family`."""
    try:
        ids = [m.id for m in get_client().models.list(limit=100)]
    except anthropic.APIError:
        return preferred  # can't list; let the real request surface any problem
    if preferred in ids:
        return preferred
    # models.list returns newest first
    return next((i for i in ids if family in i), preferred)


# --------------------------------------------------------------------------- tools


def get_component_specs(component_type: str) -> dict[str, Any]:
    """Return operating thresholds for 'battery' or 'motor' from specs.json."""
    specs = load_specs()
    key = component_type.strip().lower()
    if key in ("battery", "batteries", "lipo"):
        return {"aircraft": specs["aircraft"]["name"], "component": "battery", **specs["battery"]}
    if key in ("motor", "motors"):
        return {"aircraft": specs["aircraft"]["name"], "component": "motor", **specs["motors"]}
    raise ValueError(f"Unknown component_type {component_type!r}; use 'battery' or 'motor'.")


_CHECKLISTS = {
    "motor": [
        "Spin each rotor by hand with props removed and compare resistance/grinding against a known-good motor",
        "Inspect motor bell, stator gap and shaft for debris, rub marks, play or a bent shaft; check bearing for roughness",
        "Measure ESC phase-to-phase resistance and run a 30 s bench spin, logging current and temperature",
    ],
    "battery": [
        "Ground the pack and let it cool in a LiPo-safe bag; inspect for swelling, punctures or hot spots",
        "Measure per-cell resting voltage and internal resistance; flag any cell >0.05 V or >30% IR off its siblings",
        "Inspect balance lead, XT60/XT90 connector and power wiring for heat discoloration; quarantine pack if any check fails",
    ],
}


def create_maintenance_ticket(component: str, priority: str, fault_summary: str) -> dict[str, Any]:
    """Create a ground-inspection ticket with an ID and a 3-step checklist."""
    priority = priority.strip().upper()
    if priority not in PRIORITIES:
        raise ValueError(f"priority must be one of {PRIORITIES}, got {priority!r}")
    lowered = f"{component} {fault_summary}".lower()
    kind = "battery" if any(w in lowered for w in ("battery", "lipo", "cell", "pack")) else "motor"
    return {
        "ticketId": f"VS-{random.randint(1000, 9999)}",
        "component": component,
        "priority": priority,
        "checklist": _CHECKLISTS[kind],
    }


TOOL_IMPLS = {
    "get_component_specs": lambda args: get_component_specs(args["component_type"]),
    "create_maintenance_ticket": lambda args: create_maintenance_ticket(
        args["component"], args["priority"], args["fault_summary"]
    ),
}

TOOLS = [
    {
        "name": "get_component_specs",
        "description": (
            "Look up the manufacturer operating specs and WARNING/CRITICAL thresholds for a drone "
            "component (6S LiPo battery pack or 2306 brushless motors). Call this before judging "
            "whether a telemetry value is abnormal."
        ),
        "strict": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "component_type": {"type": "string", "enum": ["battery", "motor"]},
            },
            "required": ["component_type"],
            "additionalProperties": False,
        },
    },
    {
        "name": "create_maintenance_ticket",
        "description": (
            "Open a ground-maintenance ticket for a component showing a fault. Returns a ticket ID "
            "(VS-XXXX) and a 3-step ground inspection checklist. Call this once whenever severity is "
            "WARNING or CRITICAL; do not call it for NORMAL telemetry."
        ),
        "strict": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "component": {
                    "type": "string",
                    "description": "Specific component, e.g. 'Brushless Motor #2 (2306 1700KV)' or '6S 6000mAh LiPo pack'",
                },
                "priority": {"type": "string", "enum": PRIORITIES},
                "fault_summary": {"type": "string", "description": "One-sentence description of the fault"},
            },
            "required": ["component", "priority", "fault_summary"],
            "additionalProperties": False,
        },
    },
]

# What Claude writes itself. toolsInvoked and ticket are filled in from the real
# tool executions so they can't be hallucinated.
DIAGNOSIS_SCHEMA = {
    "type": "object",
    "properties": {
        "severity": {"type": "string", "enum": SEVERITIES},
        "headline": {"type": "string"},
        "plainEnglishExplanation": {"type": "string"},
        "estimatedMinutesToFailure": {"type": ["number", "null"]},
        "recommendedAction": {"type": "string"},
    },
    "required": ["severity", "headline", "plainEnglishExplanation", "estimatedMinutesToFailure", "recommendedAction"],
    "additionalProperties": False,
}

DIAGNOSIS_SYSTEM = """You are VayuSense, a predictive-maintenance engineer for small commercial drone operators \
(survey, inspection, delivery). You watch live telemetry from a 6S LiPo inspection quadcopter with 2306 brushless motors.

For every request:
1. Call get_component_specs for each component relevant to the readings (usually both battery and motor) and compare \
the telemetry against those thresholds. Use the recent history to judge trend and rate of change, not just the latest value.
2. Decide severity using the contract thresholds: NORMAL (batteryTempC < 48, motorTempC < 72, voltageV > 21.4), \
WARNING (batteryTempC 48-56, motorTempC 72-85, voltageV 20.4-21.4), CRITICAL (batteryTempC > 56, motorTempC > 85, \
voltageV < 20.4). Use the worst channel. Rising current at constant hover with rising motor temperature points to \
mechanical drag (bearing wear, debris); rising battery temperature with collapsing voltage points to a degrading cell.
3. If severity is WARNING or CRITICAL, call create_maintenance_ticket exactly once (priority HIGH for WARNING, \
CRITICAL for CRITICAL unless the trend justifies otherwise).
4. Finish with the diagnosis JSON. Write for a pilot, not an engineer: a short headline, a 1-2 sentence plain-English \
explanation, a concrete recommended action with a time window. Estimate minutes until a CRITICAL threshold is crossed \
(or until damage, if already CRITICAL) by extrapolating the trend; telemetry ticks are 1 second apart. Use null when \
NORMAL with no adverse trend."""


def _run_tool(name: str, args: dict[str, Any]) -> tuple[str, bool]:
    try:
        return json.dumps(TOOL_IMPLS[name](args)), False
    except KeyError:
        return f"Unknown tool {name!r}", True
    except (ValueError, TypeError) as e:
        return str(e), True


def diagnose_telemetry(snapshot: dict[str, Any], recent_history: list[dict[str, Any]]) -> dict[str, Any]:
    """Run the Claude tool-use loop and return an AgentDiagnosis dict (see CLAUDE.md)."""
    client = get_client()
    model = resolve_model(DIAGNOSIS_MODEL_PREFERRED, "sonnet")

    history = recent_history[-HISTORY_WINDOW:]
    messages: list[dict[str, Any]] = [
        {
            "role": "user",
            "content": (
                f"Latest telemetry snapshot:\n{json.dumps(snapshot)}\n\n"
                f"Recent history (oldest first, 1 s apart, {len(history)} ticks):\n{json.dumps(history)}\n\n"
                "Diagnose the aircraft's condition."
            ),
        }
    ]

    tools_invoked: list[str] = []
    ticket: dict[str, Any] | None = None

    for _ in range(MAX_AGENT_TURNS):
        response = client.beta.messages.create(
            model=model,
            max_tokens=16000,
            system=DIAGNOSIS_SYSTEM,
            tools=TOOLS,
            messages=messages,
            output_config={"effort": "medium", "format": {"type": "json_schema", "schema": DIAGNOSIS_SCHEMA}},
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",  # on a safety-classifier refusal, retry on a fallback model server-side
        )

        if response.stop_reason == "refusal":
            raise RuntimeError("Claude declined to diagnose this telemetry (stop_reason=refusal)")
        if response.stop_reason == "max_tokens":
            raise RuntimeError("Diagnosis hit max_tokens before finishing")

        tool_uses = [b for b in response.content if b.type == "tool_use"]
        if response.stop_reason != "tool_use" or not tool_uses:
            text = next((b.text for b in response.content if b.type == "text"), None)
            if text is None:
                raise RuntimeError(f"No diagnosis text returned (stop_reason={response.stop_reason})")
            diagnosis = json.loads(text)
            diagnosis["toolsInvoked"] = tools_invoked
            diagnosis["ticket"] = ticket
            return diagnosis

        messages.append({"role": "assistant", "content": response.content})
        results = []
        for block in tool_uses:
            if block.name not in tools_invoked:  # unique names, in first-call order
                tools_invoked.append(block.name)
            content, is_error = _run_tool(block.name, block.input)
            if block.name == "create_maintenance_ticket" and not is_error:
                ticket = json.loads(content)
            results.append({"type": "tool_result", "tool_use_id": block.id, "content": content, "is_error": is_error})
        messages.append({"role": "user", "content": results})

    raise RuntimeError(f"Agent did not finish within {MAX_AGENT_TURNS} turns")


# --------------------------------------------------------------------------- operator Q&A

QA_SCHEMA = {
    "type": "object",
    "properties": {
        "answer": {"type": "string"},
        "safeToContinue": {"type": "boolean"},
    },
    "required": ["answer", "safeToContinue"],
    "additionalProperties": False,
}

QA_SYSTEM = """You are VayuSense, a co-pilot answering a drone operator's questions mid-flight. The aircraft is a 6S LiPo \
inspection quadcopter with 2306 brushless motors. Thresholds: NORMAL (batteryTempC < 48, motorTempC < 72, voltageV > 21.4), \
WARNING (batteryTempC 48-56, motorTempC 72-85, voltageV 20.4-21.4), CRITICAL (batteryTempC > 56, motorTempC > 85, \
voltageV < 20.4). Answer in at most 3 short sentences of plain English, grounded in the telemetry provided. \
safeToContinue is true only if the telemetry is NORMAL and nothing in it suggests an emerging fault; when in doubt, \
set it to false."""


def answer_operator_question(question: str, latest_telemetry: dict[str, Any]) -> dict[str, Any]:
    """Fast plain-English answer from Claude Haiku: { answer, safeToContinue }."""
    client = get_client()
    response = client.messages.create(
        model=resolve_model(QA_MODEL_PREFERRED, "haiku"),
        max_tokens=2048,
        system=QA_SYSTEM,
        messages=[
            {
                "role": "user",
                "content": f"Latest telemetry:\n{json.dumps(latest_telemetry)}\n\nOperator question: {question}",
            }
        ],
        output_config={"effort": "low", "format": {"type": "json_schema", "schema": QA_SCHEMA}},
    )
    text = next((b.text for b in response.content if b.type == "text"), None)
    if response.stop_reason == "refusal" or text is None:
        return {
            "answer": "I can't answer that right now. Follow your standard operating procedure and land if unsure.",
            "safeToContinue": latest_telemetry.get("status") == "NORMAL",
        }
    return json.loads(text)


if __name__ == "__main__":
    from simulator import generate_tick

    mode, step = "MOTOR_BEARING_DRAG", 32
    history = [generate_tick(mode, s) for s in range(step - HISTORY_WINDOW, step)]
    tick = generate_tick(mode, step)
    print("Input tick:", json.dumps(tick))
    assert tick["status"] == "WARNING", tick

    print(f"\n--- diagnose_telemetry ({resolve_model(DIAGNOSIS_MODEL_PREFERRED, 'sonnet')}) ---")
    diagnosis = diagnose_telemetry(tick, history)
    print(json.dumps(diagnosis, indent=2))
    assert diagnosis["toolsInvoked"], "expected Claude to call at least one tool"

    print(f"\n--- answer_operator_question ({resolve_model(QA_MODEL_PREFERRED, 'haiku')}) ---")
    print(json.dumps(answer_operator_question("Can I finish the last two inspection waypoints?", tick), indent=2))
