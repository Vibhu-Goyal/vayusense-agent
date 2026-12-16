/**
 * Offline stand-in for the Claude agent. Produces fault-specific
 * AgentDiagnosis / OperatorAnswer responses computed from the live telemetry
 * (current values + trend over recent history), so numbers in the narrative
 * match what the charts show.
 */
import type {
  AgentDiagnosis,
  DiagnoseRequest,
  OperatorAnswer,
  OperatorQuestion,
} from './agentApi'
import {
  THRESHOLDS,
  deriveStatus,
  levelAbove,
  levelBelow,
  type FaultMode,
  type TelemetrySnapshot,
} from './mockTelemetry'

// ---------------------------------------------------------------------------
// Component "spec sheet" (what get_component_specs would return)
// ---------------------------------------------------------------------------

const SPECS = {
  motor: {
    name: 'Brushless Motor #2 (2306 2450KV)',
    ratedContinuousC: THRESHOLDS.motorTempC.critical,
    failureC: 110, // bearing seizure / magnet demagnetisation onset
    hoverCurrentA: 14.8,
  },
  battery: {
    name: '6S LiPo Pack B3 (22.2 V, 5200 mAh)',
    maxOperatingC: THRESHOLDS.batteryTempC.critical,
    failureC: 65, // thermal-runaway onset band for LiPo
    cutoffV: 19.8, // 3.3 V/cell under load
  },
} as const

/** Estimated time to fly home from the inspection site. */
const RTH_MINUTES = 2

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type Cause = 'MOTOR' | 'BATTERY' | 'NONE'

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const id = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(id)
      reject(new DOMException('Aborted', 'AbortError'))
    })
  })

/** Change in a metric across the sampled window, plus the window length in seconds. */
function windowDelta(history: TelemetrySnapshot[], key: 'motorTempC' | 'batteryTempC' | 'voltageV') {
  const first = history[0]
  const last = history[history.length - 1]
  return { delta: last[key] - first[key], seconds: Math.max(1, last.timestamp - first.timestamp) }
}

function inferCause(t: TelemetrySnapshot): Cause {
  const fault: FaultMode | null = t.activeFault
  if (fault === 'MOTOR_BEARING_DRAG') return 'MOTOR'
  if (fault === 'BATTERY_THERMAL_SAG') return 'BATTERY'
  if (levelAbove(t.motorTempC, THRESHOLDS.motorTempC) !== 'NORMAL') return 'MOTOR'
  if (
    levelAbove(t.batteryTempC, THRESHOLDS.batteryTempC) !== 'NORMAL' ||
    levelBelow(t.voltageV, THRESHOLDS.voltageV) !== 'NORMAL'
  ) {
    return 'BATTERY'
  }
  return 'NONE'
}

const roundHalf = (v: number) => Math.round(v * 2) / 2
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/**
 * Fraction of headroom left before the next limit (1 = just crossed into this
 * level, 0 = at the next limit). WARNING heads toward the CRITICAL threshold;
 * CRITICAL heads toward the component's physical failure point.
 */
function headroom(v: number, warning: number, critical: number, failure: number, higherIsWorse: boolean) {
  const sgn = higherIsWorse ? 1 : -1
  const level = sgn * (v - critical) > 0 ? 'CRITICAL' : sgn * (v - warning) >= 0 ? 'WARNING' : 'NORMAL'
  if (level === 'NORMAL') return { level, frac: 1 }
  const [from, to] = level === 'WARNING' ? [warning, critical] : [critical, failure]
  return { level, frac: clamp((to - v) / (to - from), 0, 1) }
}

/**
 * Estimated minutes to failure. The demo simulator compresses minutes of
 * degradation into seconds, so instead of extrapolating the raw slope we size
 * the margin from remaining headroom: WARNING ≈ 2–7 min, CRITICAL ≈ 0.5–2.5 min.
 */
function failureMargin(cause: Cause, t: TelemetrySnapshot): number | null {
  const T = THRESHOLDS
  const bands =
    cause === 'MOTOR'
      ? [headroom(t.motorTempC, T.motorTempC.warning, T.motorTempC.critical, SPECS.motor.failureC, true)]
      : cause === 'BATTERY'
        ? [
            headroom(t.batteryTempC, T.batteryTempC.warning, T.batteryTempC.critical, SPECS.battery.failureC, true),
            headroom(t.voltageV, T.voltageV.warning, T.voltageV.critical, SPECS.battery.cutoffV, false),
          ]
        : []
  const critical = bands.filter((b) => b.level === 'CRITICAL')
  const warning = bands.filter((b) => b.level === 'WARNING')
  if (critical.length) return roundHalf(0.5 + 2 * Math.min(...critical.map((b) => b.frac)))
  if (warning.length) return roundHalf(2 + 5 * Math.min(...warning.map((b) => b.frac)))
  return cause === 'NONE' ? null : 8 // fault active but nothing over threshold yet
}

