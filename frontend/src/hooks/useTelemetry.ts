import { useCallback, useEffect, useRef, useState } from 'react'
import {
  fetchTick,
  type FaultMode,
  type TelemetrySnapshot,
  type TelemetrySource,
} from '../lib/mockTelemetry'

export const HISTORY_LENGTH = 30
export const TICK_MS = 1000

export interface TelemetryState {
  history: TelemetrySnapshot[]
  latest: TelemetrySnapshot | null
  faultMode: FaultMode
  setFaultMode: (mode: FaultMode) => void
  source: TelemetrySource
  linkError: string | null
}

/**
 * Polls telemetry once per second and keeps a rolling window of the last
 * HISTORY_LENGTH snapshots. `step` sent to the API counts ticks since the
 * current fault mode was selected, so fault physics ramp from injection time.
 */
export function useTelemetry(): TelemetryState {
  const [history, setHistory] = useState<TelemetrySnapshot[]>([])
  const [faultMode, setFaultModeState] = useState<FaultMode>('NORMAL')
  const [source, setSource] = useState<TelemetrySource>('SIM')
  const [linkError, setLinkError] = useState<string | null>(null)

  const faultModeRef = useRef<FaultMode>('NORMAL')
  const stepRef = useRef(0)
  const inFlight = useRef(false)

  const setFaultMode = useCallback((mode: FaultMode) => {
    if (mode === faultModeRef.current) return
    faultModeRef.current = mode
    stepRef.current = 0
    setFaultModeState(mode)
  }, [])

  useEffect(() => {
    const controller = new AbortController()

    const tick = async () => {
      if (inFlight.current) return // don't stack requests on a slow backend
      inFlight.current = true
      try {
        const result = await fetchTick(
          { faultMode: faultModeRef.current, step: stepRef.current },
          controller.signal,
        )
        stepRef.current += 1
        setSource(result.source)
        setLinkError(result.error ?? null)
        setHistory((prev) => [...prev, result.snapshot].slice(-HISTORY_LENGTH))
      } catch {
        // aborted on unmount — ignore
      } finally {
        inFlight.current = false
      }
    }

    void tick()
    const id = window.setInterval(tick, TICK_MS)
    return () => {
      window.clearInterval(id)
      controller.abort()
      inFlight.current = false
    }
  }, [])

  return {
    history,
    latest: history.at(-1) ?? null,
    faultMode,
    setFaultMode,
    source,
    linkError,
  }
}
