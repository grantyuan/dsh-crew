import { describe, expect, it } from 'vitest'
import { freeDecisionNotice, freeRequestNotice } from '../src/free-request.ts'

describe('free-approval notice prose', () => {
  it('renders the request wake addressed to the approvers', () => {
    const text = freeRequestNotice('builder')
    expect(text).toContain('@builder Free request:')
    expect(text).toContain('asked to be marked free')
    expect(text).toContain('waiting for the Human or the Team Leader to decide it')
  })

  it('renders the granted decision wake', () => {
    const text = freeDecisionNotice('builder', 'granted')
    expect(text).toContain('@builder Free decision: the free request was approved')
    expect(text).toContain('free until called back')
  })

  it('renders the denied decision wake telling the Member to continue working', () => {
    const text = freeDecisionNotice('builder', 'denied')
    expect(text).toContain('@builder Free decision: the free request was denied')
    expect(text).toContain('continue working')
  })
})
