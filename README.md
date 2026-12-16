# VayuSense

**AI predictive maintenance for small drone operators.**
Live flight telemetry, plain-English fault diagnosis, and a GO / NO-GO co-pilot — powered by a Claude tool-calling agent and a serverless Monte Carlo failure simulator on Modal.

> Built for the **Anthropic × Modal Buildathon** at Imperial College London.

---

## Why

Airlines have predictive-maintenance platforms. The survey, inspection and delivery operator flying a single quadcopter over a roof does not. When a motor bearing starts dragging or a LiPo cell starts to cook, they find out from a chart they don't have time to read — or from the drone falling out of the sky.

VayuSense watches the telemetry for them and answers the only questions that matter mid-flight:

- **What's wrong?** — a one-line headline and a plain-English explanation.
- **How long have I got?** — minutes-to-failure, backed by 48 simulated futures.
- **What do I do?** — a concrete recommended action and a maintenance ticket with a checklist.
- **Can I finish the job?** — ask in plain English, get a GO / NO-GO answer.

## Features

| | |
|---|---|
| **Mission-control dashboard** | Single-screen dark UI: status banner, live motor/battery temperature and pack voltage/current charts (30 s rolling window, 1 Hz) with WARNING/CRITICAL threshold lines. |
| **Fault injection** | One click to inject `MOTOR_BEARING_DRAG` or `BATTERY_THERMAL_SAG`; faults ramp up realistically from the moment they're injected. |
| **Auto-triggered diagnosis** | When status escalates (NORMAL → WARNING → CRITICAL) the agent runs automatically and returns severity, headline, explanation, a live countdown to failure, recommended action, the tools it used, and a maintenance ticket with an interactive checklist. |
| **Parallel tool calling** | Claude calls `get_component_specs`, `simulate_failure_horizon` and `create_maintenance_ticket` **in parallel in a single turn**; the backend executes them concurrently. |
| **48-way Monte Carlo on Modal** | `simulate_failure_horizon` fans out 48 randomized 120-second rollouts across Modal containers with `.map()` and returns failure probability and p10 / median time-to-failure. |
| **Operator co-pilot** | Free-text Q&A plus one-tap presets (*"Can we finish 3 mins of survey?"*, *"Safe to return-to-home?"*) answered with a GO / NO-GO badge. |
| **Works offline** | Without a backend, the frontend runs a built-in TypeScript physics simulator and a fault-aware mock agent, so the full demo works before anything is deployed. |

## Architecture

```mermaid
flowchart LR
    subgraph Browser["Operator browser"]
        UI["React 19 + Vite dashboard<br/>StatusBanner · TelemetryGrid · AgentPanel"]
        FB["Offline fallback<br/>TS physics sim + mock agent"]
        UI -. "no VITE_API_URL /<br/>backend unreachable" .-> FB
    end

    subgraph Modal["Modal — vayusense-backend"]
        API["FastAPI via @modal.asgi_app<br/>/api/tick · /api/diagnose · /api/ask"]
        SIM["Coupled physics simulator<br/>simulator.py — seeded per (faultMode, step)"]
        AGENT["Claude diagnosis agent<br/>agent.py — Claude Haiku 5.5"]

        subgraph TOOLS["Turn 1: parallel tool calls (executed concurrently)"]
            T1["get_component_specs<br/>specs.json"]
            T2["simulate_failure_horizon"]
            T3["create_maintenance_ticket"]
        end

        subgraph MC["run_monte_carlo_rollout.map() — 48 rollouts"]
            W1["Rollout 1"]
            W2["Rollout 2"]
            WN["… Rollout 48<br/>120 s coupled thermal-electrical model<br/>horizon.py"]
        end
    end

    CLAUDE[("Anthropic<br/>Messages API")]

    UI -- "POST /api/tick (1 Hz)" --> API
    UI -- "POST /api/diagnose<br/>on status escalation" --> API
    UI -- "POST /api/ask" --> API
    API --> SIM
    API --> AGENT
    AGENT <-->|"tool_use / tool_result<br/>then diagnosis JSON"| CLAUDE
    AGENT --> T1
    AGENT --> T2
    AGENT --> T3
    T2 -- ".map(params)" --> W1
    T2 --> W2
    T2 --> WN
```

