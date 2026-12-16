import {
  BrainCircuit,
  CircleCheck,
  ClipboardList,
  LoaderCircle,
  OctagonAlert,
  RefreshCw,
  Send,
  ShieldCheck,
  Timer,
  TriangleAlert,
  Wrench,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import type { DiagnosisState, QaExchange } from '../hooks/useAgent'
import {
  answerVerdict,
  type AgentSource,
  type AnswerVerdict,
  type MaintenanceTicket,
  type TicketPriority,
} from '../lib/agentApi'
import type { HealthStatus } from '../lib/mockTelemetry'

interface AgentPanelProps {
  diagnosis: DiagnosisState
  onReanalyze: () => void
  qa: QaExchange | null
  onAsk: (question: string) => void
  /** Telemetry has arrived (agent calls need a snapshot). */
  ready: boolean
  /** Live overall status, used to word the standby card. */
  status: HealthStatus
}

const PRESET_QUESTIONS = ['Can we finish 3 mins of survey?', 'Safe to return-to-home?']

// ---------------------------------------------------------------------------
// Badges
// ---------------------------------------------------------------------------

const SEVERITY: Record<HealthStatus, { icon: LucideIcon; className: string }> = {
  NORMAL: { icon: CircleCheck, className: 'bg-emerald-500/15 text-emerald-300 ring-emerald-400/50' },
  WARNING: { icon: TriangleAlert, className: 'bg-amber-400/15 text-amber-300 ring-amber-400/60' },
  CRITICAL: { icon: OctagonAlert, className: 'bg-red-500/20 text-red-300 ring-red-500/70' },
}

function SeverityBadge({ severity }: { severity: HealthStatus }) {
  const { icon: Icon, className } = SEVERITY[severity]
  return (
    <span className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono text-[11px] font-bold tracking-widest ring-1 ${className}`}>
      <Icon className="size-3.5" strokeWidth={2.5} />
      {severity}
    </span>
  )
}

const PRIORITY: Record<TicketPriority, string> = {
  LOW: 'bg-slate-500/15 text-slate-300 ring-slate-500/40',
  MEDIUM: 'bg-sky-500/15 text-sky-300 ring-sky-500/40',
  HIGH: 'bg-amber-400/15 text-amber-300 ring-amber-400/50',
  CRITICAL: 'bg-red-500/20 text-red-300 ring-red-500/60',
}

const VERDICT: Record<AnswerVerdict, { label: string; icon: LucideIcon; className: string }> = {
  GO: { label: 'GO', icon: CircleCheck, className: 'bg-emerald-500/15 text-emerald-300 ring-emerald-400/50' },
  NO_GO: { label: 'NO-GO', icon: OctagonAlert, className: 'bg-red-500/20 text-red-300 ring-red-500/70' },
}

function SourceTag({ source, error }: { source: AgentSource | null; error?: string | null }) {
  if (!source) return null
  const live = source === 'CLAUDE'
  return (
    <span
      title={error ? `Backend unreachable (${error}) — showing offline agent` : undefined}
      className={`rounded px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider ring-1 ${
        live ? 'text-emerald-300 ring-emerald-500/40' : 'text-slate-400 ring-slate-600'
      }`}
    >
      {live ? 'Claude · live' : error ? 'Offline (API down)' : 'Offline agent'}
    </span>
  )
}

// ---------------------------------------------------------------------------
// Countdown
// ---------------------------------------------------------------------------

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [active])
  return now
}

function CountdownPill({
  minutes,
  receivedAt,
  severity,
}: {
  minutes: number | null
  receivedAt: number | null
  severity: HealthStatus
}) {
  const active = minutes !== null && receivedAt !== null
  const now = useNow(active)

  if (!active) {
    return (
      <div className="flex items-center gap-2 rounded-lg bg-emerald-500/10 px-3 py-2 ring-1 ring-emerald-500/30">
        <ShieldCheck className="size-5 text-emerald-300" />
        <span className="font-mono text-sm font-semibold text-emerald-200">No failure trend detected</span>
      </div>
    )
  }

  const remainingS = Math.max(0, Math.round(minutes * 60 - (now - receivedAt) / 1000))
  const mm = String(Math.floor(remainingS / 60)).padStart(2, '0')
  const ss = String(remainingS % 60).padStart(2, '0')
  const tone =
    severity === 'CRITICAL'
      ? 'bg-red-500/15 ring-red-500/60 text-red-200'
      : 'bg-amber-400/10 ring-amber-400/50 text-amber-200'

  return (
    <div className={`flex items-center justify-between gap-3 rounded-lg px-3 py-2 ring-1 ${tone} ${remainingS === 0 ? 'animate-pulse' : ''}`}>
      <div className="flex items-center gap-2">
        <Timer className="size-5" />
        <div className="leading-tight">
          <div className="text-[10px] font-semibold uppercase tracking-widest opacity-80">Est. time to failure</div>
          <div className="font-mono text-[11px] opacity-70">{minutes} min at diagnosis</div>
        </div>
      </div>
      <div className="font-mono text-3xl font-bold tabular-nums">
        {remainingS === 0 ? 'NOW' : `T-${mm}:${ss}`}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Ticket
// ---------------------------------------------------------------------------

function TicketCard({ ticket }: { ticket: MaintenanceTicket }) {
  // Keyed by ticketId at the call site, so checks reset for each new ticket.
  const [checked, setChecked] = useState<boolean[]>(() => ticket.checklist.map(() => false))
  const done = checked.filter(Boolean).length

  return (
    <div className="rounded-lg border border-panel-border bg-slate-950/50 px-3 py-2">
      <div className="mb-1 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ClipboardList className="size-4 text-sky-400" />
          <span className="font-mono text-sm font-semibold text-slate-100">{ticket.ticketId}</span>
          <span className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold tracking-widest ring-1 ${PRIORITY[ticket.priority]}`}>
            {ticket.priority}
          </span>
        </div>
        <span className="font-mono text-[11px] text-slate-500">
          {done}/{ticket.checklist.length} done
        </span>
      </div>
      <div className="mb-1 text-xs text-slate-400">{ticket.component}</div>
      <ul className="space-y-0.5">
        {ticket.checklist.map((item, i) => (
          <li key={item}>
            <label className="flex cursor-pointer items-start gap-2 rounded px-1 py-0.5 text-[13px] leading-snug hover:bg-slate-800/50">
              <input
                type="checkbox"
                checked={checked[i] ?? false}
                onChange={() => setChecked((c) => c.map((v, j) => (j === i ? !v : v)))}
                className="mt-0.5 size-3.5 shrink-0 cursor-pointer accent-emerald-500"
              />
              <span className={checked[i] ? 'text-slate-500 line-through' : 'text-slate-200'}>{item}</span>
            </label>
          </li>
        ))}
      </ul>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

export function AgentPanel({ diagnosis, onReanalyze, qa, onAsk, ready, status }: AgentPanelProps) {
  const [draft, setDraft] = useState('')
  const d = diagnosis.data

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!draft.trim()) return
    onAsk(draft)
    setDraft('')
  }

  return (
    <aside className="flex min-h-0 flex-1 flex-col rounded-xl border border-panel-border bg-panel">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-panel-border px-4 py-2.5">
        <div className="flex items-center gap-2">
          <BrainCircuit className="size-5 text-sky-400" />
          <h2 className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-300">VayuSense Agent</h2>
          <SourceTag source={diagnosis.source} error={diagnosis.error} />
        </div>
        <button
          type="button"
          onClick={onReanalyze}
          disabled={!ready || diagnosis.loading}
          className="flex cursor-pointer items-center gap-1.5 rounded-md border border-panel-border bg-slate-900/60 px-2.5 py-1.5 text-xs font-semibold text-slate-300 transition-colors hover:border-sky-500/60 hover:text-sky-200 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-sky-400"
        >
          <RefreshCw className={`size-3.5 ${diagnosis.loading ? 'animate-spin' : ''}`} />
          Re-analyze
        </button>
      </div>

      {/* Diagnosis body */}
      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-4 py-3">
        {diagnosis.loading && (
          <div role="status" className="flex items-center gap-3 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-2.5">
            <LoaderCircle className="size-5 shrink-0 animate-spin text-sky-300" />
            <div className="leading-tight">
              <div className="text-sm font-medium text-sky-100">
                Claude Agent querying component specs &amp; calculating failure margin...
              </div>
              {diagnosis.pendingTrigger && (
                <div className="mt-0.5 font-mono text-[11px] text-sky-300/70">Trigger: {diagnosis.pendingTrigger}</div>
              )}
            </div>
          </div>
        )}

        {!d && !diagnosis.loading && <StandbyCard status={status} />}

        {d && (
          <div className={`space-y-2.5 transition-opacity ${diagnosis.loading ? 'opacity-40' : ''}`}>
            <div className="flex items-center justify-between gap-2">
              <SeverityBadge severity={d.severity} />
              <span className="font-mono text-[11px] text-slate-500">
                {diagnosis.trigger}
                {diagnosis.receivedAt &&
                  ` · ${new Date(diagnosis.receivedAt).toLocaleTimeString([], { hour12: false })}`}
              </span>
            </div>

            <h3 className="text-base font-semibold leading-snug text-slate-50">{d.headline}</h3>

            <CountdownPill
              key={diagnosis.receivedAt}
              minutes={d.estimatedMinutesToFailure}
              receivedAt={diagnosis.receivedAt}
              severity={d.severity}
            />

            <p className="text-[13px] leading-snug text-slate-300">{d.plainEnglishExplanation}</p>

            <div
              className={`rounded-r-md border-l-4 bg-slate-950/50 px-3 py-2 ${
                d.severity === 'CRITICAL' ? 'border-red-500' : d.severity === 'WARNING' ? 'border-amber-400' : 'border-emerald-500'
              }`}
            >
              <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-widest text-slate-500">
                Recommended action
              </div>
              <div className="text-[13px] font-medium leading-snug text-slate-100">{d.recommendedAction}</div>
            </div>

            {d.toolsInvoked.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-widest text-slate-500">Tools</span>
                {d.toolsInvoked.map((tool) => (
                  <span
                    key={tool}
                    className="inline-flex items-center gap-1 rounded-full bg-violet-500/10 px-2 py-0.5 font-mono text-[11px] text-violet-200 ring-1 ring-violet-400/40"
                  >
                    <Wrench className="size-3" />
                    {tool}
                  </span>
                ))}
              </div>
            )}

            {d.ticket && <TicketCard key={d.ticket.ticketId} ticket={d.ticket} />}
          </div>
        )}
      </div>

      {/* Co-pilot Q&A */}
      <div className="space-y-2 border-t border-panel-border px-4 py-2.5">
        {qa && (
          <div className="rounded-lg bg-slate-950/60 px-2.5 py-2 text-[13px]">
            <div className="mb-1 text-slate-400">
              <span className="font-semibold text-slate-300">You:</span> {qa.question}
            </div>
            {qa.loading ? (
              <div className="flex items-center gap-2 text-sky-300">
                <LoaderCircle className="size-4 animate-spin" /> Checking flight margin...
              </div>
            ) : (
              qa.answer && (
                <div className="flex items-start gap-2">
                  <VerdictPill verdict={answerVerdict(qa.answer)} />
                  <p className="leading-snug text-slate-100">{qa.answer.answer}</p>
                </div>
              )
            )}
          </div>
        )}

        <div className="flex flex-wrap gap-1.5">
          {PRESET_QUESTIONS.map((q) => (
            <button
              key={q}
              type="button"
              disabled={!ready || qa?.loading}
              onClick={() => onAsk(q)}
              className="cursor-pointer rounded-full border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-xs text-sky-200 transition-colors hover:bg-sky-500/20 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-sky-400"
            >
              {q}
            </button>
          ))}
        </div>

        <form onSubmit={submit} className="flex gap-2">
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Ask VayuSense about flight margin..."
            aria-label="Ask VayuSense"
            className="min-w-0 flex-1 rounded-md border border-panel-border bg-slate-950/70 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-500/60 focus:outline-none"
          />
          <button
            type="submit"
            disabled={!ready || !draft.trim() || qa?.loading}
            aria-label="Send question"
            className="grid cursor-pointer place-items-center rounded-md bg-sky-500 px-3 text-slate-950 transition-colors hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Send className="size-4" />
          </button>
        </form>
      </div>
    </aside>
  )
}

