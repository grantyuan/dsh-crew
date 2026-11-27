import type { AgentTeamLedger } from './ledger.ts'
import { smartTsdbFactKey } from './smart-tsdb-read-model.ts'
import type {
  SmartTsdbLedgerSnapshot,
  SmartTsdbMemberMessageArchive,
  SmartTsdbReadModelSource,
  SmartTsdbSnapshotBatch,
} from './smart-tsdb-read-model.ts'

function changes<T>(previous: readonly T[], next: readonly T[], keyOf: (value: T) => string): {
  readonly changed: readonly T[]
  readonly removed: readonly string[]
} {
  const prior = new Map(previous.map(value => [keyOf(value), { value, encoded: JSON.stringify(value) }]))
  const current = new Map(next.map(value => [keyOf(value), { value, encoded: JSON.stringify(value) }]))
  return {
    changed: next.filter(value => prior.get(keyOf(value))?.encoded !== current.get(keyOf(value))!.encoded),
    removed: [...prior.keys()].filter(key => !current.has(key)),
  }
}

/** Adapt the ledger's current replay projection without giving smart-tsdb write authority. */
export function createLedgerSmartTsdbSource(ledger: AgentTeamLedger): SmartTsdbReadModelSource {
  let committed: SmartTsdbLedgerSnapshot | undefined
  let pending: { readonly throughSequence: number; readonly snapshot: SmartTsdbLedgerSnapshot } | undefined
  return {
    identity: () => ledger.readModelIdentity(),
    currentSequence: () => ledger.currentSequence(),
    snapshots: (afterSequence): SmartTsdbSnapshotBatch => {
      const latestSequence = ledger.currentSequence()
      if (latestSequence <= afterSequence) return { snapshots: [], latestSequence }
      const snapshot = ledger.smartTsdbSnapshot()
      let operation: SmartTsdbSnapshotBatch['snapshots'][number]
      if (committed === undefined) {
        operation = { sequence: afterSequence + 1, throughSequence: latestSequence, replace: true, ...snapshot }
      } else {
        const threads = changes(committed.threads, snapshot.threads, entry => entry.thread.threadRef)
        const facts = changes(committed.facts, snapshot.facts, fact => smartTsdbFactKey(fact))
        const members = changes(committed.members, snapshot.members, member => member.memberId)
        const archive = changes(committed.archiveMessages, snapshot.archiveMessages, message => message.messageRef ?? `dm:${message.dmOperationId}`)
        const priorFacts = new Map(committed.facts.map(fact => [smartTsdbFactKey(fact), fact]))
        const priorArchive = new Map(committed.archiveMessages.map(message => [(message.messageRef ?? `dm:${message.dmOperationId}`) as string, message]))
        operation = {
          sequence: afterSequence + 1,
          throughSequence: latestSequence,
          ...(threads.changed.length === 0 ? {} : { threads: threads.changed }),
          ...(facts.changed.length === 0 ? {} : { facts: facts.changed }),
          ...(members.changed.length === 0 ? {} : { members: members.changed }),
          ...(archive.changed.length === 0 ? {} : { archiveMessages: archive.changed }),
          ...(facts.removed.length === 0 ? {} : {
            removedMessageRefs: facts.removed.flatMap(key => {
              const fact = priorFacts.get(key)
              return fact?.kind === 'message' ? [fact.message.messageRef] : []
            }),
          }),
          ...(archive.removed.length === 0 ? {} : {
            removedArchiveSequences: archive.removed.map(key => priorArchive.get(key)!.sequence),
          }),
        }
      }
      pending = { throughSequence: latestSequence, snapshot }
      return { snapshots: [operation], latestSequence }
    },
    acknowledge: throughSequence => {
      if (pending?.throughSequence === throughSequence) {
        committed = pending.snapshot
        pending = undefined
      }
    },
    authorizeThread: (actor, request) => {
      if (actor.kind !== 'human' && actor.kind !== 'member') throw new Error('Thread history requires a Human or Member actor')
      return ledger.threadHistoryAuthorization(actor, request)
    },
    authorizeArchive: (actor, request) => {
      if (actor.kind !== 'human') throw new Error('Agent message archives require the Human')
      ledger.messageCenter(actor, { ...request, view: 'messages' })
      const snapshot = ledger.smartTsdbSnapshot()
      const visibleChannelRefs = [...new Set(snapshot.threads
        .filter(thread => thread.workspaceId === request.workspaceId)
        .map(thread => thread.channel.channelRef))]
      return { memberId: request.memberId ?? actor.memberId, visibleChannelRefs }
    },
    threadHistory: (actor, request) => {
      if (actor.kind !== 'human' && actor.kind !== 'member') throw new Error('Thread history requires a Human or Member actor')
      return ledger.threadHistory(actor, request)
    },
    memberArchive: (actor, request): SmartTsdbMemberMessageArchive => {
      if (actor.kind !== 'human') throw new Error('Agent message archives require the Human')
      const result = ledger.messageCenter(actor, { ...request, view: 'messages' })
      if (result.view !== 'messages') throw new Error('Expected the messages view')
      const snapshot = ledger.smartTsdbSnapshot()
      const messages = result.messages.map(row => {
        const archived = snapshot.archiveMessages.find(message => row.via === 'dm'
          ? message.dmOperationId === row.dmOperationId
          : message.messageRef === row.messageRef)
        if (archived === undefined) throw new Error('Archive row is missing from the ledger snapshot')
        return { workspaceId: row.workspaceId,
          ...(row.channelRef === undefined ? {} : { channelRef: row.channelRef }),
          ...(row.channelName === undefined ? {} : { channelName: row.channelName }),
          ...(row.threadRef === undefined ? {} : { threadRef: row.threadRef }),
          ...(row.threadSubject === undefined ? {} : { threadSubject: row.threadSubject }),
          ...(row.taskRef === undefined ? {} : { taskRef: row.taskRef }),
          ...(row.messageRef === undefined ? {} : { messageRef: row.messageRef }),
          ...(row.dmOperationId === undefined ? {} : { dmOperationId: row.dmOperationId }),
          sequence: row.sequence, occurredAt: row.occurredAt, sender: row.sender.memberId,
          senderName: row.sender.name, recipients: row.recipients.map(recipient => recipient.memberId),
          body: archived.body, via: row.via,
        }
      })
      return { messages, hasMore: result.hasMore, ...(result.cursor === undefined ? {} : { cursor: result.cursor }) }
    },
  }
}
