import { useCallback } from 'react'
import { AgentPanel } from './components/AgentPanel'
import { StatusBanner } from './components/StatusBanner'
import { TelemetryGrid } from './components/TelemetryGrid'
import { useAgent } from './hooks/useAgent'
import { HISTORY_LENGTH, TICK_MS, useTelemetry } from './hooks/useTelemetry'

function App() {
  const { history, latest, faultMode, setFaultMode, source, linkError } = useTelemetry()
  const { diagnosis, reanalyze, reset, qa, askQuestion } = useAgent(latest, history)

  // "Normal Flight" always returns the agent panel to standby — even if the
  // mode was already NORMAL (e.g. to dismiss a manual health check).
  const handleFaultModeChange = useCallback<typeof setFaultMode>(
    (mode) => {
      setFaultMode(mode)
      if (mode === 'NORMAL') reset()
    },
    [setFaultMode, reset],
  )

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-surface text-slate-200">
      <StatusBanner
        latest={latest}
        faultMode={faultMode}
        onFaultModeChange={handleFaultModeChange}
        source={source}
        linkError={linkError}
      />
      <main className="flex min-h-0 flex-1 gap-3 p-3">
        {/* Left: live telemetry (~62%) */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
          <div className="flex items-center justify-between font-mono text-[11px] uppercase tracking-widest text-slate-500">
            <span>Live Telemetry · last {HISTORY_LENGTH} samples @ {TICK_MS / 1000}s</span>
            <span>
              {latest?.activeFault ? (
                <>Active fault: <span className="text-amber-300">{latest.activeFault.replaceAll('_', ' ')}</span></>
              ) : (
                'No active fault'
              )}
            </span>
          </div>
          <TelemetryGrid history={history} />
        </div>

        {/* Right: Claude agent (~38%) */}
        <div className="flex min-h-0 w-[38%] shrink-0 flex-col">
          <AgentPanel
            diagnosis={diagnosis}
            onReanalyze={reanalyze}
            qa={qa}
            onAsk={askQuestion}
            ready={latest !== null}
            status={latest?.status ?? 'NORMAL'}
          />
        </div>
      </main>
    </div>
  )
}

export default App