let ticketSeq = 1042
const nextTicketId = () => `VS-${ticketSeq++}`

const fmt = (v: number, dp = 1) => v.toFixed(dp)
const signed = (v: number) => `${v >= 0 ? '+' : ''}${fmt(v)}`

// ---------------------------------------------------------------------------
// /api/diagnose
// ---------------------------------------------------------------------------

export async function mockDiagnose(req: DiagnoseRequest, signal?: AbortSignal): Promise<AgentDiagnosis> {
  await sleep(2200, signal) // feel like a real tool-using agent round-trip

  const { recentHistory, ...t } = req
  const history = recentHistory.length ? recentHistory : [t]
  const status = deriveStatus(t)
  const cause = inferCause(t)
  const minutes = failureMargin(cause, t)

  if (cause === 'MOTOR') {
    const m = windowDelta(history, 'motorTempC')
    const excessPct = Math.max(0, Math.round((t.currentA / SPECS.motor.hoverCurrentA - 1) * 100))
    const critical = status === 'CRITICAL'
    return {
      severity: status === 'NORMAL' ? 'WARNING' : status,
      headline: critical
        ? 'Motor #2 Bearing Overheating — Land Now'
        : 'Front-Right Motor Bearing Drag Detected',
      plainEnglishExplanation:
        `Motor #2 is at ${fmt(t.motorTempC)} °C (${signed(m.delta)} °C in the last ${m.seconds} s) while the pack is supplying ${fmt(t.currentA)} A — ` +
        `about ${excessPct}% more than the ~${SPECS.motor.hoverCurrentA} A this airframe normally needs for the same work. ` +
        `More heat plus more current with no change in payload means the motor is fighting mechanical friction, almost certainly a dragging bearing. ` +
        (critical
          ? `It is now past its ${SPECS.motor.ratedContinuousC} °C continuous rating; above ~${SPECS.motor.failureC} °C the bearing can seize and the drone will lose that rotor.`
          : `It is still under its ${SPECS.motor.ratedContinuousC} °C continuous rating, but the trend will cross it soon.`),
      estimatedMinutesToFailure: minutes,
      recommendedAction: critical
        ? 'Abort the inspection and land at the nearest safe clearing immediately. Do not attempt full return-to-home at speed. Ground the airframe until motor #2 is inspected.'
        : `Abort the hover pattern and begin a controlled landing within ${Math.max(1, Math.floor((minutes ?? 4) / 2))} minutes; reduce aggressive manoeuvres to lower motor load. Inspect motor #2 bearings before the next sortie.`,
      toolsInvoked: ['get_component_specs', 'calculate_failure_margin', 'create_maintenance_ticket'],
      ticket: {
        ticketId: nextTicketId(),
        component: SPECS.motor.name,
        priority: critical ? 'CRITICAL' : 'HIGH',
        checklist: [
          'Check rotor spin resistance by hand (should spin freely, no grinding)',
          'Inspect motor bell and bearing for debris or play',
          'Verify ESC phase resistance on all three leads',
          'Replace bearing or swap motor; log hours on replacement',
        ],
      },
    }
  }

  if (cause === 'BATTERY') {
    const bt = windowDelta(history, 'batteryTempC')
    const bv = windowDelta(history, 'voltageV')
    const critical = status === 'CRITICAL'
    return {
      severity: status === 'NORMAL' ? 'WARNING' : status,
      headline: critical
        ? 'Battery Thermal Runaway Risk — Land Immediately'
        : 'Battery Cell Thermal Sag Developing',
      plainEnglishExplanation:
        `The pack is at ${fmt(t.batteryTempC)} °C (${signed(bt.delta)} °C in the last ${bt.seconds} s) and voltage has dropped to ${fmt(t.voltageV, 2)} V ` +
        `(${signed(bv.delta)} V over the same window) under a normal ${fmt(t.currentA)} A load. A healthy 6S pack would hold ~23.5 V here. ` +
        `Heat rising together with outsized voltage sag means one or more cells has growing internal resistance and is cooking itself. ` +
        (critical
          ? `It is past the ${SPECS.battery.maxOperatingC} °C operating limit — above ~${SPECS.battery.failureC} °C LiPo cells can vent or ignite, and voltage could hit the ${SPECS.battery.cutoffV} V cutoff, cutting power mid-air.`
          : `It is still flyable, but the margin is shrinking every minute.`),
      estimatedMinutesToFailure: minutes,
      recommendedAction: critical
        ? 'Land immediately at the nearest safe spot, away from people and structures. Disarm, disconnect the pack, and move it to a fire-safe container. Do NOT recharge.'
        : 'Cut the survey short and return-to-home now at moderate speed to limit current draw. Swap the pack before the next flight and quarantine this one for testing.',
      toolsInvoked: ['get_component_specs', 'calculate_failure_margin', 'create_maintenance_ticket'],
      ticket: {
        ticketId: nextTicketId(),
        component: SPECS.battery.name,
        priority: critical ? 'CRITICAL' : 'HIGH',
        checklist: [
          'Quarantine pack in a LiPo-safe bag — do not recharge',
          'Inspect for swelling, puffing or damaged wrap',
          'Measure per-cell voltages; flag imbalance > 0.05 V',
          'Run charger IR test and log internal resistance per cell',
        ],
      },
    }
  }

  return {
    severity: 'NORMAL',
    headline: 'All Systems Nominal',
    plainEnglishExplanation:
      `Motor ${fmt(t.motorTempC)} °C, battery ${fmt(t.batteryTempC)} °C and pack ${fmt(t.voltageV, 2)} V are all inside their normal bands, ` +
      `and none of them is trending toward a limit. Current draw of ${fmt(t.currentA)} A is in line with the ${t.flightPhase.replaceAll('_', ' ').toLowerCase()} phase.`,
    estimatedMinutesToFailure: null,
    recommendedAction: 'Continue the mission as planned. VayuSense will re-analyse automatically if any reading crosses a warning threshold.',
    toolsInvoked: ['get_component_specs', 'calculate_failure_margin'],
    ticket: null,
  }
}

