# Swarm: parallel coding agents on one laptop

**Status:** Phases 0 and 1 done (next: Phase 2). Progress is tracked in
section 10. Replaces a first draft that came from a chat export and described a point-of-sale app
this repository is not.
**Repository:** `hgc2024/henry-hub`, a permanent fork of `daytrdr/vpos` (VPOS, Vue Pixel OS),
detached from upstream. `main` is its main branch.
**Runs on:** one developer laptop, WSL2 distro `henry-swarm` (see [docs/swarm-setup.md](docs/swarm-setup.md)).
**Interface:** a local web dashboard at `http://127.0.0.1:4000`.

---

## 1. Purpose and scope

One person queues coding tasks ("tickets") for this repository. A few OpenCode agents work on them
at once, each in its own git worktree with its own local VPOS stack. The person watches progress,
reviews each result (code diff, test results, before/after screenshots) and merges or discards it
with one click.

**Goals**

- Several agents in parallel without their edits, builds or local servers colliding.
- Every result arrives reviewed by the machine first: it builds, its tests pass, and its UI effect
  is shown in screenshots.
- No terminal work after startup for the everyday loop: queue, watch, review, revise, merge.

**Non-goals**

- More than one user, logins, remote access or hosting. The dashboard binds to `127.0.0.1` only.
- Sandboxing the agents. They run as the laptop user (see section 8).
- Background maintenance agents (docs sync, profiling, seed sync) from the first draft.
- Pushing to GitHub. Merges are local; pushing stays a manual step.

## 2. Decisions

| Topic | Decision |
|---|---|
| Coding agent | [OpenCode](https://opencode.ai) CLI, models through OpenRouter. It reads the repo's `AGENTS.md` files. |
| Coordinator | TypeScript on Node 24, run directly (`node swarm/src/main.ts`), no build step. Erasable syntax only: no enums, namespaces or parameter properties. |
| Code location | `swarm/`, a pnpm workspace package `@gadgets/swarm`, listed in `pnpm-workspace.yaml` beside `scripts`, so it gets the repo's lint, type checks and tests. |
| Branches | Each ticket branches from `swarm/integration` and fast-forwards into it. `swarm/integration` is promoted into `main` by hand (or by the Promote button, section 4.1). |
| Worktrees | One per worker slot (default 3), created once and reused across tickets. No idle pool of 16. |
| Dependencies | A plain `pnpm install --offline` per worktree. pnpm hardlinks from one store; a shared, symlinked `node_modules` would run one worktree's workspace packages in all of them. |
| Local stack per slot | `pnpm run-local --port <3100 + slot> --no-watch`: backend and built frontend on one port, without the UI watchers. Runs as the systemd user service `swarm-slot-<n>`, capped at `SWARM_STACK_MEMORY_MAX`, so it has its own cgroup: a runaway stack is killed alone, stopping it ends every process in it, and its memory is measured exactly. |
| Screenshots | Before/after the ticket, same slot, same pages. No golden reference images to maintain. |
| Live updates | Server-sent events over `node:http`; actions are plain `POST`s. No WebSocket dependency. |
| Dashboard | One static HTML page and an ES module served by the coordinator, no framework or build in v1. |

## 3. Architecture

```text
~/code/henry-hub/                 the checkout on main; the coordinator runs from here
└── swarm/
    ├── .env.example              settings template (copy to .env, which is gitignored)
    ├── src/main.ts               coordinator: HTTP API, SSE, slot pool, git actions
    └── ui/index.html             dashboard

~/code/henry-swarm/               SWARM_WORKSPACE, outside the repository
├── slots/
│   ├── slot-1/                   git worktree, own node_modules and .wrangler state, port 3101
│   ├── slot-2/                   port 3102
│   └── slot-3/                   port 3103
└── state/
    ├── board.json                tickets and slots (coordinator is the only writer)
    └── reviews/<ticket-id>/      agent.log, gate.log, changes.patch, before-*.png, after-*.png, diff-*.png
```

Worktrees and state live outside the repository so the repo's lint, Vitest and Vite globs never
see them, and resetting a slot can never touch coordinator state.

### Components

1. **Slot manager.** Creates the slot worktrees and keeps each one ready: on a clean detached
   checkout of `swarm/integration`, dependencies installed (re-run `pnpm install --offline
   --frozen-lockfile` when `pnpm-lock.yaml` changed), local stack startable on its port. Each
   slot's `.wrangler` state persists across tickets, keeping its test account; a Reset Data action
   (`pnpm swarm slots reset-data <n>`, with the stack stopped)
   deletes it.
2. **Coordinator.** One Node process. Holds the ticket queue and a worker pool whose size is the
   concurrency setting (1 to the slot count), changeable while running: lowering it lets running
   tickets finish and starts no new ones. Writes `board.json` atomically (temp file and rename)
   after every change, and reloads it on start; a ticket found `running` at startup becomes
   `failed` with a "coordinator restarted" note.
3. **Agent runner.** Runs OpenCode headless in the slot worktree with the ticket prompt, the
   relevant review feedback and the gate output from the previous attempt. Phase 2 picks between
   `opencode run` and `opencode serve` (its HTTP API) after trying both; whichever streams output
   and resumes a session for revisions wins.
4. **Gate.** Decides whether an attempt passed. From the files changed since the ticket's base
   commit it runs: `pnpm run lint:check`; for each changed package under `packages/`, `pnpm exec vp
   run -F <package> build` and `pnpm --filter <package> test:run`; `pnpm run types:scripts` if
   `scripts/` changed. All must exit 0.
5. **Screenshotter.** One Chromium, launched by the coordinator with Playwright, a fresh browser
   context per capture. Signs in to the slot's local instance as the slot's test account and
   captures each page the ticket names. Masks volatile regions (timestamps, avatars) and computes
   a `pixelmatch` diff of before against after.

## 4. Ticket lifecycle

```text
queued ──► running ──► review ──► merged
             │  ▲         │
             │  └─revise──┤
             ▼            ▼
           failed ──► discarded
```

When a slot is free, the oldest queued ticket claims it and runs these stages:

1. **Prepare.** Create branch `swarm/t-<n>` at the tip of `swarm/integration` in the slot. Record
   the base commit.
2. **Before.** If the ticket names pages, start the slot's stack and capture `before-*.png`.
3. **Agent.** Run OpenCode. Its output streams to `agent.log` and the dashboard.
4. **Gate.** Run the gate. On failure, if attempts remain (`SWARM_MAX_ATTEMPTS`), go back to stage 3
   with the gate output appended to the prompt; otherwise mark the ticket `failed`.
5. **After.** If the ticket names pages, rebuild and restart the stack and capture `after-*.png`
   and the diffs.
6. **Review.** Commit the agent's work on the ticket branch through the repo's pre-commit hook
   (`lefthook.yml`: secret scan and lint; a refused commit goes back to stage 3 like a failed
   gate, and is never retried with `--no-verify`), write `changes.patch`, mark the
   ticket `review` and free the slot's worker (the slot itself stays held by the ticket until it is
   merged or discarded, so revisions resume in place).

