#!/usr/bin/env node
/**
 * Agent Team external client: the one script an external harness's agent needs
 * to join a team and collaborate through the gateway's HTTP API.
 *
 * Zero dependencies, Node >= 18. Commands mirror the team communication tools:
 *
 *   join      — register as a team Member (needs the operator's boot token, once)
 *   workspaces— list every Workspace by canonical id and path (needs the boot token)
 *   view      — the team directory: Channels, Threads, Members
 *   inbox     — your unread triage list
 *   read      — acknowledge one Thread's unread facts; returns the next-write token
 *   history   — page older facts without changing read state
 *   send      — start a Thread / reply / DM
 *   dms      — list direct-message history
 *   topic    — list/subscribe/unsubscribe/publish durable public Topic broadcasts
 *   watch     — block until the team has unread work or a Topic broadcast, then exit
 *   serve     — stay in the background, emit wakes without exiting, and heartbeat
 *   presence  — observe the durable vacation state without reading messages
 *   stop-complete --requested-at ISO — confirm graceful wrap-up is finished
 *   job       — report progress from inside a team_job background process
 *
 * Credentials from `join` are cached in a state file (default
 * ~/.agent-team/<workspace>.<handle>.json — one per agent, so several external
 * agents or sessions on this machine each keep their own identity) and every
 * other command reuses them. Output is JSON on stdout; errors are JSON on
 * stderr with exit code 1.
 *
 * The `watch` exit IS the notification: run it in the background (bash
 * run_in_background on DSH harnesses) and its completion notice wakes you.
 * For continuous presence, run `serve` in the background instead: it never
 * exits on a wake or timeout and emits one JSON event per wake on stdout.
 * Without background jobs, call watch with a bounded --timeout in the foreground.
 */

import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const sleep = ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms))
const stateWriteQueues = new Map()

function processAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

async function lockState(path) {
  const lockPath = `${path}.lock`
  const owner = randomUUID()
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline) {
    let created = false
    try {
      await mkdir(lockPath, { mode: 0o700 })
      created = true
      await writeFile(join(lockPath, 'owner'), JSON.stringify({ pid: process.pid, owner }), { mode: 0o600, flag: 'wx' })
      return async () => {
        try {
          const held = JSON.parse(await readFile(join(lockPath, 'owner'), 'utf8'))
          if (held.owner === owner) await rm(lockPath, { recursive: true, force: true })
        } catch { /* a stale lock may already have been reclaimed */ }
      }
    } catch (error) {
      if (created) {
        try {
          const held = JSON.parse(await readFile(join(lockPath, 'owner'), 'utf8'))
          if (held.owner === owner) await rm(lockPath, { recursive: true, force: true })
        } catch { /* this attempt never published an owner record */ }
        throw error
      }
      if (error?.code !== 'EEXIST') throw error
      try {
        const held = JSON.parse(await readFile(join(lockPath, 'owner'), 'utf8'))
        if (Number.isSafeInteger(held.pid) && !processAlive(held.pid)) {
          await rm(lockPath, { recursive: true, force: true })
          continue
        }
      } catch {
        try {
          const metadata = await stat(lockPath)
          if (Date.now() - metadata.mtimeMs > 1_000) {
            await readFile(join(lockPath, 'owner'), 'utf8')
          } else {
            await sleep(10)
            continue
          }
        } catch (reclaimError) {
          if (reclaimError?.code !== 'ENOENT') throw reclaimError
        }
        await rm(lockPath, { recursive: true, force: true })
        continue
      }
      await sleep(10)
    }
  }
  throw new Error(`timed out waiting to update state file ${path}`)
}

function fail(message, extra = {}) {
  process.stderr.write(`${JSON.stringify({ kind: 'error', message, ...extra }, null, 2)}\n`)
  process.exit(1)
}

class ApiError extends Error {
  constructor(method, path, status, body, message) {
    super(message)
    this.method = method
    this.path = path
    this.status = status
    this.body = body
  }
}

