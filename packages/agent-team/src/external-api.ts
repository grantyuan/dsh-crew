/**
 * The external-agent HTTP gateway: one more transport into the Team Host,
 * beside the Remote (the Web Client) and the member tools (model calls). It
 * serves external harnesses that have no live Session here — they join as
 * Members whose sessions never activate and collaborate by polling. Authority
 * stays in the ledger: every route forwards to a member-keyed Host entry
 * point (see `AgentTeamExternalCore`), and the gateway holds no Team facts of
 * its own.
 *
 * Auth rests on one boot secret. The join route demands the secret as its
 * bearer token; each Member's credential is `HMAC-SHA256(secret, memberId)` —
 * stateless, restart-stable, and per-Member, so one leaked member token
 * cannot act as another. Whoever holds the boot secret can derive any member
 * token: that is the accepted trust model for a single-operator localhost
 * deployment, and binding the listener beyond localhost means accepting it
 * for a wider network.
 */

import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AGENT_TEAM_TOPIC_PAGE_MAX, agentTeamTopicBodySchema, agentTeamTopicDescriptionSchema, agentTeamTopicNameSchema } from './topics.ts'
import type {
  AgentTeamAddExternalMemberRequest,
  AgentTeamAddMemberResult,
  AgentTeamChangeMemberStopStateResult,
  AgentTeamDmRequest,
  AgentTeamDmResult,
  AgentTeamExternalContextEntry,
  AgentTeamExternalContextResult,
  AgentTeamExternalWorkspace,
  AgentTeamExternalWorkspaceListResult,
  AgentTeamHeartbeatRequest,
  AgentTeamInbox,
  AgentTeamJobMessageResult,
  AgentTeamMemberId,
  AgentTeamExternalPresence,
  AgentTeamExternalStopCompleteRequest,
  AgentTeamReplyRequest,
  AgentTeamReplyResult,
  AgentTeamRequestId,
  AgentTeamSendMessageRequest,
  AgentTeamSendMessageResult,
  AgentTeamThreadHistory,
  AgentTeamThreadHistoryRequest,
  AgentTeamThreadReadRequest,
  AgentTeamThreadReadResult,
  AgentTeamTopicAckRequest,
  AgentTeamTopicAckResult,
  AgentTeamTopicListRequest,
  AgentTeamTopicListResult,
  AgentTeamTopicName,
  AgentTeamTopicPollRequest,
  AgentTeamTopicPollResult,
  AgentTeamTopicPublishRequest,
  AgentTeamTopicPublishResult,
  AgentTeamTopicSubscribeRequest,
  AgentTeamTopicSubscribeResult,
  AgentTeamTopicUnsubscribeRequest,
  AgentTeamTopicUnsubscribeResult,
  AgentTeamView,
  AgentTeamViewRequest,
} from './types.ts'

export const EXTERNAL_API_DEFAULT_PORT = 43110

/** Body cap: team messages are prose; 1 MiB covers any legitimate send. */
const MAX_BODY_BYTES = 1024 * 1024

/** The bundle directory whose files the static client endpoints serve. */
const EXTERNAL_CLIENT_DIRECTORY = join(dirname(fileURLToPath(import.meta.url)), '..', 'external-client')

/**
 * The member-keyed Host surface the gateway forwards to — the structural
 * subset of the Team Host the gateway actually needs. The Host satisfies it
 * directly; tests substitute a ledger-backed adapter.
 */
