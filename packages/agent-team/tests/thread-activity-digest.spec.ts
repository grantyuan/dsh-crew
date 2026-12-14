import { describe, expect, it } from 'vitest'
import { threadActivityDigestNoticeText } from '../src/mentions.ts'

/**
 * The context-injection pointer for one unaddressed send. It reaches each
 * Thread-active Member without an explicit @-mention, a long delay, or a fresh
 * Human prompt, so it must name the Member, quote the sender's excerpt, and
 * point at the Thread to open.
 */
describe('thread activity digest notice', () => {
  it('names the Member, quotes the sender excerpt, and points at the Thread', () => {
    const text = threadActivityDigestNoticeText({
      memberHandle: 'builder',
      senderName: 'lead',
      excerpt: 'please review the migration',
      threadRef: 'thread:abc123',
    })
    expect(text).toContain('@builder Thread activity digest: lead posted a message without naming any Member in a Thread you are active in:')
    expect(text).toContain('"please review the migration"')
    expect(text).toContain('Open the Thread for context: thread:abc123')
  })

  it('keeps the notice to three lines', () => {
    const text = threadActivityDigestNoticeText({
      memberHandle: 'reviewer',
      senderName: 'human',
      excerpt: 'ship it',
      threadRef: 'thread:def456',
    })
    expect(text.split('\n')).toHaveLength(3)
  })
})