// ---------------------------------------------------------------------------
// /api/ask
// ---------------------------------------------------------------------------

export async function mockAsk(req: OperatorQuestion, signal?: AbortSignal): Promise<OperatorAnswer> {
  await sleep(1400, signal)

  const { question, latestTelemetry: t } = req
  const status = deriveStatus(t)
  const cause = inferCause(t)
  const margin = failureMargin(cause, t)
  const q = question.toLowerCase()
  const what = cause === 'MOTOR' ? 'motor #2' : 'the battery pack'

  // Tight-but-feasible plans are still `true`; the answer text carries the caution.
  const reply = (safeToContinue: boolean, answer: string): OperatorAnswer => ({ answer, safeToContinue })

  const minutesAsked = Number(q.match(/(\d+(?:\.\d+)?)\s*(?:min|minute)/)?.[1] ?? NaN)
  const isMoreFlying = /survey|finish|continue|more|extra|keep/.test(q) || !Number.isNaN(minutesAsked)
  const isRth = /return|home|rth|land|come back/.test(q)

  if (isRth) {
    if (margin === null) {
      return reply(true, `Yes. All readings are nominal, so a normal return-to-home (~${RTH_MINUTES} min) is safe with plenty of margin.`)
    }
    if (margin >= RTH_MINUTES * 2) {
      return reply(true, `Yes — RTH takes about ${RTH_MINUTES} min and ${what} has roughly ${margin} min before failure. Start it now rather than finishing the pattern${cause === 'MOTOR' ? ', and fly at moderate speed to keep motor load down' : ''}.`)
    }
    if (margin >= RTH_MINUTES) {
      return reply(true, `Only just. RTH needs ~${RTH_MINUTES} min and ${what} has ~${margin} min left — less than 2× buffer. Go now at reduced speed, and be ready to set down early at any clear spot on the route.`)
    }
    return reply(false, `No. ${what[0].toUpperCase() + what.slice(1)} has ~${margin} min left but RTH needs ~${RTH_MINUTES} min. Land at the nearest safe clearing instead and recover the drone on foot.`)
  }

  if (isMoreFlying) {
    const extra = Number.isNaN(minutesAsked) ? 3 : minutesAsked
    const needed = extra + RTH_MINUTES
    if (margin === null) {
      return reply(true, `Yes. Motor ${fmt(t.motorTempC)} °C, battery ${fmt(t.batteryTempC)} °C and pack ${fmt(t.voltageV, 2)} V are all well inside limits. ${extra} more minutes plus the ~${RTH_MINUTES} min return is comfortably within margin.`)
    }
    if (margin >= needed * 1.5) {
      return reply(true, `Probably, but watch it. ${extra} min of survey + ~${RTH_MINUTES} min RTH = ${needed} min, and ${what} has ~${margin} min at the current trend. I'll re-check automatically if it escalates — abort if status turns CRITICAL.`)
    }
    return reply(false, `No. ${extra} min of survey plus ~${RTH_MINUTES} min to get home needs ${needed} min, but ${what} reaches failure in ~${margin} min at the current rate. Bank the data you have and ${margin >= RTH_MINUTES ? 'return home now' : 'land at the nearest safe spot'}.`)
  }

  // Generic question → status summary.
  return reply(
    margin === null || margin >= 5,
    margin === null
      ? `Everything is nominal: motor ${fmt(t.motorTempC)} °C, battery ${fmt(t.batteryTempC)} °C, pack ${fmt(t.voltageV, 2)} V at ${fmt(t.currentA)} A. No component is trending toward a limit.`
      : `Current status is ${status}. The limiting component is ${what}, with roughly ${margin} min of margin at the current trend. Ask me about specific plans (e.g. "can we do 2 more minutes?") and I'll check them against that margin.`,
  )
}
