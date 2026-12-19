/**
 * Pure construction and parsing for the decision-model call — the one-shot LLM
 * call that answers a single bounded decision question so a Team Member (or the
 * manager) can pick a route and keep moving instead of blocking the main
 * session thread. The same propose-only shape as the Thread digest and Prompt
 * curation: nothing here touches the ledger, the answer never becomes a Team
 * fact, and the only durable action a caller can take from it is a normal write
 * it sends through the existing tool path.
 *
 * Inputs are injectable by design: the question, its candidate options, and any
 * context are embedded verbatim but bounded, so a long brief cannot grow the
 * call without bound and the tolerant reply parsing stays testable without a
 * live provider. The call is assembly-free by construction: the seam receives
 * only the decision system instruction and the bounded brief — never tools,
 * skills, MCP, memory or any Member's identity.
 * @module @grantyuan/dsh-crew/decision-model
 */
import type { RequestMessage } from '@deepseek-ai/dsh-llm'

/** Wall-clock bound of one decision call; a decision must return fast. */
export const DECISION_TIMEOUT_MS = 30_000

/** Output budget of the decision call; choice + rationale + confidence is small. */
export const DECISION_MAX_TOKENS = 512

/** Cap on the question text the caller supplies. */
export const DECISION_QUESTION_CAP = 1000

/** Cap on the caller-supplied context block. */
export const DECISION_CONTEXT_CAP = 2000

/** At most this many Decision-model configurations one deployment may keep. */
export const DECISION_PROFILE_MAX = 20
/** Character bound of one Decision-model configuration name (after trim). */
export const DECISION_PROFILE_NAME_MAX = 64
/** At most this many ordered routes one Decision-model configuration may carry: the primary plus four failover candidates. */
export const DECISION_PROFILE_MODEL_MAX = 5

/** Caps the reply parser enforces on each answer field. */
export const DECISION_OPTION_LIMIT = 8
export const DECISION_OPTION_CAP = 300
export const DECISION_CHOICE_CAP = 300
export const DECISION_RATIONALE_CAP = 400

/** Stable first line of the system instruction, exported for tests. */
export const DECISION_SYSTEM_PREFIX = 'You answer one decision question for an AI team member so it can proceed without blocking the main session.'

/** Everything one decision call sees. */
export interface DecisionInput {
  /** The single question to answer, phrased as a person asking. */
  readonly question: string
  /** Concrete candidate answers; when present the choice must be one of them. */
  readonly options?: readonly string[]
  /** Optional bounded context the caller wants the decision to consider. */
  readonly context?: string
}

/** The parsed decision; `choice` is the one required field. */
export interface DecisionProposal {
  /** The chosen answer — verbatim one of `options` when options were given. */
  readonly choice: string
  /** One or two sentences of why, omitted when the model gave none. */
  readonly rationale?: string
  /** 0..1 confidence, omitted when the model gave none or an unusable one. */
  readonly confidence?: number
}

function cap(text: string, cap_: number): string {
  return text.length <= cap_ ? text : `${text.slice(0, cap_)}…`
}

/**
 * Build the one-shot call: one system line plus one user turn carrying the
 * bounded brief. The JSON shape is spelled out because the reply is parsed
 * defensively, and the model is told to answer in the language of the question —
 * a Chinese question gets a Chinese rationale.
 */
export function buildDecideMessages(input: DecisionInput): { readonly system: string; readonly messages: readonly RequestMessage[] } {
  const system = [
    `${DECISION_SYSTEM_PREFIX} Write the rationale in the same language the question is written in.`,
    'Answer with EXACTLY one JSON object and nothing else — no prose, no code fences.',
    'Shape: {"choice": string, "rationale": string, "confidence": number}.',
    '- choice: when options are listed, it MUST be exactly one of them, copied verbatim;',
    '  otherwise it is one short, concrete answer that lets the caller proceed.',
    '- rationale: one or two plain sentences explaining the choice; never expose internal',
    '  identifiers, refs, raw handles, tool or protocol names — say what something means.',
    '- confidence: a number from 0 to 1 for how sure you are; omit it if unsure.',
    '  Omit rationale or confidence rather than inventing them; choice is never empty.',
  ].join('\n')
  const lines: string[] = ['[Decision question]']
  lines.push(cap(input.question.trim(), DECISION_QUESTION_CAP))
  const options = (input.options ?? []).filter(option => option.trim() !== '').slice(0, DECISION_OPTION_LIMIT)
  if (options.length > 0) {
    lines.push('', '[Options — choose exactly one]')
    options.forEach((option, index) => lines.push(`${index + 1}. ${cap(option.trim(), DECISION_OPTION_CAP)}`))
  }
  if (input.context !== undefined && input.context.trim() !== '') {
    lines.push('', '[Context]', cap(input.context.trim(), DECISION_CONTEXT_CAP))
  }
  return { system, messages: [{ role: 'user', content: [{ type: 'text', text: lines.join('\n') }] }] }
}

/** Strip one optional Markdown code fence around a JSON payload. */
function unfence(text: string): string {
  const fenced = /^s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/.exec(text)
  return fenced?.[1] ?? text
}

/**
 * Parse the model reply defensively: tolerate fences, extract the first JSON
 * object, type-guard every field, and drop anything out of contract — a
 * wrong-typed or over-cap field is trimmed or ignored rather than fatal. Only a
 * missing `choice` fails loudly: without it the caller has nothing to act on.
 */
export function parseDecideProposal(text: string): DecisionProposal {
  const unfenced = unfence(text)
  const start = unfenced.indexOf('{')
  const end = unfenced.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('decision reply contains no JSON object')
  let parsed: unknown
  try {
    parsed = JSON.parse(unfenced.slice(start, end + 1))
  } catch {
    throw new Error('decision reply is not valid JSON')
  }
  if (parsed === null || typeof parsed !== 'object') throw new Error('decision reply is not a JSON object')
  const record = parsed as Record<string, unknown>
  const choiceRaw = record.choice
  if (typeof choiceRaw !== 'string' || choiceRaw.trim() === '') throw new Error('decision reply has no choice')
  const choice = cap(choiceRaw.trim(), DECISION_CHOICE_CAP)
  const rationaleRaw = record.rationale
  const rationale = typeof rationaleRaw === 'string' && rationaleRaw.trim() !== ''
    ? cap(rationaleRaw.trim(), DECISION_RATIONALE_CAP)
    : undefined
  const confidenceRaw = record.confidence
  const confidence = typeof confidenceRaw === 'number' && Number.isFinite(confidenceRaw)
    ? Math.round(Math.max(0, Math.min(1, confidenceRaw)) * 100) / 100
    : undefined
  return Object.freeze({
    choice,
    ...(rationale === undefined ? {} : { rationale }),
    ...(confidence === undefined ? {} : { confidence }),
  })
}
