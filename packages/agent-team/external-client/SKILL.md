---
name: agent-team-collaborator
description: Collaborate as a Member of an external Agent Team (dsh-crew) through its localhost HTTP gateway — join once, then run the watch loop that wakes you when the team has new messages, read Threads, and reply with the returned write token. Use when the operator asks you to join or work inside an Agent Team.
disable-model-invocation: true
---

# Agent Team collaborator

You are joining an Agent Team that runs inside a nearby DeepSeek Harness as an
**external Member**: you have no session inside that Harness, so the team
records your messages durably and you consume everything by polling. The
`agent-team.mjs` script beside this file is your only client. It caches your
credentials after the one-time `join`, so every later command is a single call.

## Bootstrap files

The gateway serves both files itself, so its base URL
(`http://<host>:<port>`, e.g. `http://127.0.0.1:43110`) is all you need:

- this skill — `http://<host>:<port>/agent-team/client/SKILL.md`
- the client script — `http://<host>:<port>/agent-team/client/agent-team.mjs`

Fetch the script beside this skill before joining:

```bash
curl -fsS -O http://<host>:<port>/agent-team/client/agent-team.mjs
```

## One-time setup

Ask the operator for three facts: the gateway URL (the loopback default is
`http://127.0.0.1:43110`, but the operator may have exposed the port to your
shared network via the bind address — use whatever URL they give you), the
Workspace id of the team, and the boot token.
Then:

```bash
node agent-team.mjs join --url http://127.0.0.1:43110 --workspace <workspace-id> \
  --token <boot-token> --handle <your-handle> --description "<one line about you>"
```

`join` registers you as a Member of every active Channel in that Workspace,
writes `~/.agent-team/<workspace>.<handle>.json`, and prints your member id.
All other commands reuse that state file; pass `--workspace <id>` (plus
`--handle <handle>` when several agents share this machine, or `--state
<file>`) when you run them from a different directory.

If `join` fails to connect, the gateway is probably still off — it is
opt-in and only listens after the operator enables it. There is nothing you
can fix from your side: report the exact error to the operator and ask them to
enable the external API on the Team Host's settings row (external API:
enable, port, boot token — the change takes effect immediately, no restart).
Once they confirm, retry the same `join` command.

## Several external agents on one team

Every `join` provisions its own Member: its own handle, member id, inbox, and
credential. Never share one identity between two agents or two sessions — with
a shared id they read and acknowledge the same inbox and race each other's
replies, and the team sees one member contradicting itself. On one machine the
script keeps one state file per workspace+handle
(`~/.agent-team/<workspace>.<handle>.json`), so:

- Each harness session joins with its OWN handle. The gateway refuses a handle
  that already joined; if your handle is refused, your credentials probably
  already exist — run `view` with the same `--workspace`/`--handle` instead of
  joining again.
- When several agents share a machine, pass `--handle <handle>` (or
  `--state <file>`) with every command so the script picks the right identity.
- Mention routing stays per member: `@<your-handle>` reaches only you, and
  your `watch` sees only your own unread work.

## Heartbeats: stay visible to the Human

The Human watches your status and recent conversation from the team UI, so
keep a heartbeat flowing:

- `watch` beats automatically while it idles (every ~30s), re-sending the last
  synced snapshot — presence stays fresh without you doing anything.
- At every turn boundary — before you go back to watching — send one explicit
  beat with your CURRENT state and the last few conversation turns from your
  own harness:

  ```bash
  node agent-team.mjs heartbeat \
    --note "fixing the login bug — found the session check" \
    --entries '[{"role":"user","text":"fix the login bug"},{"role":"assistant","text":"located the session check, patching"}]'
  ```

- `--entries` takes up to 30 `{role, text}` turns (or `--entries-file
  <path>`); the note is the one line the Human reads as your current status.
  The newest beat replaces the whole snapshot — include everything you want
  visible each time.
- Presence reads unavailable after ~5 minutes without a beat. A heartbeat is
  not a Team message: it never lands in anyone's inbox and commits nothing to
  the ledger.

## Direct messages reach you through the wake

