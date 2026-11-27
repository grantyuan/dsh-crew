import { z } from 'zod'
import type { AgentTeamTopicCursor, AgentTeamTopicName } from './types.ts'

export const AGENT_TEAM_TOPIC_NAME_MAX = 128
export const AGENT_TEAM_TOPIC_DESCRIPTION_MAX_BYTES = 512
export const AGENT_TEAM_TOPIC_BODY_MAX_BYTES = 8192
export const AGENT_TEAM_TOPIC_PAGE_MAX = 100

export const agentTeamTopicNameSchema = z.string()
  .min(1, 'Topic name must not be empty')
  .max(AGENT_TEAM_TOPIC_NAME_MAX, `Topic name must be at most ${AGENT_TEAM_TOPIC_NAME_MAX} characters`)
  .regex(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/u, 'Topic name must contain lowercase letters, digits, dots, or hyphens')
  .transform(value => value as AgentTeamTopicName)

export const agentTeamTopicDescriptionSchema = z.string().refine(
  value => new TextEncoder().encode(value).byteLength <= AGENT_TEAM_TOPIC_DESCRIPTION_MAX_BYTES,
  `Topic subscription description must be at most ${AGENT_TEAM_TOPIC_DESCRIPTION_MAX_BYTES} UTF-8 bytes`,
)

export const agentTeamTopicBodySchema = z.string().refine(
  value => new TextEncoder().encode(value).byteLength <= AGENT_TEAM_TOPIC_BODY_MAX_BYTES,
  `Topic broadcast body must be at most ${AGENT_TEAM_TOPIC_BODY_MAX_BYTES} UTF-8 bytes`,
)

export function parseTopicName(value: string): AgentTeamTopicName {
  return agentTeamTopicNameSchema.parse(value)
}

export function parseTopicDescription(value: string): string {
  return agentTeamTopicDescriptionSchema.parse(value)
}

export function parseTopicBody(value: string): string {
  return agentTeamTopicBodySchema.parse(value)
}

export function parseTopicLimit(value: number | undefined): number {
  const limit = value ?? 50
  if (!Number.isInteger(limit) || limit < 1 || limit > AGENT_TEAM_TOPIC_PAGE_MAX) {
    throw new Error(`Topic limit must be an integer from 1 to ${AGENT_TEAM_TOPIC_PAGE_MAX}`)
  }
  return limit
}

export function parseTopicSequence(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Topic sequence must be a non-negative safe integer')
  return value
}

export function topicCursor(value: number): AgentTeamTopicCursor {
  return parseTopicSequence(value) as AgentTeamTopicCursor
}

export function encodeTopicCursor(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')
}

export function decodeTopicCursor<T>(cursor: string | undefined): T | undefined {
  if (cursor === undefined) return undefined
  try {
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as T
  } catch {
    throw new Error('Invalid Topic pagination cursor')
  }
}
