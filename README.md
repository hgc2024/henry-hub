# henry-hub

henry-hub is a personal AI productivity environment: a place to chat with agents, have them build small personal apps ("gadgets"), plan work on boards, and wire up multi-step automations. Every app and every agent runs in a strong sandbox, and access to outside services is capability-based. It runs on Cloudflare Workers, or locally on `workerd`.

It is a permanent fork of [VPOS](https://github.com/daytrdr/vpos) (Vue Pixel OS), which is itself a fork of [Cloudflare OS](https://github.com/cloudflare/cloudflare-os). One person works on it, from a laptop and from mobile sessions. Coding agents also work on it, run by [henry-swarm](https://github.com/hgc2024/henry-swarm).

![A workspace with the Workspace Board blueprint open: a Kanban board with Backlog, To do, In progress, Review and Done columns, beside the chat panel](docs/images/brandon-ai-workspace.png)

## This fork

* **Detached from upstream.** henry-hub left VPOS's fork network on GitHub and follows its own course. Nothing goes back upstream.
* **Branches.** `main` is the main branch: branch from it, and open pull requests against it in `hgc2024/henry-hub`. `brandon-ai` is upstream's branch (what upstream's Brandon AI deployment ships), and the `upstream` remote is `daytrdr/vpos`. Never push to, merge into or open pull requests against either.
* **The swarm.** [henry-swarm](https://github.com/hgc2024/henry-swarm) runs parallel coding agents on this repository, each in its own git worktree with its own local stack. It reviews their work through screenshots and the test gate, and merges approved work into `swarm/integration`, a local sub-branch of `main`. Its specification, code and settings live in its own repository; it touches this one only through git.
* **Changes from VPOS so far** concern how the fork is developed, not the product:
  * a pre-commit hook that scans for secrets;
  * `--no-watch` for dev servers nobody edits under, such as the swarm's stacks;
  * a WSL2 development setup ([docs/dev-setup.md](docs/dev-setup.md)).

  The UI still carries upstream's **Brandon AI** branding; an admin can rename the site under Admin → General.

## What you can do with it

* **Chat with an agent that can do anything.** The agent is a [Code Mode](https://blog.cloudflare.com/code-mode/) agent: it works by writing and running snippets of code. Use it to build apps or just to get tasks done. Pick the agent harness (Pi or OpenCode) next to the model.
* **Build gadgets.** Ask for an app and the agent writes, tests and debugs it. Each gadget is your own private instance of that app, in its own sandbox. You can change its code whenever you like, and it is safe to do so.
* **Start from blueprints.** Five blueprints ship built in, each a "New …" button in the composer:

  | Blueprint | What it is |
  |---|---|
  | **Docs** | Rich-text documents, edited by hand or in plain language |
  | **Sheets** | Spreadsheets |
  | **Slides** | Slide decks, optionally with live data from your connections |
  | **Workflows** | A visual editor for multi-step automations: triggers, connection calls, AI and agent steps, conditions and approvals, plus a history of runs |
  | **Board** | A shared Kanban board with flow reports: lead and cycle time, throughput, cumulative flow and aging work |

* **Collaborate in real time.** Share a gadget like a doc and see collaborators' edits live. Every gadget also exposes an agent-friendly API, so you can ask AI to work *inside* the app with you.
* **Connect your services safely.** Gatekeepers connect agents and gadgets to GitHub, Google, Microsoft 365, Slack and more. An agent gets only the specific resources you introduce it to. Every action is logged. Actions with side effects wait for your approval, which you can give in bulk and whenever suits you, without blocking the agent.

## Beyond Cloudflare OS

These features came from VPOS and are not in upstream Cloudflare OS:

* **Agents and models**
  * **OpenCode harness.** A chat turn can run in [OpenCode](https://opencode.ai) as well as Pi, through the kernel's own tools and model routing. Admins choose which harnesses to offer. OpenCode runs in its own Worker (`packages/opencode-harness`), so it adds nothing to the backend's memory. Evals run across harnesses as well as models.
  * **OpenRouter provider.** Admins can enable OpenRouter on the Models tab and offer any OpenRouter model (about 400 come with full metadata). Requests are routed through the AI Gateway, which stores the key.
  * **Image generation.** Image is a third model kind, beside language and decision models. A gadget or workflow can bind an OpenAI image model and call `generate({ prompt, shape, quality, format })`. In a chat, the agent makes a picture with its `generateImage` tool, and the answer shows the saved file. Every image is billed, so the model stays disabled until an admin enables it.
  * **Web search through OpenRouter.** The Web Search gatekeeper searches through OpenRouter's Exa search with the stored OpenRouter key.
* **Blueprints**
  * **Workflows** (`format.workflow`):
    * A canvas you can pan, zoom and pinch, where you drag steps and connect them.
    * A side panel edits each step's settings, checking `{{ expressions }}` as you type.
    * Runs survive restarts, wait for approvals or agents, and can be cancelled or retried from the step that changed.
    * Approval steps can show the reviewer images.
  * **Workspace Board** (`format.board`):
    * Custom states with WIP limits, labels, assignees and due dates.
    * Cards move by drag, keyboard or menu, with live presence and conflict-aware editing.
    * Reports show shipped work, lead and cycle time (medians and 85th percentiles), a cumulative flow diagram, aging WIP and time in each state.
    * Boards export to CSV and PDF, and agents get a full RPC API.
* **Sign-in:** through [Clerk](https://clerk.com) (`packages/gatekeeper-clerk`).
* **Administration**
  * A **Users** tab, where admins can sign a user out everywhere, or block and unblock an account, with a reason recorded in the audit log.
  * An **Activity** tab with a daily report of what people do on the deployment.

## Quick start

[Install pnpm](https://pnpm.io/), then:

    pnpm run-local

Then visit http://localhost:8787 and create an account. This runs the whole stack locally on `wrangler` and `workerd`, with data stored under `.wrangler`. It's for trying things out, not for production. Settled, it holds about 8.5 GB of memory. `pnpm run-local --no-watch` leaves out the rebuild-on-change watchers and holds about 2.7 GB.

### What to try

* Click **New Board** and ask the agent to "plan a product launch on this board".
* Click **New Workflow** and ask for "a weekly digest that searches the web, summarizes with AI, and waits for my approval".
* "Make slides for my upcoming meeting." (Uses the Slides blueprint.)
* "Make a collaborative whiteboard app." (Builds a new gadget from scratch.)
* "Make a tic tac toe game." Then: "I'll be X and you be O. Your turn."

## How it works

### Gadgets

Every user runs their own copy of the apps they use. When you create a board or a slide deck, henry-hub creates a *private instance* of that app just for you, in a separate sandbox. A bug in the app can't leak your data to anyone else, and you can ask an agent to change the app's code without risk.

### Blueprints

A blueprint is the code for a whole app, like a template in an office suite. You can create gadgets from blueprints, publish your own gadgets as blueprints, and share them. Others get their own copy, which they can change.

### Gatekeepers

Gatekeepers are like supercharged MCP servers. Each one is a separate Worker that sits between agents or gadgets and one external service. A gatekeeper:

* provides a clean [Cap'n Web](https://github.com/cloudflare/capnweb) API to the service,
* handles authorization (usually OAuth),
* limits access to exactly the resources you introduced,
* logs every action, and
* holds actions with side effects for human approval.

Approval happens *asynchronously*. The gatekeeper simulates the outcome so the agent can keep working, and you approve or reject the queued actions later.

### Sandboxing and capabilities

* A gadget's server runs in a [Dynamic Worker](https://blog.cloudflare.com/dynamic-workers/) with limited internet access. By default it can read public web sites, but not write to them or reach private data. Beyond that, it can reach only the bindings you grant it.
* A gadget's client runs in a sandboxed iframe that talks to its server only over Cap'n Web via `postMessage`.
* Agents and gadgets start with access to nothing. You *introduce* them to resources, such as a repo, a doc or a calendar, one at a time.

### It kind of is an operating system

| Normal OS      | henry-hub                  |
|----------------|----------------------------|
| kernel         | packages/workshop-backend  |
| device drivers | packages/gatekeeper-*      |
| shell          | packages/workshop-frontend |
| processes      | gadgets                    |
| executables    | blueprints                 |
| users          | users                      |
| ACLs           | shared permissions         |
| ???            | agents                     |

Everything runs on [Cloudflare Workers](https://workers.cloudflare.com). Every workspace is a [Durable Object](https://developers.cloudflare.com/durable-objects/), every gadget runs in a Dynamic Worker [Facet](https://blog.cloudflare.com/durable-object-facets-dynamic-workers/), and everything can also run on [`workerd`](https://github.com/cloudflare/workerd), the open-source Workers runtime.

## Deploying

henry-hub runs locally for now. Upstream's Brandon AI deployment ships VPOS's `brandon-ai` branch, not this fork.

A deployment of henry-hub would follow upstream's pattern: a separate deployment repository based on [cloudflare-os-starter](https://github.com/cloudflare/cloudflare-os-starter) that pins this repository's `main` as a submodule.

### Configuring external services

Most gatekeepers need OAuth client credentials or other settings. Each package's README explains its setup:

| Category | Gatekeepers |
|---|---|
| Sign-in | [Clerk](packages/gatekeeper-clerk/README.md) |
| Code | [GitHub](packages/gatekeeper-github/README.md), [GitLab](packages/gatekeeper-gitlab/README.md), [Cloudflare](packages/gatekeeper-cloudflare/README.md), [Supabase](packages/gatekeeper-supabase/README.md) |
| Docs and work | [Google](packages/gatekeeper-google/README.md), [Microsoft 365](packages/gatekeeper-microsoft/README.md), [Notion](packages/gatekeeper-notion/README.md), [Confluence](packages/gatekeeper-confluence/README.md), Linear |
| Communication | [Slack](packages/gatekeeper-slack/README.md), [Email Workers](packages/gatekeeper-email/README.md), [X](packages/gatekeeper-x/README.md) |
| Ops and data | [PagerDuty](packages/gatekeeper-pagerduty/README.md), [ZoomInfo](packages/gatekeeper-zoominfo/README.md) |
| Home and media | [Home Assistant](packages/gatekeeper-homeassistant/README.md), [Spotify](packages/gatekeeper-spotify/README.md) |
| Built-in | [Web Search](packages/gatekeeper-websearch/README.md), [Scheduled Tasks](packages/gatekeeper-scheduler/README.md), Skills (Context Library) |
| MCP | [MCP Server](packages/gatekeeper-mcp/README.md), [MCP Server Portal](packages/gatekeeper-mcp-portal/README.md) |

## Developing

henry-hub is developed in a WSL2 Ubuntu distro, on the Linux filesystem. [docs/dev-setup.md](docs/dev-setup.md) sets it up from scratch, and lists measured costs and how to reclaim disk space.

Run the backend and frontend in two terminals:

    pnpm dev-server
    pnpm dev-client

Then visit http://localhost:3000.

* `pnpm install` also installs a pre-commit hook ([lefthook.yml](lefthook.yml)). It scans staged changes for secrets with [gitleaks](https://github.com/gitleaks/gitleaks) and lints the staged files. gitleaks must be installed (see [docs/dev-setup.md](docs/dev-setup.md)). Never bypass the hook.
* Run `pnpm lint` before pushing. It includes type checks, generated-config checks and the workspace build.
* Use `pnpm --filter <package> test:run` while iterating, and `pnpm test` for the whole workspace.
* `pnpm cf-os api` drives a running instance from the command line (see [packages/api-cli](packages/api-cli/README.md)).
* `pnpm evals` runs agent evals across models and harnesses.

[AGENTS.md](AGENTS.md) and the per-package `AGENTS.md` guides hold the conventions for agents (and people) working in this repository. The swarm's agents follow them too.

## Credits

henry-hub is built on [VPOS](https://github.com/daytrdr/vpos), which is built on [Cloudflare OS](https://github.com/cloudflare/cloudflare-os) by the Cloudflare Workers team. It keeps their Apache 2.0 [license](LICENSE). These dependencies do much of the heavy lifting:

* [Pi](https://pi.dev/) (`pi-agent-core`), for one API to every LLM provider.
* [OpenCode](https://opencode.ai), the second agent harness.
* [CodeMirror](https://codemirror.net/), the code editor and its real-time sync.
* [isomorphic-git](https://isomorphic-git.org/), which lets the Context Library sync from git servers.
* [Vite](https://vite.dev/), for a pleasant dev loop.
