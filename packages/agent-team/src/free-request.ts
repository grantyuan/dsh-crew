/**
 * The fixed prose of the Host's free-approval notices. Calling for `free` is
 * no longer a plain status change: the Member's request waits for the Human's
 * or the Leader's decision, and these builders state that routing in the same
 * voice as the task-queue family — addressed @handle, one durable text per
 * event. They are pure text: the Host wiring that posts them lives elsewhere.
 */

/** The request wake, addressed to the approvers: the Member awaits a decision. */
export function freeRequestNotice(handle: string): string {
  return `@${handle} Free request: ${handle} asked to be marked free and is waiting for the Human or the Team Leader to decide it.`
}

/** The decision wake: granted marks the Member free; denied tells it to continue working. */
export function freeDecisionNotice(handle: string, decision: 'granted' | 'denied'): string {
  return decision === 'granted'
    ? `@${handle} Free decision: the free request was approved — ${handle} is free until called back.`
    : `@${handle} Free decision: the free request was denied — ${handle} should continue working.`
}