Screenshots inform review; they do not gate it, since many tickets mean to change the UI. A
ticket also fails on `SWARM_TICKET_TIMEOUT_MINUTES` or if OpenCode exits with an error.

Slots held by tickets awaiting review do not take new work. With every slot held, new tickets
wait in the queue, and the dashboard says why.

### 4.1 Review actions

- **Approve & Merge.** Rebase the ticket branch onto `swarm/integration`; if the rebase moved it,
  rerun the gate first. Then fast-forward `swarm/integration` without checking it out
  (`git fetch . swarm/t-<n>:swarm/integration`, which refuses anything but a fast-forward). Mark
  `merged`, reset the slot.
- **Rebase.** Rebase onto the current `swarm/integration` and rerun the gate and the after
  screenshots. A conflicting rebase is aborted and reported; the person then requests a revision
  ("rebase onto integration and resolve the conflicts") or discards.
- **Request Revision.** Takes feedback text, then reruns stages 3 to 6 in the same slot, resuming
  the agent's session.
- **Discard.** Mark `discarded`, delete the ticket branch, reset the slot.

**Resetting a slot:** `git switch --detach swarm/integration && git clean -fd` (ignored files such
as `node_modules` and `.wrangler` stay), then stop its stack.

**Promote** (toolbar): fast-forwards `main` to `swarm/integration` in the main checkout, only
if that checkout is clean and on `main`. The coordinator then asks to be restarted, since
its own code may have changed.

## 5. Dashboard (`http://127.0.0.1:4000`)

**Toolbar:** `+ New Ticket`, the concurrency slider (1 to slot count), slot status (free, running,
held for review, stack up/down), Promote.

**New Ticket:** title, prompt, and optional pages to screenshot, chosen from the Workshop's routes:
`/`, `/workspaces`, `/workspace/<id>`, `/blueprints`, `/gatekeepers`, `/context`, `/explore`,
`/outputs`, `/unread`, `/profile`, `/admin`.

**Board:** four columns.

1. **Queued:** waiting for a slot.
2. **Running:** slot, stage, attempt, elapsed time, View Logs.
3. **Review:** passed tickets, and failed ones with a red badge and the reason.
4. **Done:** merged and discarded, newest first.

**Review drawer** (click a card in Review):

