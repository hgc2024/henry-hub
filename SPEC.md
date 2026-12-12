# Project Specification: VPOS Agentic Swarm Control Plane

**Target Repository:** Fork of `daytrdr/vpos`  
**Execution Environment:** Standard developer laptop (macOS, Linux, or Windows WSL2)  
**Primary Interface:** Local Web-Based Control Plane UI (Zero-hotkey, point-and-click workflow)  

---

## 1. Executive Summary

This specification defines a self-testing, multi-agent software engineering system built directly onto a fork of `daytrdr/vpos`. Instead of relying on custom hardware macros (e.g., Stream Deck) or complex terminal hotkeys, the system provides a **local browser-based Swarm Dashboard (`http://localhost:4000`)**. Any developer can queue tasks, monitor parallel coding agents working in isolated Git worktrees, inspect visual UI diffs side-by-side against reference specs, and merge or discard branches with single clicks.

---

## 2. System Architecture

To run smoothly on a standard developer laptop without saturating CPU or RAM, the architecture decouples **storage isolation (16 Git worktrees)** from **compute concurrency (a configurable pool of 3–4 active worker slots)**.

```text
vpos-swarm-workspace/
├── vpos-main/                  # Primary tracking branch (main)
├── shared-cache/               # Shared dependencies to avoid 16x installs
│   └── node_modules/           # Symlinked into every worktree
├── .swarm/                     # Coordinator state & artifacts (gitignored)
│   ├── board.json              # File-locked task queue & agent assignments
│   ├── specs/                  # Golden reference screenshots of VPOS screens
│   └── reviews/                # Generated diffs, test logs, and screenshot comparisons
├── swarm-ui/                   # Local Web Dashboard + Python/Node Coordinator API
│   ├── server.py               # FastAPI + WebSocket coordinator & Git action runner
│   └── index.html              # Single-page interactive UI (Kanban + Visual Diff + Actions)
└── worktrees/                  # 16 detached Git worktrees
    ├── agent-01/
    ├── agent-02/
    └── ... agent-16/

```

### Core Subsystems

1. **Worktree & Cache Manager:** Maintains 16 lightweight detached Git worktrees (`worktrees/agent-01` through `agent-16`). Heavy dependency folders (`node_modules` or `.venv`) are symlinked to `shared-cache/`, while incremental build caches remain local per worktree to prevent write collisions.
2. **Semaphore-Bounded Coordinator (`server.py`):** Exposes a local REST/WebSocket API and manages an `asyncio.Semaphore(max_workers)` (default `4` on laptops). It assigns queued tickets to idle worktrees, enforces file-level lock boundaries so two agents never modify the same POS module simultaneously, and streams live logs to the UI.
3. **Shared Playwright Visual Verification Daemon:** Runs a single persistent Chromium server instance (`chromium.launchServer()`). Agents open isolated `BrowserContext` tabs (~40 MB each) against their assigned local port (`3001`–`3016`) to capture screenshots and validate UI layout against `.swarm/specs/`.
4. **Interactive Web Dashboard (`http://localhost:4000`):** Replaces CLI commands and hotkeys with visual buttons for creating tickets, reviewing side-by-side screenshot diffs, rebasing, re-running tests, and merging into `main`.

---

## 3. Interactive Web UI Specification (`http://localhost:4000`)

The web interface is designed so a developer never needs to touch a terminal after running the single startup command.

### 3.1 Top Control Bar

* **New Ticket Button (`+ New Task`):** Opens a modal to submit a bug report, feature prompt, or select a target VPOS screen (`/checkout`, `/inventory`, `/receipt`) for automated visual regression testing.
* **Concurrency Slider (`Active Workers: 1–8`):** Dynamically adjusts the coordinator's active worker semaphore based on current laptop battery/thermal headroom (default: `3`).
* **Background Maintenance Toggles:** On/off switches for dedicated background agents:
* *Auto-Docs Grader:* Syncs `README.md` and route docs when code changes.
* *Bundle & Startup Profiler:* Tracks VPOS cold-start latency after merges.
* *Schema/Seed Sync:* Updates mock POS database seeds when migrations change.



### 3.2 Kanban Swarm Board (4 Columns)

1. **Queued:** Tickets waiting for an available worktree or file lock.
2. **In Progress (Agents Working):** Displays active agent badge (`agent-01..16`), elapsed time, current loop stage (*Reproducing → Patching → Screenshotting → Verifying*), and a **View Live Logs** drawer button.
3. **Ready for Review:** Completed tickets where all unit tests and visual checks passed.
4. **Merged / Archived:** History of fast-forward merged commits.

### 3.3 Ticket Review Drawer (Click any card in *Ready for Review*)

Clicking a card opens a split-pane inspection view with four explicit action buttons:

