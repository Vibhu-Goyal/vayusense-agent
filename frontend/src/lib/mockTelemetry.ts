/**
 * Telemetry API + offline fallback layer.
 *
 * If VITE_API_URL is set, each tick POSTs `{ faultMode, step }` to
 * `${VITE_API_URL}/api/tick` (see the shared contract in ../CLAUDE.md).
 * Otherwise — or if the request fails — a built-in physics simulator produces
 * the snapshot so the UI works immediately offline.
 */

import { API_URL } from './config'

// ---------------------------------------------------------------------------
// Shared contract types (mirror CLAUDE.md — do not change unilaterally)
// ---------------------------------------------------------------------------

export type FaultMode = 'NORMAL' | 'MOTOR_BEARING_DRAG' | 'BATTERY_THERMAL_SAG'
export type HealthStatus = 'NORMAL' | 'WARNING' | 'CRITICAL'

export interface TelemetrySnapshot {
  timestamp: number
  flightPhase: string
  batteryTempC: number
  motorTempC: number
  voltageV: number
  currentA: number
  status: HealthStatus
  activeFault: FaultMode | null
}

export interface TickRequest {
  faultMode: FaultMode
  step: number
}

export type TelemetrySource = 'API' | 'SIM'

export interface TickResult {
  snapshot: TelemetrySnapshot
  source: TelemetrySource
  /** Set when an API was configured but the call failed and we fell back. */
  error?: string
}

// ---------------------------------------------------------------------------
// Thresholds — mirror CLAUDE.md "Rules for step and Thresholds"
//   Temps:   WARNING at >= warning, CRITICAL at  > critical
//   Voltage: WARNING at <= warning, CRITICAL at  < critical
// Single source of truth for charts, per-metric chips and overall status.
// ---------------------------------------------------------------------------

export const THRESHOLDS = {
  motorTempC: { warning: 72, critical: 85 },
  batteryTempC: { warning: 48, critical: 56 },
  voltageV: { warning: 21.4, critical: 20.4 },
} as const

type Band = { readonly warning: number; readonly critical: number }

/** Level for a metric where higher is worse (temperatures). */
export const levelAbove = (v: number | undefined, t: Band): HealthStatus =>
  v === undefined ? 'NORMAL' : v > t.critical ? 'CRITICAL' : v >= t.warning ? 'WARNING' : 'NORMAL'

/** Level for a metric where lower is worse (pack voltage). */
export const levelBelow = (v: number | undefined, t: Band): HealthStatus =>
  v === undefined ? 'NORMAL' : v < t.critical ? 'CRITICAL' : v <= t.warning ? 'WARNING' : 'NORMAL'

const RANK: Record<HealthStatus, number> = { NORMAL: 0, WARNING: 1, CRITICAL: 2 }
export const statusRank = (s: HealthStatus) => RANK[s]

export function deriveStatus(s: Pick<TelemetrySnapshot, 'motorTempC' | 'batteryTempC' | 'voltageV'>): HealthStatus {
  const levels = [
    levelAbove(s.motorTempC, THRESHOLDS.motorTempC),
    levelAbove(s.batteryTempC, THRESHOLDS.batteryTempC),
    levelBelow(s.voltageV, THRESHOLDS.voltageV),
  ]
  return levels.reduce((worst, l) => (RANK[l] > RANK[worst] ? l : worst), 'NORMAL' as HealthStatus)
}

// ---------------------------------------------------------------------------
// Offline physics simulator
// ---------------------------------------------------------------------------

/** Mission profile for a roof-inspection sortie, in ticks (1 tick = 1 s). */
const PHASES: { name: string; ticks: number; load: number }[] = [
  { name: 'TAKEOFF', ticks: 8, load: 1.35 },
  { name: 'TRANSIT', ticks: 20, load: 1.0 },
  { name: 'INSPECTION_HOVER', ticks: 60, load: 1.1 },
  { name: 'TRANSIT', ticks: 20, load: 1.0 },
]
const CYCLE = PHASES.reduce((n, p) => n + p.ticks, 0)

