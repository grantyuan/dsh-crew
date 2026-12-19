/**
 * The compaction originals archive.
 *
 * Every compaction shadows a span of the conversation surface; this module
 * persists the shadowed originals to disk so no historical fragment is ever
 * lost to compaction. The archive is a stable, machine-readable recall
 * contract: one JSONL file per compaction (one message per line) plus a
 * file-level index, placed where an external memory MCP — or a direct file
 * read — can find and index it.
 * @module @grantyuan/dsh-crew/compaction-archive
 */
import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import type { Message } from '@deepseek-ai/dsh-llm'
import { memberMemoryDirectoryPath } from './member-runtime.ts'
import type { AgentTeamAgentMember } from './types.ts'

/** Directory name holding one archive root's compaction files, under a Member's private directory or the shared root. */
export const COMPACTION_ARCHIVE_DIR_NAME = 'compaction-archive'

/** The file-level index inside one archive directory: one JSON object per compaction file. */
export const COMPACTION_ARCHIVE_INDEX_FILE = 'index.jsonl'

/** One archived compaction region: its directory, its JSONL file, and its fragment count. */
export interface CompactionArchiveRegion {
  /** The archive directory the file lives in. */
  readonly directory: string
  /** Absolute path of the JSONL file holding this compaction's originals. */
  readonly file: string
  /** How many original messages the file holds. */
  readonly fragments: number
}

/**
 * Resolve one agent's archive directory: a Member archives beside its private
 * memory (with memory.md, notes/, and skills/), while a delegated child —
 * which has no Member directory — archives under the bundle's shared archive
 * root with its sanitized Session id as the directory name.
 */
export function compactionArchiveDirectory(input: {
  readonly member?: Pick<AgentTeamAgentMember, 'memberId' | 'privateMemoryPath'> | undefined
  readonly sessionId: string
}): string {
  if (input.member !== undefined) {
    return join(memberMemoryDirectoryPath(input.member), COMPACTION_ARCHIVE_DIR_NAME)
  }
  return join(
    dshHomePath('agent-team', 'compaction-archive', 'v1'),
    input.sessionId.replaceAll(':', '-'),
  )
}

/**
 * Archive one compacted region: write its messages verbatim as JSONL (one
 * message per line — the stable recall contract), then append the file to the
 * directory's index. Callers decide how an archive failure degrades the
 * compaction; this function reports the written region on success.
 */
export async function archiveCompactedRegion(
  directory: string,
  messages: readonly Message[],
  createdAt: Date = new Date(),
): Promise<CompactionArchiveRegion> {
  await mkdir(directory, { recursive: true })
  const file = join(
    directory,
    `${createdAt.toISOString().replaceAll(':', '-')}-${randomUUID().slice(0, 8)}.jsonl`,
  )
  const lines = messages.map(message => JSON.stringify({
    id: message.id,
    role: message.role,
    source: message.source,
    content: message.content,
  }))
  await writeFile(file, `${lines.join('\n')}\n`)
  await appendFile(
    join(directory, COMPACTION_ARCHIVE_INDEX_FILE),
    `${JSON.stringify({ file, fragments: messages.length, createdAt: createdAt.toISOString() })}\n`,
  )
  return { directory, file, fragments: messages.length }
}

/**
 * The deterministic checkpoint pointer: the archive address is injected into
 * the context itself, so recall never depends on the summarizing model having
 * written it. One line naming the file, the index, and the recall routes.
 */
export function renderArchivePointer(archive: CompactionArchiveRegion): string {
  return '[compaction-archive] This checkpoint replaced '
    + `${archive.fragments} original message(s) with the summary above. `
    + `The originals are archived verbatim at ${archive.file} `
    + `(JSONL, one message per line; index: ${join(archive.directory, COMPACTION_ARCHIVE_INDEX_FILE)}). `
    + 'To recall the exact historical conversation, read that archive directly, '
    + 'or through a configured memory MCP when one is available.'
}