import { describe, expect, it } from 'vitest'
import {
  DECISION_CONTEXT_CAP,
  DECISION_OPTION_CAP,
  DECISION_OPTION_LIMIT,
  DECISION_QUESTION_CAP,
  DECISION_RATIONALE_CAP,
  DECISION_CHOICE_CAP,
  DECISION_SYSTEM_PREFIX,
  buildDecideMessages,
  parseDecideProposal,
} from '../src/decision-model.ts'

describe('decision model construction', () => {
  it('asks for exactly one bounded JSON decision', () => {
    const { system } = buildDecideMessages({ question: 'Route the delivery to A or B?' })
    expect(system.startsWith(DECISION_SYSTEM_PREFIX)).toBe(true)
    expect(system).toContain('{"choice": string, "rationale": string, "confidence": number}')
    expect(system).toContain('same language the question is written in')
    expect(system).toContain('copied verbatim')
  })

  it('puts the question, options, and context into one user turn', () => {
    const { messages } = buildDecideMessages({
      question: 'Which schema migration is safest?',
      options: ['additive column', 'rewrite table'],
      context: 'The table has 2M rows and no downtime window.',
    })
    const text = JSON.stringify(messages)
    expect(text).toContain('[Decision question]')
    expect(text).toContain('Which schema migration is safest?')
    expect(text).toContain('[Options — choose exactly one]')
    expect(text).toContain('1. additive column')
    expect(text).toContain('2. rewrite table')
    expect(text).toContain('[Context]')
    expect(text).toContain('2M rows')
  })

  it('caps the question, context, and option list', () => {
    const many = Array.from({ length: DECISION_OPTION_LIMIT + 4 }, (_, i) => `option ${i}`)
    const { messages } = buildDecideMessages({
      question: 'q'.repeat(DECISION_QUESTION_CAP + 200),
      options: many,
      context: 'c'.repeat(DECISION_CONTEXT_CAP + 200),
    })
    const text = JSON.stringify(messages)
    expect(text).toContain(`q`.repeat(DECISION_QUESTION_CAP - 1) + '…')
    expect(text).toContain(`c`.repeat(DECISION_CONTEXT_CAP - 1) + '…')
    // Only the first DECISION_OPTION_LIMIT options survive.
    expect(text).toContain(`option ${DECISION_OPTION_LIMIT - 1}`)
    expect(text).not.toContain(`option ${DECISION_OPTION_LIMIT}`)
    // Each option body is capped.
    const longOption = 'x'.repeat(DECISION_OPTION_CAP + 50)
    const capped = buildDecideMessages({ question: 'pick', options: [longOption] })
    expect(JSON.stringify(capped.messages)).toContain(`x`.repeat(DECISION_OPTION_CAP - 1) + '…')
  })

  it('drops blank options and omits empty context', () => {
    const { messages } = buildDecideMessages({ question: 'pick', options: ['  ', 'real'], context: '   ' })
    const text = JSON.stringify(messages)
    expect(text).toContain('1. real')
    expect(text).not.toContain('[Context]')
  })
})

describe('decision model parsing', () => {
  it('parses a full valid reply', () => {
    const proposal = parseDecideProposal('{"choice": "additive column", "rationale": "It is the lowest-risk path.", "confidence": 0.86}')
    expect(proposal.choice).toBe('additive column')
    expect(proposal.rationale).toBe('It is the lowest-risk path.')
    expect(proposal.confidence).toBe(0.86)
  })

  it('tolerates a fenced reply and surrounding prose', () => {
    const proposal = parseDecideProposal('Here you go:\n```json\n{"choice": "B"}\n```\nHope that helps.')
    expect(proposal.choice).toBe('B')
    expect(proposal.rationale).toBeUndefined()
    expect(proposal.confidence).toBeUndefined()
  })

  it('requires a non-empty choice', () => {
    expect(() => parseDecideProposal('{"rationale": "no choice here"}')).toThrow('decision reply has no choice')
    expect(() => parseDecideProposal('no json at all')).toThrow()
    expect(() => parseDecideProposal('{"choice": "   "}')).toThrow('decision reply has no choice')
  })

  it('drops out-of-contract fields instead of failing', () => {
    const proposal = parseDecideProposal('{"choice": "ok", "rationale": 42, "confidence": "high", "extra": true}')
    expect(proposal.choice).toBe('ok')
    expect(proposal.rationale).toBeUndefined()
    expect(proposal.confidence).toBeUndefined()
  })

  it('clamps and rounds confidence into 0..1', () => {
    expect(parseDecideProposal('{"choice": "ok", "confidence": 1.7}').confidence).toBe(1)
    expect(parseDecideProposal('{"choice": "ok", "confidence": -0.4}').confidence).toBe(0)
    expect(parseDecideProposal('{"choice": "ok", "confidence": 0.876}').confidence).toBe(0.88)
  })

  it('caps an over-long choice and rationale', () => {
    const proposal = parseDecideProposal(`{"choice": "${'a'.repeat(DECISION_CHOICE_CAP + 100)}", "rationale": "${'b'.repeat(DECISION_RATIONALE_CAP + 100)}"}`)
    expect(proposal.choice.length).toBe(DECISION_CHOICE_CAP + 1)
    expect(proposal.rationale?.length).toBe(DECISION_RATIONALE_CAP + 1)
  })
})