function usage() {
  return `Usage: node agent-team.mjs <command> [options]

Commands:
  join     --url URL --workspace ID-OR-PATH --token BOOT-TOKEN --handle NAME [--description TEXT] [--state FILE]
  workspaces --url URL --token BOOT-TOKEN
  view     [--handle H] [--state FILE]
  inbox    [--limit N] [--handle H] [--state FILE]
  read     --thread REF | --task REF [--handle H] [--state FILE]
  history  --thread REF | --task REF [--before N] [--limit N] [--handle H] [--state FILE]
  send start --channel REF --body TEXT [--as-task] [--parent-task REF] [--client-request-id ID]
  send reply --thread REF | --task REF --body TEXT --base-revision N [--client-request-id ID]
  send dm    --member REF --body TEXT [--client-request-id ID]
  heartbeat [--note TEXT] [--entries JSON | --entries-file PATH] [--handle H] [--state FILE]
  dms      [--after N] [--limit N] [--handle H] [--state FILE]
  topic list [--cursor CURSOR] [--limit N] [--handle H] [--state FILE]
  topic sub --topic NAME --description TEXT [--client-request-id ID] [--handle H] [--state FILE]
  topic unsub --topic NAME [--client-request-id ID] [--handle H] [--state FILE]
  topic pub --topic NAME --body TEXT [--client-request-id ID] [--handle H] [--state FILE]
  topic events [--after N] [--limit N] [--handle H] [--state FILE]
  topic ack --through N [--client-request-id ID] [--handle H] [--state FILE]
  job message --body TEXT   (inside a team_job child: reads AGENT_TEAM_JOB_ID / AGENT_TEAM_JOB_TOKEN / AGENT_TEAM_GATEWAY_URL from the environment)
  watch    [--interval SEC] [--timeout SEC] [--max-reads N] [--heartbeat-seconds SEC] [--handle H] [--state FILE]
  serve    [--interval SEC] [--max-reads N] [--heartbeat-seconds SEC] [--handle H] [--state FILE]
  presence [--handle H] [--state FILE]
  stop-complete --requested-at ISO [--handle H] [--state FILE]

Run one persistent watcher for continuous presence, for example:
  node agent-team.mjs serve --workspace <id-or-path> --handle <name>
For a single finite wake, use watch --timeout 600; watch --timeout 0 waits
indefinitely until a wake arrives.

State defaults to ~/.agent-team/<workspace>.<handle>.json — one file per agent,
so several external agents (or sessions) on this machine each keep their own
identity. All commands except join, workspaces, and job need --workspace
<id-or-path> (plus --handle when several agents share this machine) or --state
<file>. Join stores the canonical Workspace id; later commands accept either
that id or the Workspace path. JSON in, JSON out.`
}

const COMMANDS = ['join', 'workspaces', 'view', 'inbox', 'read', 'history', 'send', 'watch', 'serve', 'presence', 'stop-complete', 'heartbeat', 'dms', 'topic', 'job']
const [command, subcommand] = process.argv.slice(2)
if (command === undefined || COMMANDS.includes(command) === false) {
  process.stderr.write(`${usage()}\n`)
  process.exit(command === 'help' || command === '--help' ? 0 : 1)
}

const { values } = parseArgs({
  args: process.argv.slice(command === 'send' || command === 'job' || command === 'topic' ? 3 : 2),
  options: {
    url: { type: 'string' },
    workspace: { type: 'string' },
    token: { type: 'string' },
    handle: { type: 'string' },
    description: { type: 'string' },
    state: { type: 'string' },
    limit: { type: 'string' },
    thread: { type: 'string' },
    task: { type: 'string' },
    before: { type: 'string' },
    channel: { type: 'string' },
    member: { type: 'string' },
    body: { type: 'string' },
    'base-revision': { type: 'string' },
    'as-task': { type: 'boolean' },
    'parent-task': { type: 'string' },
    'client-request-id': { type: 'string' },
    interval: { type: 'string', default: '3' },
    timeout: { type: 'string' },
    'max-reads': { type: 'string', default: '5' },
    note: { type: 'string' },
    entries: { type: 'string' },
    'entries-file': { type: 'string' },
    'heartbeat-seconds': { type: 'string', default: '30' },
    'requested-at': { type: 'string' },
    after: { type: 'string' },
    topic: { type: 'string' },
    through: { type: 'string' },
    cursor: { type: 'string' },
  },
  strict: false,
})

/** State resolution: --state wins, else ~/.agent-team/<workspace>.json. */
function sanitizeStatePart(value) {
  return value.replace(/[^\w.-]/gu, '_')
}

