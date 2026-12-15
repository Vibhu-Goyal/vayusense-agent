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