function phaseAt(globalTick: number) {
  let t = globalTick % CYCLE
  for (const p of PHASES) {
    if (t < p.ticks) return p
    t -= p.ticks
  }
  return PHASES[0]
}

const round = (v: number, dp = 1) => Math.round(v * 10 ** dp) / 10 ** dp
const noise = (amp: number) => (Math.random() * 2 - 1) * amp
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/**
 * First-order thermal/electrical model. Each state variable relaxes toward a
 * target with its own time constant, so faults build up gradually and clear
 * gradually when the operator returns to normal flight.
 */
class DroneSimulator {
  private globalTick = 0
  private motorTempC = 58
  private batteryTempC = 39
  private restVoltageV = 25.0 // 6S pack, ~4.17 V/cell
  private sagV = 0 // extra internal-resistance sag from thermal fault
  private currentA = 14

  tick({ faultMode, step }: TickRequest): TelemetrySnapshot {
    this.globalTick += 1
    const phase = phaseAt(this.globalTick)
    // Fault severity ramps from 0 → 1 over ~40 s after injection.
    const severity = faultMode === 'NORMAL' ? 0 : clamp(step / 40, 0, 1)

    // --- Current draw -----------------------------------------------------
    // Bearing drag forces the ESCs to push more current for the same thrust.
    const dragA = faultMode === 'MOTOR_BEARING_DRAG' ? 7 * severity : 0
    const targetCurrent = 13.5 * phase.load + dragA
    this.currentA += (targetCurrent - this.currentA) * 0.35 + noise(0.4)

    // --- Motor temperature ------------------------------------------------
    // Ambient + I²R-ish heating, plus frictional heat from a dragging bearing.
    const frictionC = faultMode === 'MOTOR_BEARING_DRAG' ? 38 * severity : 0
    const targetMotor = 22 + 2.6 * this.currentA + frictionC
    this.motorTempC += (targetMotor - this.motorTempC) * 0.08 + noise(0.3)

    // --- Battery temperature ----------------------------------------------
    // A degraded cell heats internally; slower thermal mass than the motor.
    const cellHeatC = faultMode === 'BATTERY_THERMAL_SAG' ? 24 * severity : 0
    const targetBattery = 25 + 0.95 * this.currentA + cellHeatC
    this.batteryTempC += (targetBattery - this.batteryTempC) * 0.06 + noise(0.15)

    // --- Voltage ----------------------------------------------------------
    // Slow pack drain + load sag (I·R) + thermal-fault sag that grows with heat.
    this.restVoltageV = Math.max(23.4, this.restVoltageV - 0.004 * phase.load)
    const targetSag =
      faultMode === 'BATTERY_THERMAL_SAG' ? 3.4 * severity : 0
    this.sagV += (targetSag - this.sagV) * 0.1
    const loadSag = this.currentA * 0.045
    const voltageV = this.restVoltageV - loadSag - this.sagV + noise(0.05)

    const snap = {
      timestamp: Math.floor(Date.now() / 1000),
      flightPhase: phase.name,
      batteryTempC: round(this.batteryTempC),
      motorTempC: round(this.motorTempC),
      voltageV: round(voltageV, 2),
      currentA: round(Math.max(0, this.currentA)),
      activeFault: faultMode === 'NORMAL' ? null : faultMode,
    }
    return { ...snap, status: deriveStatus(snap) }
  }
}

const simulator = new DroneSimulator()

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

export { isApiConfigured } from './config'

export async function fetchTick(req: TickRequest, signal?: AbortSignal): Promise<TickResult> {
  if (API_URL) {
    try {
      const res = await fetch(`${API_URL}/api/tick`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req),
        signal,
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const snapshot = (await res.json()) as TelemetrySnapshot
      return { snapshot, source: 'API' }
    } catch (err) {
      if (signal?.aborted) throw err
      return {
        snapshot: simulator.tick(req),
        source: 'SIM',
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }
  return { snapshot: simulator.tick(req), source: 'SIM' }
}