export interface AgentTeamExternalCore {
  workspacesForExternalClient(): readonly AgentTeamExternalWorkspace[]
  addExternalMember(request: AgentTeamAddExternalMemberRequest): Promise<AgentTeamAddMemberResult>
  inboxForMember(memberId: AgentTeamMemberId, request: { readonly workspaceId: AgentTeamViewRequest['workspaceId']; readonly limit?: number }): AgentTeamInbox
  viewForMember(memberId: AgentTeamMemberId, request: AgentTeamViewRequest): AgentTeamView
  readThreadForMember(memberId: AgentTeamMemberId, request: AgentTeamThreadReadRequest): Promise<AgentTeamThreadReadResult>
  threadHistoryForMember(memberId: AgentTeamMemberId, request: AgentTeamThreadHistoryRequest): AgentTeamThreadHistory
  sendMessageForMember(memberId: AgentTeamMemberId, request: AgentTeamSendMessageRequest): Promise<AgentTeamSendMessageResult>
  replyForMember(memberId: AgentTeamMemberId, request: AgentTeamReplyRequest): Promise<AgentTeamReplyResult>
  /**
   * Record one heartbeat (activity note + bounded conversation snapshot).
   * Latest-wins per Member; the Host keeps it process-local and derives the
   * Member's presence freshness from it.
   */
  heartbeatForMember(memberId: AgentTeamMemberId, request: AgentTeamHeartbeatRequest): Promise<AgentTeamExternalContextResult>
  presenceForMember(memberId: AgentTeamMemberId, workspaceId: AgentTeamViewRequest['workspaceId']): AgentTeamExternalPresence
  completeExternalMemberStop(memberId: AgentTeamMemberId, request: AgentTeamExternalStopCompleteRequest): Promise<AgentTeamChangeMemberStopStateResult>
  /**
   * The member's DM poll: DMs reach internal members through their live
   * sessions and never enter the Inbox, so this is how an external member
   * ever sees one. Ascending, cursor-keyed by ledger sequence.
   */
  dmsForMember(memberId: AgentTeamMemberId, request: { readonly workspaceId: AgentTeamViewRequest['workspaceId']; readonly afterSequence?: number; readonly limit?: number }): {
    readonly dms: readonly { readonly operationId: string; readonly sequence: number; readonly occurredAt: string; readonly direction: 'in' | 'out'; readonly peerMemberId: AgentTeamMemberId; readonly body: string }[]
    readonly hasMore: boolean
  }
  /**
   * DM commit for an external sender. A recipient with no live session yields
   * the recorded-not-delivered outcome (the tool surface's shape), never a
   * thrown delivery error: the gateway maps results to statuses, and a DM
   * that reached the ledger durably is a 200, not a failure.
   */
  dmForMember(memberId: AgentTeamMemberId, request: AgentTeamDmRequest): Promise<AgentTeamDmResult | AgentTeamExternalDmUndelivered>
  topicsForMember(memberId: AgentTeamMemberId, request?: AgentTeamTopicListRequest): AgentTeamTopicListResult
  subscribeTopicForMember(memberId: AgentTeamMemberId, request: AgentTeamTopicSubscribeRequest): Promise<AgentTeamTopicSubscribeResult>
  unsubscribeTopicForMember(memberId: AgentTeamMemberId, request: AgentTeamTopicUnsubscribeRequest): Promise<AgentTeamTopicUnsubscribeResult>
  publishTopicForMember(memberId: AgentTeamMemberId, request: AgentTeamTopicPublishRequest): Promise<AgentTeamTopicPublishResult>
  pollTopicEventsForMember(memberId: AgentTeamMemberId, request?: AgentTeamTopicPollRequest): AgentTeamTopicPollResult
  ackTopicEventsForMember(memberId: AgentTeamMemberId, request: AgentTeamTopicAckRequest): Promise<AgentTeamTopicAckResult>
  /**
   * One background job's script report, authenticated by the job token the
   * Host spawned the child with (never a member credential). The Host owns
   * token validation; a throw here is the gateway's 401/404.
   */
  jobMessageForJob(jobId: string, token: string, body: string): Promise<AgentTeamJobMessageResult>
}

/** One DM that reached the ledger but found no live session to wake. */
export interface AgentTeamExternalDmUndelivered {
  readonly kind: 'dm-sent'
  readonly recipientMemberId: AgentTeamMemberId
  readonly recipientHandle: string
  readonly delivered: false
  readonly deliveryNote: string
}

/** The join response: the caller's durable identity plus its derived credential. */
export interface AgentTeamExternalJoinResult {
  readonly memberId: AgentTeamMemberId
  readonly handle: string
  readonly token: string
  readonly workspaceId: AgentTeamViewRequest['workspaceId']
  readonly workspacePath?: string | undefined
  readonly workspaceIds: readonly string[]
}

export interface AgentTeamExternalApiOptions {
  readonly port: number
  readonly token: string
  readonly bind?: string
}

export class AgentTeamExternalApi {
  private server: Server | undefined = undefined

  constructor(private readonly core: AgentTeamExternalCore, private readonly options: AgentTeamExternalApiOptions) {}

