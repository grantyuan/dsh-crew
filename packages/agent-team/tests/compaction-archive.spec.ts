import { describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import {
  COMPACTION_ARCHIVE_DIR_NAME,
  COMPACTION_ARCHIVE_INDEX_FILE,
  archiveCompactedRegion,
  compactionArchiveDirectory,
  renderArchivePointer,
} from '../src/compaction-archive.ts'

/**
 * Compaction must never be the only place a historical fragment exists: every
 * compacted region is archived verbatim beside the Member's memory (or under
 * the shared archive root for a delegated child), and the checkpoint carries a
 * deterministic pointer naming the archive address. These pin the directory
 * contract, the JSONL recall schema, and the pointer text.
 */
describe('compaction archive directory', () => {
  it('archives a Member region beside its private memory directory', () => {
    const directory = compactionArchiveDirectory({
      member: { memberId: 'member-a' as never, privateMemoryPath: '/base/member-a' },
      sessionId: 'session:x',
    })
    expect(directory).toBe(join('/base/member-a', COMPACTION_ARCHIVE_DIR_NAME))
  })

  it('archives a child session under the shared archive root, sanitized', () => {
    // A delegated child has no Member directory: its archive lands under the
    // bundle's shared root with the Session id's identity colons rewritten.
    const directory = compactionArchiveDirectory({ sessionId: 'agent-team:tool:child-1' })
    expect(directory.endsWith(join('agent-team', 'compaction-archive', 'v1', 'agent-team-tool-child-1'))).toBe(true)
  })
})

describe('compaction archive region', () => {
  it('writes one JSON object per message and indexes the file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'crew-archive-'))
    try {
      const messages = [
        createUserMessage({ content: [{ type: 'text', text: 'first turn' }], source: { kind: 'user' } }),
        createUserMessage({ content: [{ type: 'text', text: 'second turn' }], source: { kind: 'user' } }),
      ]
      const archive = await archiveCompactedRegion(join(root, COMPACTION_ARCHIVE_DIR_NAME), messages)
      expect(archive.fragments).toBe(2)
      expect(archive.directory).toBe(join(root, COMPACTION_ARCHIVE_DIR_NAME))
      // The recall contract: one JSON-serializable message per line.
      const lines = (await readFile(archive.file, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
      expect(lines).toHaveLength(2)
      expect(lines[0]?.role).toBe('user')
      expect(lines[0]?.content).toEqual([{ type: 'text', text: 'first turn' }])
      // The index names every archived file for a memory MCP to scan.
      const index = (await readFile(join(archive.directory, COMPACTION_ARCHIVE_INDEX_FILE), 'utf8'))
        .trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
      expect(index).toHaveLength(1)
      expect(index[0]?.file).toBe(archive.file)
      expect(index[0]?.fragments).toBe(2)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('renders a recall pointer naming the archive file and the message count', () => {
    const pointer = renderArchivePointer({
      directory: '/base/member-a/compaction-archive',
      file: '/base/member-a/compaction-archive/2026-12-18T00-00-00.000Z-abcd1234.jsonl',
      fragments: 12,
    })
    expect(pointer).toContain('/base/member-a/compaction-archive/2026-12-18T00-00-00.000Z-abcd1234.jsonl')
    expect(pointer).toContain('12 original message(s)')
    expect(pointer).toContain('index.jsonl')
    expect(pointer).toContain('memory MCP')
  })
})