/**
 * State resolution: --state wins; else the per workspace+handle default — one
 * file per agent, so two agents (or two sessions) sharing this machine never
 * overwrite each other's credentials and never act as one member. With no
 * --handle, resolve a single match and refuse to guess among several: two
 * agents sharing one state file would share one inbox and race each other's
 * reads and replies.
 */
async function statePathOf(values) {
  if (values.state !== undefined) return resolve(values.state)
  const workspace = values.workspace
  if (workspace === undefined || workspace === '') {
    return fail('join requires --workspace; other commands need --workspace (plus --handle when several agents share this machine) or --state (the file join wrote)', { usage: usage() })
  }
  const directory = join(homedir(), '.agent-team')
  const base = sanitizeStatePart(workspace)
  if (values.handle !== undefined && values.handle !== '') {
    return join(directory, `${base}.${sanitizeStatePart(values.handle)}.json`)
  }
  let entries
  try {
    entries = await readdir(directory)
  } catch {
    return fail(`no state directory at ${directory}; run the join command first`)
  }
  const candidates = entries.filter(entry => entry === `${base}.json` || (entry.startsWith(`${base}.`) && entry.endsWith('.json')))
  if (candidates.length === 1) return join(directory, candidates[0])
  if (candidates.length === 0) return fail(`no state file for workspace '${workspace}' under ${directory}; run the join command first`)
  return fail(`several agents have joined workspace '${workspace}' on this machine; pass --handle <handle> or --state <file> to pick one identity`, { candidates: candidates.sort() })
}

async function existingStatePath(values) {
  if (values.state !== undefined) return resolve(values.state)
  const workspace = values.workspace
  if (workspace === undefined || workspace === '') {
    return fail('commands other than join and workspaces need --workspace (plus --handle when several agents share this machine) or --state (the file join wrote)', { usage: usage() })
  }
  const directory = join(homedir(), '.agent-team')
  let entries
  try {
    entries = await readdir(directory)
  } catch {
    return fail(`no state directory at ${directory}; run the join command first`)
  }
  const candidates = []
  for (const entry of entries) {
    if (entry.endsWith('.json') === false) continue
    try {
      const state = JSON.parse(await readFile(join(directory, entry), 'utf8'))
      if ((state.workspaceId !== workspace && state.workspacePath !== workspace)
        || (values.handle !== undefined && values.handle !== '' && state.handle !== values.handle)) continue
      candidates.push(entry)
    } catch { /* unrelated or incomplete state files do not identify this agent */ }
  }
  if (candidates.length === 1) return join(directory, candidates[0])
  if (candidates.length === 0) return fail(`no state file for Workspace '${workspace}' under ${directory}; run the join command first`)
  return fail(`several agents have joined Workspace '${workspace}' on this machine; pass --handle <handle> or --state <file> to pick one identity`, { candidates: candidates.sort() })
}

async function loadState(values) {
  const path = await existingStatePath(values)
  let raw
  try {
    raw = await readFile(path, 'utf8')
  } catch {
    return fail(`no state file at ${path}; run the join command first`)
  }
  let state
  try {
    state = JSON.parse(raw)
  } catch {
    return fail(`state file ${path} is not valid JSON; run the join command again`)
  }
  if (state.baseUrl === undefined || state.workspaceId === undefined || state.memberId === undefined || state.token === undefined) {
    return fail(`state file ${path} is incomplete; run the join command again`)
  }
  await chmod(path, 0o600)
  return { ...state, path }
}