  /** Bind and listen; a bind failure propagates so the Host boot fails fast. */
  async start(): Promise<this> {
    const server = createServer((request, response) => {
      this.handle(request, response).catch(error => {
        this.respond(response, 500, { error: { kind: 'internal', message: errorMessage(error) } })
      })
    })
    const bind = this.options.bind ?? '127.0.0.1'
    await new Promise<void>((resolveListen, rejectListen) => {
      server.once('error', rejectListen)
      server.listen(this.options.port, bind, resolveListen)
    })
    server.on('error', error => { throw new Error(`agent-team external gateway cannot listen: ${errorMessage(error)}`) })
    this.server = server
    return this
  }

  /** The resolved listen port once bound (an ephemeral port resolves at listen time). */
  get boundPort(): number | undefined {
    const address = this.server?.address()
    return typeof address === 'object' && address !== null ? address.port : undefined
  }

  /** The resolved bind address once listening (`0.0.0.0` for an all-interfaces bind). */
  get boundAddress(): string | undefined {
    const address = this.server?.address()
    return typeof address === 'object' && address !== null ? address.address : undefined
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = undefined
    if (server === undefined) return
    await new Promise<void>((resolve, reject) => server.close(error => error === undefined ? resolve() : reject(error)))
  }

  /** The per-Member credential: stateless, so it survives restarts without a token store. */
  private memberToken(memberId: AgentTeamMemberId): string {
    return createHmac('sha256', this.options.token).update(memberId).digest('hex')
  }

