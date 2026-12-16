import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ask,
  diagnose,
  type AgentDiagnosis,
  type AgentSource,
  type OperatorAnswer,
} from '../lib/agentApi'
import { statusRank, type TelemetrySnapshot } from '../lib/mockTelemetry'

/** Ticks sent to /api/diagnose as recentHistory. */
export const AGENT_HISTORY = 10
/**
 * Consecutive NORMAL ticks that count as "back to NORMAL": the agent panel
 * auto-clears and a new escalation can re-trigger diagnosis. Debounces noise
 * flickering around a threshold.
 */
const SETTLE_TICKS = 3

export interface DiagnosisState {
  data: AgentDiagnosis | null
  loading: boolean
  source: AgentSource | null
  error: string | null
  /** Why the displayed diagnosis ran, e.g. "NORMAL → WARNING" or "Manual re-analysis". */
  trigger: string | null
  /** Trigger of the in-flight request, while loading. */
  pendingTrigger: string | null
  /** Wall-clock ms when the diagnosis arrived (anchors the countdown). */
  receivedAt: number | null
}

export interface QaExchange {
  question: string
  answer: OperatorAnswer | null
  loading: boolean
  source: AgentSource | null
}

const EMPTY_DIAGNOSIS: DiagnosisState = {
  data: null,
  loading: false,
  source: null,
  error: null,
  trigger: null,
  pendingTrigger: null,
  receivedAt: null,
}

export function useAgent(latest: TelemetrySnapshot | null, history: TelemetrySnapshot[]) {
  const [diagnosis, setDiagnosis] = useState<DiagnosisState>(EMPTY_DIAGNOSIS)
  const [qa, setQa] = useState<QaExchange | null>(null)

  // Latest telemetry in refs so callbacks stay stable.
  const latestRef = useRef(latest)
  const historyRef = useRef(history)
  useEffect(() => {
    latestRef.current = latest
    historyRef.current = history
  }, [latest, history])

  const diagAbort = useRef<AbortController | null>(null)
  const askAbort = useRef<AbortController | null>(null)

  const runDiagnosis = useCallback((trigger: string) => {
    const snap = latestRef.current
    if (!snap) return
    diagAbort.current?.abort()
    const controller = new AbortController()
    diagAbort.current = controller

    setDiagnosis((d) => ({ ...d, loading: true, pendingTrigger: trigger }))
    diagnose({ ...snap, recentHistory: historyRef.current.slice(-AGENT_HISTORY) }, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return
        setDiagnosis({
          data: res.data,
          loading: false,
          source: res.source,
          error: res.error ?? null,
          trigger,
          pendingTrigger: null,
          receivedAt: Date.now(),
        })
      })
      .catch(() => {
        /* superseded by a newer request */
      })
  }, [])

  /**
   * Return the panel to standby: cancel in-flight agent calls and clear the
   * diagnosis, ticket and Q&A. Escalation tracking (`peak`) is deliberately
   * kept, so readings still cooling down after a fault don't immediately
   * re-trigger a diagnosis.
   */
  const reset = useCallback(() => {
    diagAbort.current?.abort()
    askAbort.current?.abort()
    setDiagnosis(EMPTY_DIAGNOSIS)
    setQa(null)
  }, [])

  // --- Automatic trigger on status escalation ------------------------------
  // `peak` is the highest status seen since telemetry last settled to NORMAL,
  // so noise flickering around a threshold doesn't spam the agent.
  const peakRef = useRef(0)
  const prevStatusRef = useRef<TelemetrySnapshot['status']>('NORMAL')
  const normalStreakRef = useRef(0)

  useEffect(() => {
    if (!latest) return
    const status = latest.status
    const rank = statusRank(status)
    const prev = prevStatusRef.current
    prevStatusRef.current = status

    if (rank === 0) {
      normalStreakRef.current += 1
      // Settled back to NORMAL after an escalation → clear the fault UI.
      if (normalStreakRef.current >= SETTLE_TICKS && peakRef.current > 0) {
        peakRef.current = 0
        reset()
      }
      return
    }
    normalStreakRef.current = 0
    if (rank > peakRef.current) {
      peakRef.current = rank
      runDiagnosis(`${prev} → ${status}`)
    }
  }, [latest, runDiagnosis, reset])

  const reanalyze = useCallback(() => runDiagnosis('Manual re-analysis'), [runDiagnosis])

  // --- Operator Q&A --------------------------------------------------------
  const askQuestion = useCallback((question: string) => {
    const snap = latestRef.current
    const q = question.trim()
    if (!snap || !q) return
    askAbort.current?.abort()
    const controller = new AbortController()
    askAbort.current = controller

    setQa({ question: q, answer: null, loading: true, source: null })
    ask({ question: q, latestTelemetry: snap }, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return
        setQa({ question: q, answer: res.data, loading: false, source: res.source })
      })
      .catch(() => {
        /* superseded */
      })
  }, [])

  // Abort in-flight requests on unmount.
  useEffect(
    () => () => {
      diagAbort.current?.abort()
      askAbort.current?.abort()
    },
    [],
  )

  return { diagnosis, reanalyze, reset, qa, askQuestion }
}