* **Visual Comparison Slider:** Interactive before/after image scrubber comparing `.swarm/specs/<screen>.png` against the agent's latest Playwright screenshot, highlighting pixel-diff regions in magenta.
* **Code Diff Viewer:** Clean unified diff (`git diff main...HEAD`) with file-by-file collapse toggles.
* **Action Buttons:**
* **`Approve & Merge` (Green):** Runs `git merge --ff-only`, pushes to origin, releases file locks, and resets the worktree.
* **`Rebase on Main` (Blue):** Pulls latest `main` into the worktree and automatically re-triggers the verification loop.
* **`Request Revision` (Amber):** Opens a text box to type follow-up feedback; sends the agent back into its edit-and-verify loop.
* **`Discard & Reset` (Red):** Hard-resets the worktree (`git reset --hard origin/main && git clean -fd`) and returns the agent to the idle pool.



---

## 4. Autonomous Self-Testing & Visual Diff Loop

When an agent claims a ticket, it executes the following closed loop inside its assigned worktree before moving the card to **Ready for Review**:

```text
[1. Reproduce Failure] ──► [2. Apply Code Patch] ──► [3. Render & Screenshot]
         ▲                                                      │
         │                                                      ▼
[5. Loop Until Pass] ◄── [4. Compare vs. Spec Image & Run Unit Tests]

```

1. **Reproduce:** Runs existing test suites or generates a reproduction test on port `3000 + agent_id`.
2. **Patch:** Edits target files within the lock scope declared in `.swarm/board.json`.
3. **Capture:** Connects to the shared Playwright daemon, navigates to the affected VPOS view, and saves a full-page PNG to `.swarm/reviews/<ticket-id>/latest.png`.
4. **Evaluate:**
* Runs `pixelmatch` against `.swarm/specs/<screen>.png` (threshold: `< 0.5%` pixel drift unless layout change was requested).
* Sends the screenshot + ticket acceptance criteria to a configured Vision-Language Model (local Ollama VLM or cloud API) for layout/truncation verification.


5. **Gate:** Only when unit tests return exit code `0` **and** visual verification passes does the coordinator notify the Web UI that the ticket is ready for human one-click merge.

---

## 5. Data Schema (`.swarm/board.json`)

```json
{
  "config": {
    "max_concurrent_workers": 3,
    "worktree_count": 16,
    "base_branch": "main"
  },
  "tickets": [
    {
      "id": "VPOS-012",
      "title": "Fix tax rounding discrepancy on split-tender checkout",
      "status": "ready_for_review",
      "assigned_agent": "agent-03",
      "worktree_path": "worktrees/agent-03",
      "branch": "swarm/vpos-012",
      "port": 3003,
      "locked_files": [
        "src/pos/checkout/tax.ts",
        "src/components/ReceiptModal.tsx"
      ],
      "verification": {
        "unit_tests_passed": true,
        "pixel_diff_ratio": 0.0012,
        "vlm_verdict": "PASS",
        "attempt_count": 2
      },
      "artifacts": {
        "spec_screenshot": ".swarm/specs/checkout-split.png",
        "latest_screenshot": ".swarm/reviews/VPOS-012/latest.png",
        "diff_patch": ".swarm/reviews/VPOS-012/changes.patch"
      }
    }
  ]
}

```

---

## 6. Developer Setup & Quickstart

Any developer with Node.js (v20+), Python (3.11+), and Git installed can launch the workspace in three commands:

```bash
# 1. Clone your fork of daytrdr/vpos into the workspace structure
git clone [https://github.com/](https://github.com/)<your-username>/vpos.git vpos-swarm-workspace/vpos-main
cd vpos-swarm-workspace

# 2. Initialize the 16 worktrees, shared dependency cache, and golden UI specs
./scripts/bootstrap-swarm.sh

# 3. Start the coordinator backend, shared Playwright daemon, and Web UI
python swarm-ui/server.py

```

Once running, open **`http://localhost:4000`** in any browser to submit tasks, monitor agents, inspect visual diffs, and merge code.

---

## 7. Implementation Milestones

| Phase | Deliverable | Acceptance Criteria |
| --- | --- | --- |
| **Phase 1: Workspace Bootstrap** | `scripts/bootstrap-swarm.sh` | Creates 16 detached worktrees with symlinked `node_modules` in under 30 seconds; `git status` is clean across all worktrees. |
| **Phase 2: Coordinator & Locks** | `swarm-ui/server.py` + `board.json` | Enforces file-level locks and `asyncio.Semaphore` worker limits without race conditions during concurrent ticket claims. |
| **Phase 3: Shared Playwright Runner** | `scripts/visual-verify.mjs` | Connects to persistent Chromium WebSocket, captures screenshots on ports `3001–3016`, and outputs `pixelmatch` diff PNGs. |
| **Phase 4: Interactive Web UI** | `swarm-ui/index.html` | Developer can create a ticket, watch live logs, scrub visual diffs, and click **Approve & Merge** to push to `main` with zero terminal interaction. |