### How a diagnosis happens

1. The dashboard polls `POST /api/tick` once a second. The backend simulator returns a `TelemetrySnapshot` and classifies it against the thresholds below.
2. When overall status **escalates**, the dashboard sends the current snapshot plus the last 10 ticks to `POST /api/diagnose`.
3. **Turn 1** — Claude is given forced tool use (`tool_choice: any`) and calls all three tools in one response. The backend runs them concurrently in a thread pool:
   - `get_component_specs` — rated limits for the motor or battery from `specs.json`.
   - `simulate_failure_horizon` — fans 48 seeded rollouts out across Modal containers with `run_monte_carlo_rollout.map()`. Each rollout steps a coupled thermal-electrical model 120 s forward under randomized ambient temperature, wind load and resistance drift, and records the first CRITICAL crossing. One container is kept warm (`min_containers=1`). If the fan-out misses a 2.5 s deadline, the same seeded rollouts are recomputed in-process, so the result is identical.
   - `create_maintenance_ticket` — a ticket ID, priority and component-specific checklist.
4. **Turn 2** — Claude writes the diagnosis JSON, citing the simulation in plain words (e.g. *"46 of 48 simulated flights hit the 85 °C limit"*). `estimatedMinutesToFailure` uses the Monte Carlo median, falling back to p10.
5. `POST /api/ask` uses a quick in-process horizon run plus a single structured-output Claude call, so co-pilot answers come back fast. It returns `{ answer, safeToContinue }`.

### The physics

The rollout model in `backend/horizon.py` is a lumped, first-order thermal-electrical model calibrated to the nominal hover values in `specs.json`:

- **Motor** — `dT/dt = (T_eq − T) / τ_m`, where `T_eq` grows with `(I / I_nom)²` and a copper temperature coefficient. Bearing drag or wind raises current, so heat rises quadratically.
- **Battery** — internal resistance is inferred from voltage sag, `(OCV − V) / I`. Self-heating scales with `I²R`, and a hot, degrading cell's resistance climbs faster. That feedback loop is what makes thermal sag run away.
- **Voltage** — `V = OCV(charge drawn) − I · R`.

## Thresholds

Defined in the shared contract (`CLAUDE.md`) and used identically by the backend classifier, the Claude system prompts and the dashboard. **The worst channel sets overall status.**

| Channel | NORMAL | WARNING | CRITICAL | Physical context (`specs.json`) |
|---|---|---|---|---|
| Motor temperature | < 72 °C | 72 – 85 °C | > 85 °C | 85 °C ≈ onset of N52 magnet demagnetisation and winding-insulation stress |
| Battery temperature | < 48 °C | 48 – 56 °C | > 56 °C | 58 °C max continuous rating; thermal-runaway risk rises sharply past 60 °C |
| Pack voltage (6S) | > 21.4 V | 20.4 – 21.4 V | < 20.4 V | 21.4 V = 3.57 V/cell (land soon) · 20.4 V = 3.40 V/cell (land now) · 19.8 V = 3.30 V/cell (cell damage) |

## API

Full request/response contracts live in [`CLAUDE.md`](./CLAUDE.md).

| Endpoint | Purpose |
|---|---|
| `POST /api/tick` (also `GET`) | `{ faultMode, step }` → `TelemetrySnapshot`. `step` resets to 0 when `faultMode` changes and increments once per second. |
| `POST /api/diagnose` | `TelemetrySnapshot` + `recentHistory` → `AgentDiagnosis` (severity, headline, explanation, minutes-to-failure, action, tools invoked, ticket). |
| `POST /api/ask` | `{ question, latestTelemetry }` → `{ answer, safeToContinue }`. |
| `POST /api/horizon` | Debug: run the Monte Carlo fan-out directly, without Claude. |
| `GET /api/health` | Liveness check. |

