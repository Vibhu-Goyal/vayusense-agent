# VayuSense — AI Predictive Maintenance Agent for Small Drone Operators

## Project Context
Built for the Anthropic × Modal Buildathon (Imperial College London). VayuSense brings real-time flight telemetry and plain-English predictive maintenance to small commercial drone operators (survey, inspection, delivery) underserved by enterprise airline platforms.

## Folder Ownership
- `/backend`: Python 3.11+, `uv`, Modal (`@modal.asgi_app`), Anthropic Python SDK (`anthropic`). Owned by Tanish.
- `/frontend`: React 18+, TypeScript, Vite, Tailwind CSS, Recharts, Lucide React. Owned by Vibhu.

## Shared API & JSON Contract (DO NOT CHANGE WITHOUT UPDATING BOTH SIDES)

### 1. TelemetrySnapshot (GET/POST `/api/tick`)
Request body: `{ "faultMode": "NORMAL" | "MOTOR_BEARING_DRAG" | "BATTERY_THERMAL_SAG", "step": number }`
Response body:
```json
{
  "timestamp": 1734350400,
  "flightPhase": "INSPECTION_HOVER",
  "batteryTempC": 42.1,
  "motorTempC": 61.4,
  "voltageV": 22.8,
  "currentA": 14.5,
  "status": "NORMAL",
  "activeFault": null
}
Rules for `step` and Thresholds:
- `step` resets to `0` whenever `faultMode` changes and increments by `1` each second so faults ramp up from the moment injected.
- `NORMAL`: batteryTempC < 48, motorTempC < 72, voltageV > 21.4
- `WARNING`: batteryTempC 48–56 OR motorTempC 72–85 OR voltageV 20.4–21.4
- `CRITICAL`: batteryTempC > 56 OR motorTempC > 85 OR voltageV < 20.4

### 2. AgentDiagnosis (POST `/api/diagnose`)
Request body: `TelemetrySnapshot` + `{ "recentHistory": TelemetrySnapshot[] }`
Response body:
```json
{
  "severity": "WARNING",
  "headline": "Front-Right Motor Bearing Drag Detected",
  "plainEnglishExplanation": "Motor temperature is climbing rapidly alongside elevated current draw, indicating mechanical friction.",
  "estimatedMinutesToFailure": 3.5,
  "recommendedAction": "Abort hover pattern and initiate controlled landing within 2 minutes; inspect motor #2 bearings before next sortie.",
  "toolsInvoked": ["get_component_specs", "create_maintenance_ticket"],
  "ticket": {
    "ticketId": "VS-1042",
    "component": "Brushless Motor #2 (2306 2450KV)",
    "priority": "HIGH",
    "checklist": ["Check rotor spin resistance by hand", "Inspect motor bell for debris", "Verify ESC phase resistance"]
  }
}
```

### 3. OperatorQuestion (POST `/api/ask`)
Request body:
```json
{
  "question": "Can we finish 3 mins of survey?",
  "latestTelemetry": { "timestamp": 1734350400, "flightPhase": "INSPECTION_HOVER", "batteryTempC": 42.1, "motorTempC": 61.4, "voltageV": 22.8, "currentA": 14.5, "status": "NORMAL", "activeFault": null }
}
```
`latestTelemetry` is a full `TelemetrySnapshot` (see §1).

Response body:
```json
{
  "answer": "No. 3 min of survey plus ~2 min to get home needs 5 min, but motor #2 reaches failure in ~1.5 min. Land at the nearest safe spot.",
  "safeToContinue": false
}
```
Frontend renders `safeToContinue: true` as a **GO** badge and `false` as a **NO-GO** badge next to `answer`. Tight-but-feasible plans should return `true` and put the caveat in `answer`.