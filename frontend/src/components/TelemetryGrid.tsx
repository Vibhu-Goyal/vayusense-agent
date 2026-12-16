import {
  BatteryCharging,
  CircleCheck,
  OctagonAlert,
  Thermometer,
  TriangleAlert,
  Zap,
  type LucideIcon,
} from 'lucide-react'
import type { ReactNode } from 'react'
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipContentProps,
} from 'recharts'
import type { NameType, ValueType } from 'recharts/types/component/DefaultTooltipContent'
import {
  THRESHOLDS,
  levelAbove,
  levelBelow,
  type HealthStatus,
  type TelemetrySnapshot,
} from '../lib/mockTelemetry'

// Chart tokens (dark surface). One series per plot → single blue; thresholds
// use the reserved status hues and always carry a text label.
const SERIES = '#338ced'
const WARN = '#fbb315'
const CRIT = '#ef4444'
const GRID = '#1f2a36'
const AXIS_TEXT = '#7c8796'

type NumericKey = 'motorTempC' | 'batteryTempC' | 'voltageV' | 'currentA'

interface RefMark {
  y: number
  label: string
  color: string
}

const formatClock = (ts: number) =>
  new Date(ts * 1000).toLocaleTimeString([], {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })

// ---------------------------------------------------------------------------
// Small pieces
// ---------------------------------------------------------------------------

const LEVEL_CHIP: Record<HealthStatus, { icon: LucideIcon; label: string; className: string }> = {
  NORMAL: { icon: CircleCheck, label: 'Nominal', className: 'text-emerald-300 bg-emerald-500/10 ring-emerald-500/40' },
  WARNING: { icon: TriangleAlert, label: 'Warning', className: 'text-amber-300 bg-amber-400/10 ring-amber-400/50' },
  CRITICAL: { icon: OctagonAlert, label: 'Critical', className: 'text-red-300 bg-red-500/15 ring-red-500/60 animate-pulse' },
}