  /** One external operation id, namespaced per Member; `clientRequestId` makes a retried send land once. */
  private requestId(memberId: AgentTeamMemberId, clientRequestId: unknown): AgentTeamRequestId {
    if (clientRequestId === undefined) return `agent-team:http:${memberId}:${randomUUID()}` as AgentTeamRequestId
    if (typeof clientRequestId !== 'string' || /^[\w.-]{1,128}$/.test(clientRequestId) === false) {
      throw new RequestError(400, 'bad-request', 'clientRequestId must be 1-128 characters of [A-Za-z0-9_.-]')
    }
    return `agent-team:http:${memberId}:${clientRequestId}` as AgentTeamRequestId
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://localhost')
    const segments = url.pathname.split('/').filter(part => part !== '')
    try {
      // GET / — the one address an operator hands over: a bootstrap page that
      // names both public client files absolutely.
      if (request.method === 'GET' && url.pathname === '/') return this.serveIndex(request, response)
      // GET /agent-team/workspaces — discovery is boot-authenticated, never member-authenticated.
      if (request.method === 'GET' && url.pathname === '/agent-team/workspaces') {
        this.authorizeBoot(request)
        const result: AgentTeamExternalWorkspaceListResult = { workspaces: this.core.workspacesForExternalClient() }
        return this.respond(response, 200, result)
      }
      // GET /agent-team/client/<file> — the bootstrap downloads; public by design.
      if (request.method === 'GET' && segments[0] === 'agent-team' && segments[1] === 'client' && segments.length === 3) {
        return await this.serveClientFile(segments[2]!, response)
      }
      if (segments[0] !== 'agent-team' || segments[1] === undefined || segments.length < 3) return this.respond(response, 404, { error: { kind: 'not-found', message: 'unknown route' } })
      const workspaceSelector = this.decode(segments[1]!, 'Workspace selector')
      if (request.method === 'POST' && segments[2] === 'members' && segments.length === 3) {
        return await this.join(workspaceSelector, request, response)
      }
      // A background job's script report: authenticated by the one-time job
      // token the Host spawned the child with, never a member credential, so
      // it resolves before member auth. `X-Agent-Team-Job` names the job.
      if (request.method === 'POST' && segments[2] === 'jobs' && segments.length === 5 && segments[4] === 'message') {
        return await this.jobMessage(this.decode(segments[3]!, 'job id'), request, response)
      }
      const memberId = this.authenticate(request)
      const workspaceId = this.resolveWorkspace(workspaceSelector).workspaceId
      if (request.method === 'GET' && segments[2] === 'presence' && segments.length === 3) {
        return this.respond(response, 200, this.core.presenceForMember(memberId, workspaceId))
      }
      if (request.method === 'POST' && segments[2] === 'stop-complete' && segments.length === 3) {
        const body = await this.readJsonBody(request)
        if (typeof body.expectedRequestedAt !== 'string' || Number.isFinite(Date.parse(body.expectedRequestedAt)) === false) {
          throw new RequestError(400, 'bad-request', 'stop-complete requires the expectedRequestedAt from the presence stopState')
        }
        return this.respond(response, 200, await this.core.completeExternalMemberStop(memberId, {
          workspaceId, expectedRequestedAt: body.expectedRequestedAt,
        }))
      }
      if (request.method === 'GET' && segments[2] === 'view' && segments.length === 3) {
        // The directory flags mirror the team_view tool exactly, so an
        // external caller reads the same bounded address book a model reads.
        return this.respond(response, 200, this.core.viewForMember(memberId, { workspaceId, topLevelOnly: true, includeActivities: false, direction: 'before' } as AgentTeamViewRequest))
      }
      if (request.method === 'GET' && segments[2] === 'inbox' && segments.length === 3) {
        const limit = url.searchParams.get('limit')
        return this.respond(response, 200, this.core.inboxForMember(memberId, {
          workspaceId, ...(limit === null ? {} : { limit: this.positiveInt(limit, 'limit') }),
        }))
      }
      if (request.method === 'GET' && segments[2] === 'dms' && segments.length === 3) {
        const after = url.searchParams.get('after')
        const limit = url.searchParams.get('limit')
        // The cursor is a ledger high-water mark: 0 is the valid "from the
        // beginning" start, unlike a page size.
        const afterSequence = after === null ? undefined : this.cursorInt(after, 'after')
        return this.respond(response, 200, this.core.dmsForMember(memberId, {
          workspaceId,
          ...(afterSequence === undefined ? {} : { afterSequence }),
          ...(limit === null ? {} : { limit: this.positiveInt(limit, 'limit') }),
        }))
      }
      if (request.method === 'GET' && segments[2] === 'topics' && segments.length === 3) {
        const cursor = url.searchParams.get('cursor')
        const limit = url.searchParams.get('limit')
        return this.respond(response, 200, this.core.topicsForMember(memberId, {
          ...(cursor === null ? {} : { cursor }),
          ...(limit === null ? {} : { limit: this.topicLimit(limit) }),
        }))
      }
      if (request.method === 'POST' && segments[2] === 'topics' && segments.length === 4) {
        const body = await this.readJsonBody(request)
        const topic = this.topicName(body.topic)
        if (segments[3] === 'subscribe') {
          if (typeof body.description !== 'string') throw new RequestError(400, 'bad-request', 'subscribe requires a description string')
          const description = agentTeamTopicDescriptionSchema.safeParse(body.description)
          if (!description.success) throw new RequestError(400, 'bad-request', description.error.issues[0]?.message ?? 'invalid Topic description')
          return this.respond(response, 200, await this.core.subscribeTopicForMember(memberId, {
            requestId: this.requestId(memberId, body.clientRequestId), topic, description: description.data,
          }))
        }
        if (segments[3] === 'unsubscribe') {
          return this.respond(response, 200, await this.core.unsubscribeTopicForMember(memberId, {
            requestId: this.requestId(memberId, body.clientRequestId), topic,
          }))
        }
        if (segments[3] === 'publish') {
          if (typeof body.body !== 'string') throw new RequestError(400, 'bad-request', 'publish requires a body string')
          const broadcastBody = agentTeamTopicBodySchema.safeParse(body.body)
          if (!broadcastBody.success) throw new RequestError(400, 'bad-request', broadcastBody.error.issues[0]?.message ?? 'invalid Topic body')
          return this.respond(response, 200, await this.core.publishTopicForMember(memberId, {
            requestId: this.requestId(memberId, body.clientRequestId), workspaceId, topic, body: broadcastBody.data,
          }))
        }
      }
      if (request.method === 'GET' && segments[2] === 'topic-events' && segments.length === 3) {
        const after = url.searchParams.get('after')
        const limit = url.searchParams.get('limit')
        return this.respond(response, 200, this.core.pollTopicEventsForMember(memberId, {
          ...(after === null ? {} : { after: this.cursorInt(after, 'after') }),
          ...(limit === null ? {} : { limit: this.topicLimit(limit) }),
        }))
      }
      if (request.method === 'POST' && segments[2] === 'topic-events' && segments.length === 4 && segments[3] === 'ack') {
        const body = await this.readJsonBody(request)
        if (typeof body.throughSequence !== 'number' || !Number.isSafeInteger(body.throughSequence) || body.throughSequence < 0) {
          throw new RequestError(400, 'bad-request', 'throughSequence must be a non-negative safe integer')
        }
        return this.respond(response, 200, await this.core.ackTopicEventsForMember(memberId, {
          requestId: this.requestId(memberId, body.clientRequestId), throughSequence: body.throughSequence,
        }))
      }
      if (request.method === 'POST' && segments[2] === 'threads' && segments.length === 4) {
        const body = await this.readJsonBody(request)
        if (segments[3] === 'read') return this.respond(response, 200, await this.core.readThreadForMember(memberId, this.threadRequest(memberId, workspaceId, body)))
        if (segments[3] === 'history') {
          const beforeSequence = this.optionalPositiveInt(body.beforeSequence, 'beforeSequence')
          const limit = this.optionalPositiveInt(body.limit, 'limit')
          return this.respond(response, 200, this.core.threadHistoryForMember(memberId, {
            ...this.threadRequest(memberId, workspaceId, body),
            ...(beforeSequence === undefined ? {} : { beforeSequence }),
            ...(limit === undefined ? {} : { limit }),
          }))
        }
      }
      if (request.method === 'POST' && segments[2] === 'messages' && segments.length === 3) {
        return await this.sendMessage(memberId, workspaceId, await this.readJsonBody(request), response)
      }
      if (request.method === 'POST' && segments[2] === 'heartbeat' && segments.length === 3) {
        return this.respond(response, 200, await this.core.heartbeatForMember(memberId, this.heartbeatOf(await this.readJsonBody(request))))
      }
      this.respond(response, 404, { error: { kind: 'not-found', message: 'unknown route' } })
    } catch (error) {
      if (error instanceof RequestError) return this.respond(response, error.status, { error: { kind: error.kind, message: error.message } })
      // A thrown Host fence is a refusal the caller can act on; the message
      // carries the recovery route exactly as the tool renders do.
      this.respond(response, 403, { error: { kind: 'refused', message: errorMessage(error) } })
    }
  }