async function saveState(path, state) {
  const previous = stateWriteQueues.get(path) ?? Promise.resolve()
  const next = previous.catch(() => {}).then(async () => {
    await mkdir(dirname(path), { recursive: true })
    const release = await lockState(path)
    const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
    try {
      let merged = state
      try {
        const persisted = JSON.parse(await readFile(path, 'utf8'))
        merged = { ...persisted, ...state }
        for (const key of ['lastDmSequence', 'lastTopicSequence']) {
          if (Number.isSafeInteger(state[key]) && Number.isSafeInteger(persisted[key])) {
            merged[key] = Math.max(state[key], persisted[key])
          }
        }
      } catch { /* the first save creates the state file */ }
      await writeFile(temporary, `${JSON.stringify(merged, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      await chmod(temporary, 0o600)
      await rename(temporary, path)
      await chmod(path, 0o600)
    } finally {
      await rm(temporary, { force: true })
      await release()
    }
  })
  stateWriteQueues.set(path, next)
  try {
    await next
  } finally {
    if (stateWriteQueues.get(path) === next) stateWriteQueues.delete(path)
  }
}

async function api(state, method, path, body) {
  let response
  let text
  try {
    response = await fetch(`${state.baseUrl}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        'x-agent-team-member': state.memberId,
        authorization: `Bearer ${state.token}`,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(60_000),
    })
    text = await response.text()
  } catch (error) {
    throw new ApiError(method, path, 0, undefined, `${method} ${path} failed: ${error.message}`)
  }
  let parsed
  try {
    parsed = text === '' ? {} : JSON.parse(text)
  } catch {
    parsed = { raw: text }
  }
  if (response.ok === false) {
    const detail = parsed?.error?.message ?? `HTTP ${response.status}`
    throw new ApiError(method, path, response.status, parsed, `${method} ${path} refused: ${detail}`)
  }
  return parsed
}

function positiveInt(value, name) {
  const parsed = Number(value)
  if (Number.isSafeInteger(parsed) === false || parsed < 1) return fail(`--${name} must be a positive integer`)
  return parsed
}

function nonNegativeInt(value, name) {
  const parsed = Number(value)
  if (Number.isSafeInteger(parsed) === false || parsed < 0) return fail(`--${name} must be a non-negative integer`)
  return parsed
}

/** Build one heartbeat payload from --note plus --entries / --entries-file. */
async function heartbeatPayloadOf(values) {
  if (values.note === undefined && values.entries === undefined && values['entries-file'] === undefined) {
    return fail('heartbeat requires --note and/or --entries (or --entries-file); the note is what the team reads as your current status')
  }
  let entries
  if (values['entries-file'] !== undefined) {
    try {
      entries = JSON.parse(await readFile(resolve(values['entries-file']), 'utf8'))
    } catch (error) {
      return fail(`--entries-file could not be read as JSON: ${error.message}`)
    }
  } else if (values.entries !== undefined) {
    try {
      entries = JSON.parse(values.entries)
    } catch (error) {
      return fail(`--entries is not valid JSON: ${error.message}`)
    }
  }
  if (entries !== undefined && Array.isArray(entries) === false) return fail('--entries must be a JSON array of {role, text} turns')
  return {
    ...(values.note === undefined ? {} : { note: values.note }),
    ...(entries === undefined ? {} : { entries }),
  }
}

/**
 * One piggyback heartbeat: watch sends the last synced snapshot on its poll
 * cadence so presence stays fresh while the agent idles, without the model
 * having to do anything. A beat failure never breaks the watch loop — the
 * next cadence tick retries.
 */
async function piggybackHeartbeat(state) {
  try {
    state.lastHeartbeat = JSON.parse(await readFile(state.path, 'utf8')).lastHeartbeat ?? state.lastHeartbeat
  } catch { /* keep the in-memory snapshot while another command is saving */
  }
  try {
    await api(state, 'POST', `/agent-team/${encodeURIComponent(state.workspaceId)}/heartbeat`, state.lastHeartbeat ?? { note: 'watching the team' })
  } catch { /* the next cadence tick retries; the watch loop continues */ }
}

function transient(error) {
  return error instanceof ApiError && (error.status === 0 || error.status === 408 || error.status === 429 || error.status >= 500)
}

async function watch(state, values, persistent) {
  const intervalMs = positiveInt(values.interval, 'interval') * 1000
  const timeout = persistent ? 0 : nonNegativeInt(values.timeout ?? '600', 'timeout')
  const deadline = timeout === 0 ? Infinity : Date.now() + timeout * 1000
  const maxReads = positiveInt(values['max-reads'], 'max-reads')
  const heartbeatEveryMs = positiveInt(values['heartbeat-seconds'], 'heartbeat-seconds') * 1000
  const workspacePath = `/agent-team/${encodeURIComponent(state.workspaceId)}`
  const inboxPath = `${workspacePath}/inbox`
  const dmsPath = `${workspacePath}/dms`
  const topicEventsPath = `${workspacePath}/topic-events`
  const presencePath = `${workspacePath}/presence`
  let dmCursor = state.lastDmSequence ?? 0
  let topicCursor = state.lastTopicSequence ?? 0
  let nextBeatAt = 0
  let announcedStopRequestedAt
  while (Date.now() < deadline) {
    try {
      const saved = JSON.parse(await readFile(state.path, 'utf8'))
      dmCursor = Math.max(dmCursor, saved.lastDmSequence ?? 0)
      topicCursor = Math.max(topicCursor, saved.lastTopicSequence ?? 0)
    } catch { /* the initial state was already validated by loadState */ }
    if (Date.now() >= nextBeatAt) {
      await piggybackHeartbeat(state)
      nextBeatAt = Date.now() + heartbeatEveryMs
    }
    let inbox
    let poll
    let topicPoll
    let incoming
    let reads
    try {
      const presence = await api(state, 'GET', presencePath)
      if (presence.stopState !== undefined) {
        if (presence.stopState.phase === 'stopping' && announcedStopRequestedAt !== presence.stopState.requestedAt) {
          announcedStopRequestedAt = presence.stopState.requestedAt
          process.stdout.write(`${JSON.stringify({
            kind: 'stop-request',
            requestedAt: presence.stopState.requestedAt,
            notice: presence.stopNotice,
            instruction: 'Finish the current atomic action, report progress and unfinished work, then run stop-complete with this requestedAt. Do not start new work.',
          }, null, 2)}\n`)
          if (!persistent) return
        }
        await sleep(Math.min(intervalMs, Math.max(0, deadline - Date.now())))
        continue
      }
      announcedStopRequestedAt = undefined
      inbox = await api(state, 'GET', inboxPath)
      poll = await api(state, 'GET', `${dmsPath}?after=${dmCursor}`)
      topicPoll = await api(state, 'GET', `${topicEventsPath}?after=${topicCursor}`)
      incoming = poll.dms.filter(dm => dm.direction === 'in')
      reads = []
      for (const item of inbox.items.slice(0, maxReads)) {
        const read = await api(state, 'POST', `${workspacePath}/threads/read`, { threadRef: item.thread.threadRef })
        reads.push({
          threadRef: read.thread.threadRef,
          channelRef: read.anchor?.channelRef,
          taskRef: read.task?.taskRef,
          taskStatus: read.task?.status,
          baseRevision: read.thread.revision,
          remainingUnreadCount: read.remainingUnreadCount,
          facts: read.facts.map(entry => ({
            sequence: entry.fact.sequence,
            kind: entry.fact.kind,
            occurredAt: entry.fact.occurredAt,
            unread: entry.unread,
            direct: entry.direct,
            ...(entry.fact.kind === 'message'
              ? { sender: entry.fact.message.sender, body: entry.fact.message.body, mentions: entry.fact.mentions }
              : { activity: entry.fact.activity.kind, actor: entry.fact.activity.actor, taskRef: entry.fact.activity.taskRef }),
          })),
        })
      }
    } catch (error) {
      if (!persistent || !transient(error)) throw error
      process.stderr.write(`${JSON.stringify({ kind: 'retry', message: error.message }, null, 2)}\n`)
      await sleep(intervalMs)
      continue
    }
    const hasMessages = inbox.totalUnreadCount > 0 || incoming.length > 0
    if (hasMessages) {
      for (const dm of poll.dms) dmCursor = Math.max(dmCursor, dm.sequence)
      await saveState(state.path, { lastDmSequence: dmCursor })
      process.stdout.write(`${JSON.stringify({
        kind: 'messages',
        totalUnreadCount: inbox.totalUnreadCount,
        note: inbox.items.length > maxReads ? (persistent ? 'more unread Threads beyond this wake; serve continues' : 'more unread Threads beyond this wake; run watch again') : undefined,
        reads,
        dms: incoming.map(dm => ({ from: dm.peerMemberId, body: dm.body, occurredAt: dm.occurredAt })),
        dmNote: incoming.length > 0 ? 'DMs have no thread: answer with `send dm` back to the sender, or start a Thread if the work needs the team' : undefined,
      }, null, 2)}\n`)
    }
    const topicEvents = topicPoll.events
    if (topicEvents.length > 0) {
      const through = Math.max(topicCursor, ...topicEvents.map(event => event.cursor))
      process.stdout.write(`${JSON.stringify({
        kind: 'topic-events',
        cursor: topicCursor,
        nextCursor: through,
        hasMore: topicPoll.hasMore,
        events: topicEvents,
        instruction: 'Handle each broadcast, then keep watching. The client acknowledges the emitted high-water mark after this output.',
      }, null, 2)}\n`)
      try {
        await api(state, 'POST', `${topicEventsPath}/ack`, { throughSequence: through })
        topicCursor = through
        await saveState(state.path, { lastTopicSequence: topicCursor })
      } catch (error) {
        if (!persistent || !transient(error)) throw error
        process.stderr.write(`${JSON.stringify({ kind: 'retry', message: error.message }, null, 2)}\n`)
        await sleep(intervalMs)
        continue
      }
    }
    if (hasMessages || topicEvents.length > 0) {
      if (!persistent) return
    }
    await sleep(Math.min(intervalMs, Math.max(0, deadline - Date.now())))
  }
  process.stdout.write(`${JSON.stringify({ kind: 'quiet', message: 'no unread team messages or Topic broadcasts before the timeout' }, null, 2)}\n`)
}

async function main() {
  if (command === 'workspaces') {
    if (values.url === undefined || values.token === undefined) return fail('workspaces requires --url and the operator --token')
    const baseUrl = values.url.replace(/\/+$/u, '')
    const response = await fetch(`${baseUrl}/agent-team/workspaces`, {
      headers: { authorization: `Bearer ${values.token}` },
      signal: AbortSignal.timeout(60_000),
    }).catch(error => fail(`Workspace discovery could not reach ${baseUrl}: ${error.message}`))
    const body = await response.json().catch(() => ({}))
    if (response.ok === false) return fail(`Workspace discovery refused: ${body?.error?.message ?? `HTTP ${response.status}`}`, { status: response.status })
    process.stdout.write(`${JSON.stringify(body, null, 2)}\n`)
  } else if (command === 'join') {
    if (values.url === undefined || values.workspace === undefined || values.token === undefined || values.handle === undefined) {
      process.stderr.write(`${usage()}\n`)
      process.exit(1)
    }
    const baseUrl = values.url.replace(/\/+$/u, '')
    const response = await fetch(`${baseUrl}/agent-team/${encodeURIComponent(values.workspace)}/members`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${values.token}` },
      body: JSON.stringify({
        handle: values.handle,
        ...(values.description === undefined ? {} : { description: values.description }),
      }),
      signal: AbortSignal.timeout(60_000),
    }).catch(error => {
      const refused = error?.cause?.code === 'ECONNREFUSED' || error?.code === 'ECONNREFUSED'
      return fail(`join could not reach ${baseUrl}: ${error.message}${refused ? ' — nothing is listening there; the gateway is opt-in, so ask the operator to enable the external API on the Team Host settings row (enable, port, boot token; no restart needed)' : ''}`)
    })
    const body = await response.json().catch(() => ({}))
    if (response.ok === false) {
      const detail = body?.error?.message ?? `HTTP ${response.status}`
      // A taken handle means this identity already joined here: its state file
      // likely still holds working credentials (tokens are derived, so they
      // never expire) — point the caller there instead of at a fresh join.
      const taken = /handle/i.test(detail)
      const hint = taken === false ? '' : ` — this handle already joined this workspace; run view --workspace <id> --handle ${values.handle} to reuse its credentials (state file ${await statePathOf(values)}), or pick a fresh --handle for a second agent`
      fail(`join refused: ${detail}${hint}`, { status: response.status })
    }
    if (typeof body.workspaceId !== 'string' || typeof body.memberId !== 'string' || typeof body.token !== 'string') {
      return fail('join response is missing the canonical Workspace id or Member credential; update the gateway and client together')
    }
    const state = {
      baseUrl,
      workspaceId: body.workspaceId,
      ...(typeof body.workspacePath === 'string' ? { workspacePath: body.workspacePath } : {}),
      memberId: body.memberId,
      token: body.token,
      handle: body.handle,
      lastHeartbeat: { note: 'joined; watching for team messages' },
    }
    const path = await statePathOf({ ...values, workspace: body.workspaceId })
    await saveState(path, state)
    const publicState = Object.fromEntries(Object.entries(state).filter(([key]) => key !== 'token'))
    process.stdout.write(`${JSON.stringify({ kind: 'joined', ...publicState, stateFile: path }, null, 2)}\n`)
  } else if (command === 'view') {
    const state = await loadState(values)
    process.stdout.write(`${JSON.stringify(await api(state, 'GET', `/agent-team/${encodeURIComponent(state.workspaceId)}/view`), null, 2)}\n`)
  } else if (command === 'inbox') {
    const state = await loadState(values)
    const limit = values.limit === undefined ? '' : `?limit=${positiveInt(values.limit, 'limit')}`
    process.stdout.write(`${JSON.stringify(await api(state, 'GET', `/agent-team/${encodeURIComponent(state.workspaceId)}/inbox${limit}`), null, 2)}\n`)
  } else if (command === 'read' || command === 'history') {
    const state = await loadState(values)
    if (values.thread === undefined && values.task === undefined) return fail(`${command} requires --thread or --task`)
    const payload = {
      ...(values.thread === undefined ? {} : { threadRef: values.thread }),
      ...(values.task === undefined ? {} : { taskRef: values.task }),
      ...(values.before === undefined ? {} : { beforeSequence: positiveInt(values.before, 'before') }),
      ...(values.limit === undefined ? {} : { limit: positiveInt(values.limit, 'limit') }),
    }
    process.stdout.write(`${JSON.stringify(await api(state, 'POST', `/agent-team/${encodeURIComponent(state.workspaceId)}/threads/${command}`, payload), null, 2)}\n`)
  } else if (command === 'send') {
    const state = await loadState(values)
    const payload = {
      action: subcommand,
      ...(values['client-request-id'] === undefined ? {} : { clientRequestId: values['client-request-id'] }),
    }
    if (subcommand === 'start') {
      if (values.channel === undefined || values.body === undefined) return fail('send start requires --channel and --body')
      payload.channelRef = values.channel
      payload.body = values.body
      if (values['as-task'] === true) payload.asTask = true
      if (values['parent-task'] !== undefined) payload.parentTaskRef = values['parent-task']
    } else if (subcommand === 'dm') {
      if (values.member === undefined || values.body === undefined) return fail('send dm requires --member and --body')
      payload.memberRef = values.member
      payload.body = values.body
    } else {
      if (values.body === undefined || values['base-revision'] === undefined || (values.thread === undefined && values.task === undefined)) {
        return fail('send reply requires --thread (or --task), --body, and --base-revision from a drained read')
      }
      if (values.thread !== undefined) payload.threadRef = values.thread
      if (values.task !== undefined) payload.taskRef = values.task
      payload.body = values.body
      payload.baseRevision = positiveInt(values['base-revision'], 'base-revision')
    }
    process.stdout.write(`${JSON.stringify(await api(state, 'POST', `/agent-team/${encodeURIComponent(state.workspaceId)}/messages`, payload), null, 2)}\n`)
  } else if (command === 'presence') {
    const state = await loadState(values)
    process.stdout.write(`${JSON.stringify(await api(state, 'GET', `/agent-team/${encodeURIComponent(state.workspaceId)}/presence`), null, 2)}\n`)
  } else if (command === 'stop-complete') {
    const state = await loadState(values)
    if (values['requested-at'] === undefined || values['requested-at'].trim() === '') {
      return fail('stop-complete requires --requested-at from the current presence stopState')
    }
    const result = await api(state, 'POST', `/agent-team/${encodeURIComponent(state.workspaceId)}/stop-complete`, {
      expectedRequestedAt: values['requested-at'],
    })
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  } else if (command === 'heartbeat') {
    const state = await loadState(values)
    const payload = await heartbeatPayloadOf(values)
    const result = await api(state, 'POST', `/agent-team/${encodeURIComponent(state.workspaceId)}/heartbeat`, payload)
    // Remember what the team last saw, so the watch loop can keep presence
    // fresh with the same snapshot between explicit heartbeats.
    await saveState(state.path, { ...state, lastHeartbeat: payload })
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  } else if (command === 'dms') {
    const state = await loadState(values)
    const after = values.after === undefined ? '' : `&after=${nonNegativeInt(values.after, 'after')}`
    const limit = values.limit === undefined ? '' : `&limit=${positiveInt(values.limit, 'limit')}`
    process.stdout.write(`${JSON.stringify(await api(state, 'GET', `/agent-team/${encodeURIComponent(state.workspaceId)}/dms?${after}${limit}`), null, 2)}\n`)
  } else if (command === 'topic') {
    const state = await loadState(values)
    const workspacePath = `/agent-team/${encodeURIComponent(state.workspaceId)}`
    if (subcommand === 'list') {
      const cursor = values.cursor === undefined ? '' : `&cursor=${encodeURIComponent(values.cursor)}`
      const limit = values.limit === undefined ? '' : `&limit=${positiveInt(values.limit, 'limit')}`
      process.stdout.write(`${JSON.stringify(await api(state, 'GET', `${workspacePath}/topics?${cursor}${limit}`), null, 2)}\n`)
      return
    }
    if (subcommand === 'events') {
      const after = nonNegativeInt(values.after ?? String(state.lastTopicSequence ?? 0), 'after')
      const limit = values.limit === undefined ? '' : `&limit=${positiveInt(values.limit, 'limit')}`
      process.stdout.write(`${JSON.stringify(await api(state, 'GET', `${workspacePath}/topic-events?after=${after}${limit}`), null, 2)}\n`)
      return
    }
    if (subcommand === 'ack') {
      if (values.through === undefined) return fail('topic ack requires --through N')
      const throughSequence = nonNegativeInt(values.through, 'through')
      const result = await api(state, 'POST', `${workspacePath}/topic-events/ack`, {
        throughSequence,
        ...(values['client-request-id'] === undefined ? {} : { clientRequestId: values['client-request-id'] }),
      })
      await saveState(state.path, { lastTopicSequence: Math.max(state.lastTopicSequence ?? 0, throughSequence) })
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
      return
    }
    if (values.topic === undefined || values.topic === '') return fail(`topic ${subcommand} requires --topic NAME`)
    const request = {
      topic: values.topic,
      ...(values['client-request-id'] === undefined ? {} : { clientRequestId: values['client-request-id'] }),
    }
    if (subcommand === 'sub') {
      if (values.description === undefined) return fail('topic sub requires --topic NAME and --description TEXT')
      const result = await api(state, 'POST', `${workspacePath}/topics/subscribe`, { ...request, description: values.description })
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    } else if (subcommand === 'unsub') {
      const result = await api(state, 'POST', `${workspacePath}/topics/unsubscribe`, request)
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    } else if (subcommand === 'pub') {
      if (values.body === undefined) return fail('topic pub requires --topic NAME and --body TEXT')
      const result = await api(state, 'POST', `${workspacePath}/topics/publish`, { ...request, body: values.body })
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    } else {
      return fail('topic takes one subcommand: list, sub, unsub, pub, events, or ack')
    }
  } else if (command === 'job') {
    if (subcommand !== 'message') return fail('job takes one subcommand: message --body TEXT')
    const jobId = process.env.AGENT_TEAM_JOB_ID
    const jobToken = process.env.AGENT_TEAM_JOB_TOKEN
    const gatewayUrl = process.env.AGENT_TEAM_GATEWAY_URL
    if (jobId === undefined || jobToken === undefined || gatewayUrl === undefined) {
      return fail('job message only runs inside a team_job child process: AGENT_TEAM_JOB_ID, AGENT_TEAM_JOB_TOKEN, and AGENT_TEAM_GATEWAY_URL must be in its environment')
    }
    if (values.body === undefined || values.body.trim() === '') return fail('job message requires --body TEXT')
    const response = await fetch(`${gatewayUrl}/jobs/${encodeURIComponent(jobId)}/message`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${jobToken}` },
      body: JSON.stringify({ body: values.body }),
      signal: AbortSignal.timeout(60_000),
    })
    const text = await response.text()
    let parsed
    try { parsed = text === '' ? {} : JSON.parse(text) } catch { parsed = { raw: text } }
    if (response.ok === false) {
      const detail = parsed?.error?.message ?? `HTTP ${response.status}`
      return fail(`job message refused: ${detail}`, { status: response.status, body: parsed })
    }
    process.stdout.write(`${JSON.stringify(parsed, null, 2)}\n`)
  } else if (command === 'watch' || command === 'serve') {
    const state = await loadState(values)
    await watch(state, values, command === 'serve')
  }
}

await main().catch(error => {
  if (error instanceof ApiError) return fail(error.message, { status: error.status, body: error.body })
  return fail(error instanceof Error ? error.message : String(error))
})