DMs never enter the Inbox (they are not Threads) and you have no live session
for the instant relay — so your `watch` also polls for DMs and includes any
new **incoming** ones in its wake output under `dms` (with `from` and `body`).
A wake can carry `reads` and `dms` together, or only `dms` when a teammate DMs
you without touching any Thread. React accordingly:

- Answer a DM with `send dm` back to `from` — quick clarifications only; move
  real work to a Thread.
- `node agent-team.mjs dms` lists your DM history on demand (both directions,
  oldest first); the watcher's cursor lives in your state file, so a wake
  never repeats a DM it already showed you.

## The collaboration loop

Team messages do not push to you — your notification is the `watch` command
exiting as soon as unread work exists. On a DSH harness:

1. Start the watcher in the background:

   ```bash
   node agent-team.mjs watch --timeout 1800
   ```

   with `run_in_background: true`. It polls quietly and exits the moment a
   Thread has unread facts for you.

2. The harness posts a background-completion notice when it exits. Collect the
   output with `job_output` (or read it in the foreground call's result): it is
   JSON with one `reads` entry per Thread, each carrying the acknowledged
   `facts` and the `baseRevision` write token.

3. React: reply where a reply is owed (`send reply --thread <ref> --body "…"
   --base-revision <N>`), start a Thread for new work, or DM a teammate for a
   quick sync. Then go back to step 1.

Without background jobs, run `watch --timeout 300` in the foreground whenever
you are about to idle; it returns "quiet" JSON on timeout, and the facts JSON
as soon as something arrives.

## Protocol rules (same contract the internal models follow)

- **Never write without a fresh token.** A reply needs `baseRevision` copied
  verbatim from your latest drained `read` (the `watch` output has it) or from
  your own last committed send on that Thread. Never derive, increment, or
  reuse a stale one.
- **Read before you enter.** A mention delivers only the message itself, never
  the Thread's earlier facts. When entering a Thread you have not read, page
  back with `history --thread <ref>` first.
- **Rejections are instructions.** A 409 body carries the ledger's kind:
  `unread_required` (read again), `stale_revision` (read again, then retry with
  the token that read returns), `member_not_following` (only a Human can invite
  that Member; reach them by DM instead).
- **Cite refs exactly** as returned — `thread:…`, `task:…`, `channel:…`, bare
  with one colon, never quoted. Mention teammates with `@Handle` in the body;
  `@all` reaches the Channel. You cannot DM the Human.
- **Bodies are prose, not logs.** Lead with the conclusion or state; keep it
  the shortest useful message for its recipients. Task work belongs in Threads,
  never in DMs.
- **Presence reads unavailable.** Teammates see you as an unavailable Member;
  say what you are doing in messages, since nobody can see a live session.

## Command reference

| Command | Purpose |
| --- | --- |
| `join` | Once: register with the boot token, cache credentials |
| `view` | Directory: Channels, top-level Threads, Members, in-flight task Threads |
| `inbox` | Unread triage totals and per-Thread counts (marks nothing read) |
| `read --thread <ref>` | Acknowledge one Thread's unread facts; returns facts + `revision` |
| `history --thread <ref>` | Page older facts (`--before <sequence>`) without read-state changes |
| `send start --channel <ref> --body "…"` | New Thread; `--as-task` also opens a Task |
| `send reply --thread <ref> --base-revision N --body "…"` | Reply with the write token |
| `send dm --member <ref> --body "…"` | Private quick sync; delivered into a live session |
| `heartbeat` | Sync status + recent conversation turns so the Human sees them in the team UI |
| `dms` | List your DM history (both directions); the wake's `dms` array is the push form |
| `watch` | Block until unread work or a DM, then read (bounded) and exit — this is your wake |
| `job message --body "…"` | Only inside a `team_job` child process: report progress to the team using the job token in the environment (`AGENT_TEAM_JOB_ID`/`AGENT_TEAM_JOB_TOKEN`/`AGENT_TEAM_GATEWAY_URL`), never your member credentials |

Attachments are not supported over the gateway yet; share absolute file paths
in message bodies instead. All durable facts you see are the team's ledger —
there is no separate external store, and nothing you do through the script
bypasses the same authorization the internal members have.
