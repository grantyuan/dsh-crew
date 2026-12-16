import { AGENT_TEAM_TOOL_NAMES, markAgentTeamPreset } from '../../src/index.ts'

/**
 * Minimal `ctx.tools` stand-in for the light host harnesses: it answers the
 * exact reads `validateMemberPreset` makes — a preset-marked `team_message`
 * from `get`, the full tool list from `getAll`, and a disposer-returning
 * `register` — without mounting the real tools service.
 */
export function toolsFake() {
  const definitions = AGENT_TEAM_TOOL_NAMES.map(name => markAgentTeamPreset({ name }))
  return {
    get: (name: string) => definitions.find(definition => definition.name === name),
    getAll: () => definitions,
    register: () => () => {},
  }
}