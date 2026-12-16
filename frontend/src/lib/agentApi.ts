/**
 * Claude agent API client: POST /api/diagnose and POST /api/ask.
 *
 * If VITE_API_URL is unset or the backend is unreachable, falls back to the
 * fault-aware mock agent in ./mockAgent so the demo flow always works.
 */
import { API_URL } from './config'
import { mockAsk, mockDiagnose } from './mockAgent'
import type { HealthStatus, TelemetrySnapshot } from './mockTelemetry'

// ---------------------------------------------------------------------------
// Contract types — AgentDiagnosis mirrors CLAUDE.md §2
// ---------------------------------------------------------------------------

export type TicketPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'

export interface MaintenanceTicket {
  ticketId: string
  component: string
  priority: TicketPriority
  checklist: string[]
}

export interface AgentDiagnosis {
  severity: HealthStatus
  headline: string
  plainEnglishExplanation: string
  /** Null when nothing is trending toward failure (e.g. a NORMAL re-analysis). */
  estimatedMinutesToFailure: number | null
  recommendedAction: string
  toolsInvoked: string[]
  /** May be absent when no maintenance action is required. */
  ticket?: MaintenanceTicket | null
}

export type DiagnoseRequest = TelemetrySnapshot & { recentHistory: TelemetrySnapshot[] }

// OperatorQuestion / OperatorAnswer mirror CLAUDE.md §3 (POST /api/ask)
export interface OperatorQuestion {
  question: string
  latestTelemetry: TelemetrySnapshot
}

export interface OperatorAnswer {
  answer: string
  safeToContinue: boolean
}

/** UI-only badge derived from OperatorAnswer.safeToContinue. */
export type AnswerVerdict = 'GO' | 'NO_GO'

export const answerVerdict = (a: OperatorAnswer): AnswerVerdict => (a.safeToContinue ? 'GO' : 'NO_GO')

export type AgentSource = 'CLAUDE' | 'OFFLINE'

export interface AgentResult<T> {
  data: T
  source: AgentSource
  /** Set when a backend was configured but the call failed. */
  error?: string
}

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

async function postJson<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return (await res.json()) as T
}

async function withFallback<T>(
  path: string,
  body: unknown,
  fallback: () => Promise<T>,
  signal?: AbortSignal,
): Promise<AgentResult<T>> {
  if (!API_URL) return { data: await fallback(), source: 'OFFLINE' }
  try {
    return { data: await postJson<T>(path, body, signal), source: 'CLAUDE' }
  } catch (err) {
    if (signal?.aborted) throw err
    return {
      data: await fallback(),
      source: 'OFFLINE',
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

export function diagnose(req: DiagnoseRequest, signal?: AbortSignal) {
  return withFallback<AgentDiagnosis>('/api/diagnose', req, () => mockDiagnose(req, signal), signal)
}

export function ask(req: OperatorQuestion, signal?: AbortSignal) {
  return withFallback<OperatorAnswer>('/api/ask', req, () => mockAsk(req, signal), signal)
}
