import {
  BatteryWarning,
  CircleCheck,
  Cog,
  Drone,
  OctagonAlert,
  Plane,
  Satellite,
  TriangleAlert,
  Wind,
  type LucideIcon,
} from 'lucide-react'
import type {
  FaultMode,
  HealthStatus,
  TelemetrySnapshot,
  TelemetrySource,
} from '../lib/mockTelemetry'

interface StatusBannerProps {
  latest: TelemetrySnapshot | null
  faultMode: FaultMode
  onFaultModeChange: (mode: FaultMode) => void
  source: TelemetrySource
  linkError: string | null
}

const STATUS_STYLES: Record<HealthStatus, { label: string; icon: LucideIcon; className: string }> = {
  NORMAL: {
    label: 'NORMAL',
    icon: CircleCheck,
    className: 'bg-emerald-500/15 text-emerald-300 ring-emerald-400/60',
  },
  WARNING: {
    label: 'WARNING',
    icon: TriangleAlert,
    className: 'bg-amber-400/15 text-amber-300 ring-amber-400/70 animate-pulse',
  },
  CRITICAL: {
    label: 'CRITICAL',
    icon: OctagonAlert,
    className:
      'bg-red-500/20 text-red-300 ring-red-500/80 animate-pulse shadow-[0_0_24px_rgba(239,68,68,0.45)]',
  },
}

const FAULT_BUTTONS: {
  mode: FaultMode
  label: string
  icon: LucideIcon
  active: string
}[] = [
  {
    mode: 'NORMAL',
    label: 'Normal Flight',
    icon: Plane,
    active: 'border-emerald-400/70 bg-emerald-500/15 text-emerald-200',
  },
  {
    mode: 'MOTOR_BEARING_DRAG',
    label: 'Inject Motor Bearing Fault',
    icon: Cog,
    active: 'border-amber-400/70 bg-amber-400/15 text-amber-200',
  },
  {
    mode: 'BATTERY_THERMAL_SAG',
    label: 'Inject Battery Thermal Sag',
    icon: BatteryWarning,
    active: 'border-red-400/70 bg-red-500/15 text-red-200',
  },
]

const formatPhase = (phase: string) => phase.replaceAll('_', ' ')

export function StatusBanner({
  latest,
  faultMode,
  onFaultModeChange,
  source,
  linkError,
}: StatusBannerProps) {
  const status = latest?.status ?? 'NORMAL'
  const s = STATUS_STYLES[status]
  const StatusIcon = s.icon

  return (
    <header className="flex items-center gap-4 whitespace-nowrap border-b border-panel-border bg-panel/80 px-5 py-3 backdrop-blur">
      {/* Logo */}
      <div className="flex items-center gap-3">
        <div className="grid size-10 place-items-center rounded-lg bg-gradient-to-br from-sky-500 to-cyan-400 shadow-[0_0_18px_rgba(56,189,248,0.35)]">
          <Wind className="size-6 text-slate-950" strokeWidth={2.5} />
        </div>
        <div className="leading-tight">
          <div className="text-lg font-semibold tracking-[0.2em] text-slate-50">VAYUSENSE</div>
          <div className="text-[10px] font-medium uppercase tracking-[0.25em] text-slate-500">
            Predictive Maintenance
          </div>
        </div>
      </div>

      <div className="h-10 w-px bg-panel-border" />

      {/* Active drone */}
      <div className="flex items-center gap-3">
        <Drone className="size-5 text-sky-400" />
        <div className="leading-tight">
          <div className="font-mono text-sm font-semibold text-slate-100">
            VS-QUAD-04 <span className="text-slate-500">|</span> Roof Inspection
          </div>
          <div className="font-mono text-[11px] uppercase tracking-wider text-slate-500">
            Phase: <span className="text-slate-300">{latest ? formatPhase(latest.flightPhase) : '—'}</span>
          </div>
        </div>
      </div>

      {/* Status badge */}
      <div
        role="status"
        aria-live="polite"
        className={`flex items-center gap-2 rounded-md px-4 py-2 font-mono text-sm font-bold tracking-[0.2em] ring-2 ${s.className}`}
      >
        <StatusIcon className="size-5" strokeWidth={2.5} />
        {s.label}
      </div>

      {/* Link indicator */}
      <div
        className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-wider text-slate-500"
        title={linkError ? `API unreachable (${linkError}) — using onboard simulator` : undefined}
      >
        <Satellite className={`size-4 ${source === 'API' ? 'text-emerald-400' : 'text-sky-400'}`} />
        {source === 'API' ? 'Live Link' : linkError ? 'Sim (API down)' : 'Simulator'}
      </div>

      {/* Fault injection */}
      <nav className="ml-auto flex items-center gap-2" aria-label="Fault injection">
        {FAULT_BUTTONS.map(({ mode, label, icon: Icon, active }) => {
          const isActive = faultMode === mode
          return (
            <button
              key={mode}
              type="button"
              aria-pressed={isActive}
              onClick={() => onFaultModeChange(mode)}
              className={`flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-2 text-[13px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400 ${
                isActive
                  ? active
                  : 'border-panel-border bg-slate-900/60 text-slate-400 hover:border-slate-500 hover:text-slate-200'
              }`}
            >
              <Icon className="size-4" />
              {label}
            </button>
          )
        })}
      </nav>
    </header>
  )
}
