# Subagent settlement feedback

Continuation entry for the subagent-tracking work item. One short note; current behavior lives in `packages/agent-team/src/subagent-watch.ts`, its wiring in `packages/agent-team/src/index.ts`, and its tests in `packages/agent-team/tests/subagent-watch.spec.ts`.

## Status

**Complete (this session).** Implemented, tested (14/14 green), wired into the Host, and documented. Not yet archived.

## Last checked

2026-12-13.

## What this work delivers

A Member that launches a `subagent` now gets feedback on **every** end of that subagent, not just the clean case, plus one automatic recovery nudge when the end is abnormal.

- **Tracking:** every `subagent` run a Member starts is watched from `subagent/start` to `subagent/end`.
- **Feedback on any end:** the launching Member — the root of the subagent tree, resolved by walking the parent chain up to the first Member Session — receives one Team Assistant settlement notice in its own Channel through the ordinary Inbox path.
- **Normal vs abnormal:** a `completed` end reads as the subagent having finished its task; every other stop reason (`aborted`, `max-tokens`, `error`, `refusal`) reads as an abnormal end.
- **One-shot continue:** an abnormal end additionally earns exactly one bounded continue prompt — the Host resumes the subagent through the subagent runtime with a single continue instruction, so it picks its work back up and reports the result to the launching Member.
- **Settle-once:** settlement and continue latch per run; a repeated end never re-notifies. A run whose tree no Member owns, or whose Member left the roster, logs once instead of notifying.

## Design decisions (confirmed with the Human)

- **Feedback recipient = the Member that launched the subagent** (the root of the subagent tree), not the designated leader. The launcher gets direct feedback because it owns the delegation.
- **Continue mechanism = resume the subagent itself** with a "continue" prompt through the subagent runtime, rather than re-dispatching a fresh subagent or nudging the Member. An ended subagent session is resumable (cold-resume via the runtime's prompt path).
- **Abnormal-vs-normal judgment = whether the subagent reported back cleanly:** `completed` = normal (feedback notice only); every other stop reason = abnormal (feedback + one continue nudge).

## Current frontier

Nothing in flight. The feature is complete and committed; the remaining move is archiving this work item once the Human confirms acceptance.

## Completion conditions

- [x] Subagent lifecycle tracked from start to settlement for every Member-launched run.
- [x] Launching Member notified on every end (normal and abnormal) through the ordinary Inbox/Channel path.
- [x] Abnormal ends earn exactly one bounded continue prompt that resumes the subagent.
- [x] Settle-once latch per run; unowned/roster-left runs log once instead of notifying.
- [x] Unit tests cover the episode policy, text generators, failure/latch behavior, and dispose.
- [x] Host wiring (listeners, ownership walk, notify, continue, forget, dispose) verified by typecheck, lint, and the full suite.
- [x] Maintained docs (bilingual) and CHANGELOG updated.

## Formal-doc exit

Durable conclusions already live in the maintained docs:
- `docs/architecture/host-authority.md` + `.zh.md` — the subagent settlement feedback bullets (Host authority: lifecycle + notification).
- `CHANGELOG.md` — the user-visible behavior under `[Unreleased]`.

On archive, move this directory to `.scratch/archive/YYYY-MM/subagent-settlement-feedback/` and drop the process material that has no provenance value.