  /** Constant-time credential checks; the member header and bearer must pair. */
  private authenticate(request: IncomingMessage): AgentTeamMemberId {
    const memberId = request.headers['x-agent-team-member']
    const bearer = this.bearerOf(request)
    if (typeof memberId !== 'string' || memberId === '' || bearer === undefined) throw new RequestError(401, 'unauthorized', 'send X-Agent-Team-Member and a Bearer member token')
    const expected = Buffer.from(this.memberToken(memberId as AgentTeamMemberId), 'hex')
    let provided: Buffer
    try {
      provided = Buffer.from(bearer, 'hex')
    } catch {
      throw new RequestError(401, 'unauthorized', 'the member token is not valid hexadecimal')
    }
    if (provided.length !== expected.length || timingSafeEqual(provided, expected) === false) {
      throw new RequestError(401, 'unauthorized', 'the member token does not match this member; join again or ask the operator')
    }
    return memberId as AgentTeamMemberId
  }

  private bearerOf(request: IncomingMessage): string | undefined {
    const header = request.headers.authorization
    if (typeof header !== 'string' || header.startsWith('Bearer ') === false) return undefined
    const token = header.slice('Bearer '.length).trim()
    return token === '' ? undefined : token
  }

  private authorizeBoot(request: IncomingMessage): void {
    const bearer = this.bearerOf(request)
    const expected = Buffer.from(this.options.token)
    if (bearer === undefined || bearer.length !== expected.length || timingSafeEqual(Buffer.from(bearer), expected) === false) {
      throw new RequestError(401, 'unauthorized', 'this route requires the operator boot token as its Bearer credential')
    }
  }

  private resolveWorkspace(selector: string): AgentTeamExternalWorkspace {
    const workspaces = this.core.workspacesForExternalClient()
    const byId = workspaces.filter(workspace => workspace.workspaceId === selector)
    if (byId.length === 1) return byId[0]!
    if (byId.length > 1) throw new RequestError(400, 'ambiguous-workspace', `Workspace id '${selector}' is not unique`)
    const byPath = isAbsolute(selector)
      ? workspaces.filter(workspace => workspace.path !== undefined && normalize(workspace.path) === normalize(selector))
      : []
    if (byPath.length === 1) return byPath[0]!
    if (byPath.length > 1) throw new RequestError(400, 'ambiguous-workspace', `Workspace path '${selector}' is not unique`)
    throw new RequestError(404, 'not-found', `unknown Workspace '${selector}'; list Workspaces with the boot token first`)
  }