- Before/after slider per page, with the pixel diff overlaid in magenta and the diff ratio shown.
- The unified diff against the base commit, collapsible by file.
- The gate's commands with exit codes, expandable to their output.
- The agent log.
- The four actions of section 4.1.

## 6. State (`state/board.json`)

```json
{
  "config": { "slots": 3, "max_workers": 2, "integration_branch": "swarm/integration" },
  "slots": [
    { "id": 1, "path": "/home/me/code/henry-swarm/slots/slot-1", "port": 3101, "ticket": "T-012" }
  ],
  "tickets": [
    {
      "id": "T-012",
      "title": "Show WIP limit warnings on Board columns",
      "prompt": "...",
      "pages": ["/workspaces"],
      "status": "review",
      "stage": null,
      "slot": 1,
      "branch": "swarm/t-012",
      "base_commit": "1bc7e7d3",
      "attempts": 2,
      "feedback": [],
      "gate": { "passed": true, "commands": [{ "cmd": "pnpm run lint:check", "exit": 0 }] },
      "visual": { "pages": [{ "page": "/workspaces", "diff_ratio": 0.0012 }] },
      "failure": null,
      "created_at": "2026-12-12T09:00:00Z",
      "updated_at": "2026-12-12T09:21:40Z"
    }
  ]
}
```

`status` is one of `queued`, `running`, `review`, `failed`, `merged`, `discarded`. `stage` is one of
`prepare`, `before`, `agent`, `gate`, `after` while running, otherwise `null`. Artifacts sit at
fixed paths under `state/reviews/<id>/`, so they are not listed in the ticket.

## 7. Configuration

`swarm/.env`, from [swarm/.env.example](swarm/.env.example). Values already in the shell win, as
with the repo's `.dev.vars`.

## 8. Safety and spend

- **Agents are not sandboxed.** OpenCode runs as the laptop user with shell access, so it could
  read files outside its worktree. Point it only at this repository.
- **Agents never push.** OpenCode's process gets no GitHub token, a git environment with the
  credential helper cleared, and an OpenCode permission rule denying `git push`. This prevents
  accidents, not a determined agent. Only the coordinator changes `swarm/integration`, and only on
  a click.
- **Secrets stay where they are used.** `OPENROUTER_API_KEY` goes to OpenCode and the vision check
  only; the slots' local stacks get neither it nor the coordinator's environment.
- **Spend has three limits:** the OpenRouter key's own credit limit (set it in OpenRouter's
  dashboard, on a key used for nothing else), `SWARM_MAX_ATTEMPTS`, and
  `SWARM_TICKET_TIMEOUT_MINUTES`.
- **Memory.** WSL is capped at 16 GB. Each running slot is a full local stack plus a build. A
  slot's stack, without the UI watchers, settles at about 2.7 GB and peaks near 4.8 GB while
  starting; three ran at once with 5.3 GB still free (section 10, Phase 1 findings). Builds and
  agents come on top, so `SWARM_MAX_WORKERS` defaults to 2, and each stack is capped at
  `SWARM_STACK_MEMORY_MAX` (6 GB).

## 9. Setup

Prerequisites are in [docs/swarm-setup.md](docs/swarm-setup.md). Then, from the main checkout:

```bash
pnpm install --frozen-lockfile
pnpm --filter @gadgets/swarm exec playwright install --with-deps chromium
cp swarm/.env.example swarm/.env      # then add OPENROUTER_API_KEY and CFOS_API_PASSWORD
pnpm swarm slots update               # creates swarm/integration from main if missing, and the slots
pnpm swarm                            # creates missing slots, then serves the dashboard
```

## 10. Milestones