function VerdictPill({ verdict }: { verdict: AnswerVerdict }) {
  const { label, icon: Icon, className } = VERDICT[verdict]
  return (
    <span className={`mt-0.5 inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold tracking-widest ring-1 ${className}`}>
      <Icon className="size-3" strokeWidth={2.5} />
      {label}
    </span>
  )
}

function StandbyCard({ status }: { status: HealthStatus }) {
  // After "Normal Flight" the fault is gone but readings take a few seconds to
  // cool back under threshold — don't claim "nominal" until they have.
  const settling = status !== 'NORMAL'
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
      <div
        className={`grid size-14 place-items-center rounded-full ring-1 ${
          settling ? 'bg-amber-400/10 ring-amber-400/40' : 'bg-emerald-500/10 ring-emerald-500/40'
        }`}
      >
        {settling ? (
          <LoaderCircle className="size-7 animate-spin text-amber-300" />
        ) : (
          <ShieldCheck className="size-7 text-emerald-300" />
        )}
      </div>
      <div>
        <div className={`text-base font-semibold ${settling ? 'text-amber-100' : 'text-emerald-100'}`}>
          {settling ? 'Returning to Normal' : 'All Systems Nominal'}
        </div>
        <div className="mt-0.5 flex items-center justify-center gap-1.5 font-mono text-[11px] uppercase tracking-widest text-slate-400">
          <span className="relative flex size-2">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" />
            <span className="relative inline-flex size-2 rounded-full bg-emerald-400" />
          </span>
          Monitoring Live Telemetry
        </div>
      </div>
      <p className="max-w-xs text-xs leading-snug text-slate-500">
        {settling
          ? `Fault cleared — readings are still ${status} while components cool. The panel stays in standby; press Re-analyze for a fresh assessment.`
          : 'Diagnosis runs automatically if status escalates to WARNING or CRITICAL. Press Re-analyze any time for an on-demand health check.'}
      </p>
    </div>
  )
}