  private decode(value: string, label: string): string {
    try {
      return decodeURIComponent(value)
    } catch {
      throw new RequestError(400, 'bad-request', `${label} must be percent-encoded`)
    }
  }

  private async join(workspaceSelector: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
    this.authorizeBoot(request)
    const body = await this.readJsonBody(request)
    const handle = body.handle
    if (typeof handle !== 'string' || handle.trim() === '') throw new RequestError(400, 'bad-request', 'join requires a non-empty handle')
    const workspace = this.resolveWorkspace(workspaceSelector)
    const joinRequest: AgentTeamAddExternalMemberRequest = {
      requestId: `agent-team:http:join:${randomUUID()}` as AgentTeamRequestId,
      workspaceId: workspace.workspaceId,
      handle,
      ...(typeof body.description === 'string' ? { description: body.description } : {}),
      ...(Array.isArray(body.channelRefs) ? { channelRefs: body.channelRefs.filter((ref): ref is string => typeof ref === 'string') as unknown as NonNullable<AgentTeamAddExternalMemberRequest['channelRefs']> } : {}),
    }
    const result = await this.core.addExternalMember(joinRequest)
    this.respond(response, 200, {
      memberId: result.status.member.memberId,
      handle: result.status.member.handle,
      token: this.memberToken(result.status.member.memberId),
      workspaceId: workspace.workspaceId,
      ...(workspace.path === undefined ? {} : { workspacePath: workspace.path }),
      workspaceIds: result.workspaceIds,
    } satisfies AgentTeamExternalJoinResult)
  }

  /**
   * A script's progress report for one background job. The bearer is the job
   * token (not a member credential); the Host validates it against the live
   * job. A body bound keeps a chatty script from flooding the Channel.
   */
  private async jobMessage(jobId: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const bearer = this.bearerOf(request)
    if (bearer === undefined) throw new RequestError(401, 'unauthorized', 'a job report sends its job token as the Bearer credential')
    const body = await this.readJsonBody(request)
    const message = body.body
    if (typeof message !== 'string' || message.trim() === '') throw new RequestError(400, 'bad-request', 'a job report requires a non-empty body')
    if (message.length > 2000) throw new RequestError(400, 'bad-request', 'a job report body must be at most 2000 characters')
    try {
      const result = await this.core.jobMessageForJob(jobId, bearer, message)
      this.respond(response, 200, result)
    } catch (error) {
      // An unknown job or a token mismatch is a client refusal, not a server
      // fault: the script can act on it (the job ended, or the token is wrong).
      throw new RequestError(401, 'unauthorized', errorMessage(error))
    }
  }

  private async sendMessage(memberId: AgentTeamMemberId, workspaceId: AgentTeamViewRequest['workspaceId'], body: Record<string, unknown>, response: ServerResponse): Promise<void> {
    if (body.attachments !== undefined) throw new RequestError(400, 'bad-request', 'attachments are not supported over the gateway yet; share file paths in the body instead')
    const clientRequestId = body.clientRequestId
    if (body.action === 'start') {
      if (typeof body.channelRef !== 'string' || typeof body.body !== 'string' || body.body.trim() === '') {
        throw new RequestError(400, 'bad-request', 'start requires channelRef and a non-empty body')
      }
      const parentTaskRef = typeof body.parentTaskRef === 'string' ? body.parentTaskRef as NonNullable<AgentTeamSendMessageRequest['parentTaskRef']> : undefined
      const request: AgentTeamSendMessageRequest = {
        requestId: this.requestId(memberId, clientRequestId),
        workspaceId,
        channelRef: body.channelRef as NonNullable<AgentTeamSendMessageRequest['channelRef']>,
        body: body.body,
        asTask: body.asTask === true,
        ...(parentTaskRef === undefined ? {} : { parentTaskRef }),
        ...(body.keepContext === true ? { keepContext: true } : {}),
      }
      return this.messageOutcome(await this.core.sendMessageForMember(memberId, request), response)
    }
    if (body.action === 'dm') {
      if (typeof body.memberRef !== 'string' || typeof body.body !== 'string' || body.body.trim() === '') {
        throw new RequestError(400, 'bad-request', 'dm requires memberRef and a non-empty body')
      }
      const request: AgentTeamDmRequest = {
        requestId: this.requestId(memberId, clientRequestId),
        workspaceId,
        recipientMemberId: body.memberRef as NonNullable<AgentTeamDmRequest['recipientMemberId']>,
        body: body.body,
      }
      return this.respond(response, 200, await this.core.dmForMember(memberId, request))
    }
    if (typeof body.body !== 'string' || body.body.trim() === '' || typeof body.baseRevision !== 'number'
      || !Number.isSafeInteger(body.baseRevision) || body.baseRevision < 1) {
      throw new RequestError(400, 'bad-request', 'reply requires a non-empty body and a positive baseRevision from a fully drained read')
    }
    if (typeof body.threadRef !== 'string' && typeof body.taskRef !== 'string') {
      throw new RequestError(400, 'bad-request', 'reply requires threadRef (or taskRef)')
    }
    const request: AgentTeamReplyRequest = {
      requestId: this.requestId(memberId, clientRequestId),
      workspaceId,
      ...(typeof body.threadRef === 'string' ? { threadRef: body.threadRef as NonNullable<AgentTeamReplyRequest['threadRef']> } : {}),
      ...(typeof body.taskRef === 'string' ? { taskRef: body.taskRef as NonNullable<AgentTeamReplyRequest['taskRef']> } : {}),
      ...(body.keepContext === true ? { keepContext: true } : {}),
      body: body.body,
      baseRevision: body.baseRevision,
    }
    return this.messageOutcome(await this.core.replyForMember(memberId, request), response)
  }