function LevelChip({ level }: { level: HealthStatus }) {
  const { icon: Icon, label, className } = LEVEL_CHIP[level]
  return (
    <span className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest ring-1 ${className}`}>
      <Icon className="size-3" strokeWidth={2.5} />
      {label}
    </span>
  )
}

function Readout({ value, unit, digits = 1 }: { value: number | undefined; unit: string; digits?: number }) {
  return (
    <span className="font-mono tabular-nums text-slate-50">
      <span className="text-3xl font-semibold">{value === undefined ? '--' : value.toFixed(digits)}</span>
      <span className="ml-1 text-sm text-slate-400">{unit}</span>
    </span>
  )
}

function makeTooltip(label: string, unit: string, digits: number) {
  return function ChartTooltip({ active, payload }: TooltipContentProps<ValueType, NameType>) {
    if (!active || !payload?.length) return null
    const p = payload[0]
    const ts = (p.payload as TelemetrySnapshot).timestamp
    return (
      <div className="rounded-md border border-panel-border bg-slate-950/95 px-3 py-2 font-mono text-xs shadow-lg">
        <div className="mb-1 text-slate-500">{formatClock(ts)}</div>
        <div className="flex items-center gap-2 text-slate-200">
          <span className="inline-block h-0.5 w-3 rounded" style={{ background: SERIES }} />
          {label}: <span className="font-semibold text-slate-50">{Number(p.value).toFixed(digits)} {unit}</span>
        </div>
      </div>
    )
  }
}

// ---------------------------------------------------------------------------
// Generic live line plot
// ---------------------------------------------------------------------------

interface LivePlotProps {
  data: TelemetrySnapshot[]
  dataKey: NumericKey
  label: string
  unit: string
  digits?: number
  /** Baseline y-range; widens in `step` increments if data leaves it. */
  domain: [number, number]
  step?: number
  /** Right margin, room for reference-line labels. */
  rightMargin?: number
  refs: RefMark[]
}

function LivePlot({ data, dataKey, label, unit, digits = 1, domain, step = 5, refs, rightMargin = 64 }: LivePlotProps) {
  return (
    <div className="relative min-h-0 flex-1">
      <div className="absolute inset-0">
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={data} margin={{ top: 8, right: rightMargin, bottom: 0, left: -8 }}>
        <CartesianGrid stroke={GRID} strokeDasharray="2 4" vertical={false} />
        <XAxis
          dataKey="timestamp"
          tickFormatter={formatClock}
          tick={{ fill: AXIS_TEXT, fontSize: 10, fontFamily: 'var(--font-mono)' }}
          stroke={GRID}
          tickLine={false}
          minTickGap={40}
        />
        <YAxis
          domain={[
            (dataMin: number) => Math.min(domain[0], Math.floor(dataMin / step) * step),
            (dataMax: number) => Math.max(domain[1], Math.ceil(dataMax / step) * step),
          ]}
          allowDataOverflow
          tick={{ fill: AXIS_TEXT, fontSize: 10, fontFamily: 'var(--font-mono)' }}
          stroke={GRID}
          tickLine={false}
          axisLine={false}
          width={44}
          tickFormatter={(v: number) => `${v}`}
        />
        {refs.map((r) => (
          <ReferenceLine
            key={r.label}
            y={r.y}
            stroke={r.color}
            strokeDasharray="6 4"
            strokeWidth={1.5}
            ifOverflow="extendDomain"
            label={{
              value: r.label,
              position: 'right',
              fill: r.color,
              fontSize: 10,
              fontWeight: 600,
              fontFamily: 'var(--font-mono)',
            }}
          />
        ))}
        <Tooltip
          content={makeTooltip(label, unit, digits)}
          cursor={{ stroke: '#475569', strokeWidth: 1 }}
          isAnimationActive={false}
        />
        <Line
          type="monotone"
          dataKey={dataKey}
          name={label}
          stroke={SERIES}
          strokeWidth={2}
          dot={false}
          activeDot={{ r: 4, fill: SERIES, stroke: '#0b0f14', strokeWidth: 2 }}
          isAnimationActive={false}
        />
      </LineChart>
    </ResponsiveContainer>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Card shell
// ---------------------------------------------------------------------------

function Card({
  className = '',
  title,
  icon: Icon,
  level,
  readout,
  children,
}: {
  className?: string
  title: string
  icon: LucideIcon
  level: HealthStatus
  readout: ReactNode
  children: ReactNode
}) {
  const border =
    level === 'CRITICAL' ? 'border-red-500/60' : level === 'WARNING' ? 'border-amber-400/50' : 'border-panel-border'
  return (
    <section className={`flex min-h-0 flex-col rounded-xl border bg-panel p-3 transition-colors ${border} ${className}`}>
      <div className="mb-2 flex items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.18em] text-slate-400">
            <Icon className="size-4 text-sky-400" />
            {title}
          </h2>
          <div className="mt-1">{readout}</div>
        </div>
        <LevelChip level={level} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </section>
  )
}

// ---------------------------------------------------------------------------
// Grid
// ---------------------------------------------------------------------------

export function TelemetryGrid({ history }: { history: TelemetrySnapshot[] }) {
  const latest = history.at(-1)
  const T = THRESHOLDS

  return (
    <div className="grid min-h-0 flex-1 grid-cols-2 grid-rows-2 gap-3">
      <Card
        title="Motor Temperature"
        icon={Thermometer}
        level={levelAbove(latest?.motorTempC, T.motorTempC)}
        readout={<Readout value={latest?.motorTempC} unit="°C" />}
      >
        <LivePlot
          data={history}
          dataKey="motorTempC"
          label="Motor temp"
          unit="°C"
          domain={[40, 95]}
          refs={[
            { y: T.motorTempC.warning, label: `WARN ${T.motorTempC.warning}°`, color: WARN },
            { y: T.motorTempC.critical, label: `CRIT ${T.motorTempC.critical}°`, color: CRIT },
          ]}
        />
      </Card>

      <Card
        title="Battery Temperature"
        icon={BatteryCharging}
        level={levelAbove(latest?.batteryTempC, T.batteryTempC)}
        readout={<Readout value={latest?.batteryTempC} unit="°C" />}
      >
        <LivePlot
          data={history}
          dataKey="batteryTempC"
          label="Battery temp"
          unit="°C"
          domain={[30, 62]}
          refs={[
            { y: T.batteryTempC.warning, label: `WARN ${T.batteryTempC.warning}°`, color: WARN },
            { y: T.batteryTempC.critical, label: `CRIT ${T.batteryTempC.critical}°`, color: CRIT },
          ]}
        />
      </Card>

      {/* Voltage and current have different units → two plots side by side
          on the same time window rather than a dual-y-axis chart. */}
      <Card
        className="col-span-2"
        title="Pack Voltage & Current Draw"
        icon={Zap}
        level={levelBelow(latest?.voltageV, T.voltageV)}
        readout={
          <div className="flex items-baseline gap-5">
            <Readout value={latest?.voltageV} unit="V" digits={2} />
            <Readout value={latest?.currentA} unit="A" />
          </div>
        }
      >
        <div className="grid min-h-0 flex-1 grid-cols-2 gap-4">
          <div className="flex min-h-0 flex-col">
            <div className="text-[10px] font-semibold uppercase tracking-widest text-slate-500">Voltage (V)</div>
            <LivePlot
              data={history}
              dataKey="voltageV"
              label="Voltage"
              unit="V"
              digits={2}
              domain={[19, 26]}
              step={1}
              rightMargin={80}
              refs={[
                { y: T.voltageV.warning, label: `WARN ${T.voltageV.warning}V`, color: WARN },
                { y: T.voltageV.critical, label: `CRIT ${T.voltageV.critical}V`, color: CRIT },
              ]}
            />
          </div>
          <div className="flex min-h-0 flex-col">
            <div className="text-[10px] font-semibold uppercase tracking-widest text-slate-500">Current (A)</div>
            <LivePlot data={history} dataKey="currentA" label="Current" unit="A" domain={[0, 30]} refs={[]} />
          </div>
        </div>
      </Card>
    </div>
  )
}