## Tech stack

- **Frontend** — React 19, TypeScript, Vite 8, Tailwind CSS 4, Recharts 3, Lucide React
- **Backend** — Python 3.14 managed with `uv`, FastAPI, Pydantic, Modal, Anthropic Python SDK
- **Model** — Claude Haiku 5.5 for both diagnosis and Q&A, picked for latency

## Repository layout

```
vayusense-agent/
├── CLAUDE.md                  # Shared API & JSON contract (source of truth)
├── backend/                   # Owned by Tanish
│   ├── modal_app.py           # Modal app: FastAPI endpoints + Monte Carlo .map() fan-out
│   ├── agent.py               # Claude diagnosis agent (parallel tools) + operator Q&A
│   ├── horizon.py             # Monte Carlo rollout physics (pure Python)
│   ├── simulator.py           # Seeded telemetry simulator + threshold classifier
│   └── specs.json             # Aircraft, motor and battery specifications
└── frontend/                  # Owned by Vibhu
    └── src/
        ├── components/        # StatusBanner, TelemetryGrid, AgentPanel
        ├── hooks/             # useTelemetry (1 Hz polling), useAgent (diagnosis + Q&A)
        └── lib/               # API clients, offline physics simulator, mock agent
```

## Local setup

### Prerequisites

- **Node.js 22+** and npm
- **[uv](https://docs.astral.sh/uv/)**, which installs the right Python for you
- A **[Modal](https://modal.com)** account
- An **Anthropic API key**

### 1. Backend (Modal)

```bash
cd backend
uv sync

# One-time: authenticate Modal and store your Anthropic key as a Modal secret
uv run modal setup
uv run modal secret create anthropic-secret ANTHROPIC_API_KEY=sk-ant-...

# Hot-reloading dev deployment (prints your endpoint URL)
uv run modal serve modal_app.py

# …or a persistent deployment
uv run modal deploy modal_app.py
```

Smoke-test it with the URL Modal prints:

```bash
curl -X POST "$VAYUSENSE_URL/api/tick" \
  -H "Content-Type: application/json" \
  -d '{"faultMode": "MOTOR_BEARING_DRAG", "step": 30}'
```

To try the agent without deploying (the Monte Carlo horizon runs as a local loop):

```bash
ANTHROPIC_API_KEY=sk-ant-... uv run python agent.py
```

### 2. Frontend

```bash
cd frontend
npm install

# Point the dashboard at your Modal endpoint (omit this to run fully offline)
echo "VITE_API_URL=https://<your-modal-endpoint>.modal.run" > .env

npm run dev        # http://localhost:5173
```

Other scripts: `npm run build` (type-check and production build), `npm run lint`, `npm run preview`.

> **No backend yet?** Skip the `.env` file. The dashboard falls back to its built-in physics simulator and mock agent, and labels itself *Simulator* / *Offline agent*. If a configured backend becomes unreachable, it falls back the same way, one request at a time.

## Demo walkthrough

1. Open the dashboard. Status is **NORMAL** and the agent panel reads *All Systems Nominal — Monitoring Live Telemetry*.
2. Click **Inject Motor Bearing Fault**. Motor temperature and current climb. When status hits **WARNING** the agent fires automatically: watch the loading state, then the diagnosis, the countdown, the tool badges and ticket `VS-xxxx`.
3. Let it escalate to **CRITICAL**. The agent re-runs with a more urgent assessment.
4. Tap **"Can we finish 3 mins of survey?"** or **"Safe to return-to-home?"** for a GO / NO-GO answer.
5. Click **Normal Flight**. The panel returns to standby as readings cool. **Re-analyze** runs an on-demand health check at any time.
6. Try **Inject Battery Thermal Sag** for the coupled battery heating and voltage-collapse scenario.

## Team

- **Tanish** — backend: Modal, simulator, Monte Carlo horizon, Claude agent
- **Vibhu** — frontend: dashboard, agent panel, offline fallback