  /** A committed send is 200; every ledger rejection keeps its kind on 409. */
  private messageOutcome(result: AgentTeamSendMessageResult | AgentTeamReplyResult, response: ServerResponse): void {
    if (result.kind === 'committed') return this.respond(response, 200, result)
    this.respond(response, 409, result)
  }

  /** Heartbeat payload bounds live here so a bad beat is a 400, not a host error. */
  private heartbeatOf(body: Record<string, unknown>): AgentTeamHeartbeatRequest {
    const note = body.note
    if (note !== undefined && (typeof note !== 'string' || note.length > 1000)) {
      throw new RequestError(400, 'bad-request', 'note must be a string of at most 1000 characters')
    }
    if (body.entries === undefined) return note === undefined ? {} : { note }
    if (Array.isArray(body.entries) === false || body.entries.length > 30) {
      throw new RequestError(400, 'bad-request', 'entries must be an array of at most 30 turns')
    }
    const entries: AgentTeamExternalContextEntry[] = []
    for (const raw of body.entries) {
      if (typeof raw !== 'object' || raw === null) throw new RequestError(400, 'bad-request', 'each entry must be an object with role and text')
      const { role, text } = raw as Record<string, unknown>
      if (typeof role !== 'string' || role.trim() === '' || role.length > 16) throw new RequestError(400, 'bad-request', 'each entry needs a role of 1-16 characters')
      if (typeof text !== 'string' || text.length > 4000) throw new RequestError(400, 'bad-request', 'each entry text must be a string of at most 4000 characters')
      entries.push({ role, text })
    }
    return { ...(note === undefined ? {} : { note }), entries }
  }

  private threadRequest(memberId: AgentTeamMemberId, workspaceId: AgentTeamViewRequest['workspaceId'], body: Record<string, unknown>): AgentTeamThreadReadRequest {
    if (typeof body.threadRef !== 'string' && typeof body.taskRef !== 'string') {
      throw new RequestError(400, 'bad-request', 'thread routes require threadRef (or taskRef)')
    }
    return {
      requestId: this.requestId(memberId, body.clientRequestId),
      workspaceId,
      ...(typeof body.threadRef === 'string' ? { threadRef: body.threadRef as NonNullable<AgentTeamThreadReadRequest['threadRef']> } : {}),
      ...(typeof body.taskRef === 'string' ? { taskRef: body.taskRef as NonNullable<AgentTeamThreadReadRequest['taskRef']> } : {}),
    }
  }