| Phase | Deliverable | Done when | Status |
|---|---|---|---|
| **0. Baseline** | None | `pnpm run-local` serves the main checkout on :8787 and an account can be created. | Done |
| **1. Slots** | `swarm/` package (`pnpm swarm config`); `pnpm swarm slots` creates, updates and resets slot worktrees (`slots`, `slots update`, `slots reset`) and starts and stops their stacks (`slots start`, `slots stop`, `slots reset-data`) | Creating slots twice changes nothing the second time. Two slots serve at once on their ports with no port clash (Wrangler's inspector port included). Peak memory of one and of two running stacks is recorded in docs/swarm-setup.md, and `SWARM_MAX_WORKERS`' default follows from it. | Done |
| **2. One agent** | `pnpm swarm run "<prompt>"`: one ticket in slot 1, from the terminal | OpenCode edits headless with no permission prompts, cannot push, and resumes its session for a revision. The gate runs and reports. The ticket branch and `changes.patch` exist. | Next |
| **3. Coordinator** | Queue, worker pool, `board.json`, HTTP API, SSE, the review actions | Unit tests cover concurrent claims, changing the pool size mid-run, restart recovery, and a merge refused because it is not a fast-forward. | Not started |
| **4. Screenshots** | Before/after/diff per named page | The same unchanged page captured twice diffs below 0.5 %. | Not started |
| **5. Dashboard** | `swarm/ui/` | A ticket goes from New Ticket to merged into `swarm/integration` with no terminal use. | Not started |
| **6. Extras** | Optional vision check (a review-drawer button that sends the after screenshots and the ticket to `SWARM_VLM_MODEL`), Promote | Each works from the dashboard. | Not started |

Done before Phase 0: this spec and `swarm/.env.example`; the WSL distro and toolchain
(docs/swarm-setup.md); a lefthook pre-commit hook (`lefthook.yml`) that scans staged changes for
secrets with gitleaks (`.gitleaks.toml`) and lints staged files.

### Phase 0 findings (2026-12-12)

- `pnpm run-local` served :8787 five minutes after starting, with an empty Vite+ cache; `pnpm cf-os
  api create-account` then took a second.
- Settled, the stack held about 8.5 GB of resident memory: about 4 GB in 21 esbuild services, 1.7
  GB in four `vite build --watch` processes, 2 GB in other Node processes (Wrangler and the
  watchers' wrappers), and 0.7 GB in workerd itself. Vite+ also reported an 11.7 GiB cgroup limit
  for processes started from the agent's session, below WSL's 16 GB.
- So Phase 1 needs a lighter stack per slot. A slot has no use for rebuild-on-change watchers,
  because the coordinator rebuilds before the after screenshots anyway, so the likely fix is a
  no-watch option for `scripts/run-dev-server.ts`, measured before `SWARM_MAX_WORKERS`' default is
  set.
- No inspector port clash: a second `wrangler dev` beside the running stack moved its inspector
  from 9229 to 9230 by itself.
- Stopping: SIGINT to the `run-local.ts` process left the stack running after 30 s; SIGINT to its
  `run-dev-server.ts` child stopped everything within seconds. The slot manager should start each
  stack in its own process group and signal the group.

### Phase 1 slot worktrees (2026-12-12)

- `pnpm swarm slots update` created `swarm/integration` from `main` and three slots in 23 s, each
  install included; run again, it changed nothing and took half a second. Each further slot adds
  about 175 MB, since pnpm hardlinks packages from the store.
- A slot's install marker records the SHA-256 of the `pnpm-lock.yaml` it was installed for, so
  `slots update` reinstalls only when the lockfile changed. It lives in the worktree's own git
  directory (`.git/worktrees/slot-<n>/swarm-install-stamp`), where `git clean` never reaches it.
- `slots update` leaves alone a slot on a branch (held by a ticket), a slot with uncommitted or
  untracked changes, and a directory that is not a worktree of this repository, and exits 1 to
  say so. `slots reset` refuses the first two without `--force`, and never deletes a ticket's
  branch.
- Each slot's `pnpm install` reruns lefthook's postinstall, which rewrites the shared pre-commit
  hook in `.git/hooks` with the same content: harmless, and it keeps the hook in every slot.

### Phase 1 local stacks (2026-12-12)

| Measurement | Result |
|---|---|
| One slot stack (`--no-watch`), start to answering | ~47 s |
| One stack's memory, settled / peak while starting | ~2.7 GB / 4.8 GB (cgroup `memory.current` / `memory.peak`; includes page cache) |
| Two stacks at once | Both served; inspectors on 9229 and 9230; lowest free memory 7.5 GB |
| Three stacks at once | All three served; lowest free memory 5.3 GB |
| `pnpm swarm slots stop all`, three stacks | 0.7 s; no process or port left |

- Dropping the UI watchers cut a stack from about 8.5 GB to 2.7 GB. Everything else in the stack is
  unchanged; edits to a gatekeeper's configurator or app UI just need a stack restart.
- Each stack's local data is its own: an account created in slot 1 does not exist in slot 2.
- Starting the stack generates only ignored files, so a slot stays clean.
- Processes started from a T3 Code session share that session's cgroup, capped at 11.7 GiB and
  throttled above 9.6 GiB. Stacks started with `systemd-run --user` leave it, which is one reason
  stacks run as systemd services.
- `SWARM_MAX_WORKERS` stays at 2 by default: three stacks fit, but each running ticket also runs
  OpenCode and gate builds (the full `pnpm lint` peaked at 1.9 GB). Phase 3 should stop a slot's
  stack once its after-screenshots are taken, so slots waiting for review hold no memory.
- Start stacks one at a time: each Wrangler picks its inspector port when it starts, and two
  starting together could race for the same one.
