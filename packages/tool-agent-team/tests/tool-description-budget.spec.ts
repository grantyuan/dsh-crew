import { describe, expect, it } from 'vitest'
import { teamTools, contextTools } from './render-text.ts'

/**
 * Regression guard for the R1 prompt-refinement requirement: every model-facing
 * tool description stays short enough that the Team preset does not bloat the
 * system prompt. The budgets are the ceiling this wave trimmed to; a future long
 * description must be cut back or the budget deliberately raised.
 *
 * Scope: the tools this package defines. The two engine-owned context tools
 * (context_rollover, context_checkpoint) are re-registered from the
 * context-continuity engine and are exempt — their descriptions belong to that
 * package, not this one.
 */
const DESCRIPTION_BUDGET = 600
const PARAMETER_BUDGET = 300

const ENGINE_OWNED = new Set(['context_rollover', 'context_checkpoint'])

function allTools() {
  return new Map([...teamTools(), ...contextTools()])
}

function paramDescriptions(tool: { parameters?: unknown }): Array<[string, number]> {
  const schema = tool.parameters as { properties?: Record<string, { description?: string }> } | undefined
  const properties = schema?.properties ?? {}
  return Object.entries(properties)
    .filter(([, param]) => typeof param.description === 'string')
    .map(([name, param]) => [name, (param.description as string).length])
}

describe('tool description budget', () => {
  it('registers every Team and context tool', () => {
    expect(allTools().size).toBe(20)
  })

  it('keeps each repo-owned tool description within the budget', () => {
    for (const [name, tool] of allTools()) {
      if (ENGINE_OWNED.has(name)) continue
      expect(tool.description.length, `${name} description is ${tool.description.length} chars`)
        .toBeLessThanOrEqual(DESCRIPTION_BUDGET)
    }
  })

  it('keeps each parameter description within the budget', () => {
    for (const [name, tool] of allTools()) {
      if (ENGINE_OWNED.has(name)) continue
      for (const [paramName, length] of paramDescriptions(tool)) {
        expect(length, `${name}.${paramName} parameter is ${length} chars`)
          .toBeLessThanOrEqual(PARAMETER_BUDGET)
      }
    }
  })
})
