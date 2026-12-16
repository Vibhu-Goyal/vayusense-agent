import { StatusBanner } from './components/StatusBanner'
import { TelemetryGrid } from './components/TelemetryGrid'
import { HISTORY_LENGTH, TICK_MS, useTelemetry } from './hooks/useTelemetry'

function App() {
  const { history, latest, faultMode, setFaultMode, source, linkError } = useTelemetry()

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-surface text-slate-200">
      <StatusBanner
        latest={latest}
        faultMode={faultMode}
        onFaultModeChange={setFaultMode}
        source={source}
        linkError={linkError}
      />
      <main className="flex min-h-0 flex-1 flex-col gap-3 p-4">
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
      </main>
    </div>
  )
}

export default App