  /**
   * The gateway root: an operator can hand an external harness nothing but the
   * address and port, and this page points it at the skill and the script.
   * Links are absolute, derived from the request's own Host header, so they
   * stay correct behind whatever address the caller actually reached.
   */
  private serveIndex(request: IncomingMessage, response: ServerResponse): void {
    const host = request.headers.host ?? `127.0.0.1:${this.boundPort ?? this.options.port}`
    const base = `http://${host}`
    const body = `# Agent Team external gateway

An Agent Team runs behind this address. An agent outside it joins as a Member
and collaborates over HTTP.

## Bootstrap files

- Skill — ${base}/agent-team/client/SKILL.md
- Client script — ${base}/agent-team/client/agent-team.mjs

Fetch the skill and install it as one of your Agent's skills before collaborating.
Download the client script beside it. Ask the operator for the boot token, then
list Workspaces at ${base}/agent-team/workspaces with that Bearer token. Select
one by canonical Workspace id or absolute Workspace path, join once, and run the
client as a persistent background process so its heartbeat stays active. The
skill documents installation, path-or-id selection, and the background loop.
Use \`topic list\` to discover public cross-Workspace Topics, \`topic sub\` to opt in,
and \`topic pub\` to broadcast; \`watch\` and \`serve\` emit durable Topic events too.

Both files are public. Workspace discovery and join require the operator boot
token; other routes require the paired Member header and Bearer credential.
`
    response.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8' })
    response.end(body)
  }

  private async serveClientFile(name: string, response: ServerResponse): Promise<void> {
    if (name !== 'agent-team.mjs' && name !== 'SKILL.md') {
      return this.respond(response, 404, { error: { kind: 'not-found', message: 'unknown client file' } })
    }
    try {
      const body = await readFile(join(EXTERNAL_CLIENT_DIRECTORY, name))
      response.writeHead(200, { 'content-type': name.endsWith('.md') ? 'text/markdown; charset=utf-8' : 'text/javascript; charset=utf-8' })
      response.end(body)
    } catch {
      this.respond(response, 404, { error: { kind: 'not-found', message: 'client file is not installed with this bundle' } })
    }
  }

  private async readJsonBody(request: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of request) {
      size += (chunk as Buffer).length
      if (size > MAX_BODY_BYTES) throw new RequestError(413, 'payload-too-large', 'the request body exceeds 1 MiB')
      chunks.push(chunk as Buffer)
    }
    const raw = Buffer.concat(chunks).toString('utf8')
    if (raw.trim() === '') return {}
    try {
      const parsed: unknown = JSON.parse(raw)
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new RequestError(400, 'bad-request', 'the request body must be a JSON object')
      return parsed as Record<string, unknown>
    } catch (error) {
      if (error instanceof RequestError) throw error
      throw new RequestError(400, 'bad-request', `the request body is not valid JSON: ${errorMessage(error)}`)
    }
  }

  private topicLimit(value: string): number {
    const limit = this.positiveInt(value, 'limit')
    if (limit > AGENT_TEAM_TOPIC_PAGE_MAX) throw new RequestError(400, 'bad-request', `limit must be at most ${AGENT_TEAM_TOPIC_PAGE_MAX}`)
    return limit
  }

  private topicName(value: unknown): AgentTeamTopicName {
    const parsed = agentTeamTopicNameSchema.safeParse(value)
    if (!parsed.success) throw new RequestError(400, 'bad-request', parsed.error.issues[0]?.message ?? 'invalid Topic name')
    return parsed.data
  }

  private positiveInt(value: string, field: string): number {
    const parsed = Number(value)
    if (!Number.isSafeInteger(parsed) || parsed < 1) throw new RequestError(400, 'bad-request', `${field} must be a positive integer`)
    return parsed
  }

  /** A sequence cursor: a safe non-negative integer, 0 meaning from the beginning. */
  private cursorInt(value: string, field: string): number {
    const parsed = Number(value)
    if (!Number.isSafeInteger(parsed) || parsed < 0) throw new RequestError(400, 'bad-request', `${field} must be a non-negative integer`)
    return parsed
  }

  private optionalPositiveInt(value: unknown, field: string): number | undefined {
    if (value === undefined) return undefined
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new RequestError(400, 'bad-request', `${field} must be a positive integer`)
    return value
  }

  private respond(response: ServerResponse, status: number, body: unknown): void {
    if (response.writableEnded) return
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify(body, undefined, 2))
  }
}

/** A client-visible rejection with its HTTP status decided at the boundary. */
export class RequestError extends Error {
  constructor(readonly status: number, readonly kind: string, message: string) {
    super(message)
    this.name = 'RequestError'
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
