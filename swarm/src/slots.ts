// The slot manager (SPEC.md section 3, component 1): one git worktree per slot under
// `<workspace>/slots/slot-<n>`, created once and reused across tickets.
//
// A ready slot is a clean, detached checkout of the integration branch's tip with its dependencies
// installed for the lockfile it holds. Every operation here is safe to repeat, and none of them
// ever changes a slot it does not understand: a directory that is not one of this repository's
// worktrees, a slot on a branch (held by a ticket), or a slot with uncommitted changes is reported
// and left alone, unless a reset is forced.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { SwarmConfig } from "./config.ts";
import { git, resolveCommit } from "./git.ts";

/** The settings the slot manager reads. */
export type SlotConfig = Pick<
  SwarmConfig,
  "repoRoot" | "workspace" | "slots" | "portBase" | "integrationBranch" | "baseBranch"
>;

/**
 * Where a slot stands.
 *
 * - `missing`: no worktree yet.
 * - `ready`: clean, detached at the integration tip, dependencies installed for its lockfile.
 * - `stale`: clean and detached, but behind the integration tip or with an out-of-date install.
 * - `held`: on a branch, which means a ticket owns it.
 * - `dirty`: detached but with uncommitted changes or untracked files.
 * - `foreign`: the path exists but is not a worktree of this repository.
 */
export type SlotState = "missing" | "ready" | "stale" | "held" | "dirty" | "foreign";

/** One slot as `slotStatus` found it. */
export type SlotStatus = {
  /** 1-based slot number. */
  id: number;
  /** The worktree's path. */
  path: string;
  /** The port its local stack serves on. */
  port: number;
  /** Where it stands. */
  state: SlotState;
  /** The commit checked out, when there is a worktree. */
  head?: string;
  /** The branch checked out, for a `held` slot. */
  branch?: string;
  /** Why a slot is `stale`, `dirty` or `foreign`. */
  detail?: string;
};

/** Installs a slot's dependencies. The real one runs `pnpm install --offline --frozen-lockfile`. */
export type Installer = (slotPath: string) => Promise<void>;

/** What `updateSlot` and `resetSlot` did to one slot. */
export type SlotChange = {
  /** The slot's status afterwards. */
  status: SlotStatus;
  /** Whether the worktree was created by this call. */
  created: boolean;
  /** Whether the checkout moved to a different commit. */
  moved: boolean;
  /** Whether dependencies were installed. */
  installed: boolean;
  /** Whether the checkout was reset and cleaned (`resetSlot` only). */
  reset?: boolean;
  /** Why nothing was done, for a slot left alone. */
  skipped?: string;
};

/** Raised for an operation a slot's state does not allow. */
export class SlotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SlotError";
  }
}

/** The directory slot `id` lives in. */
export function slotPath(config: SlotConfig, id: number): string {
  return join(config.workspace, "slots", `slot-${id}`);
}

/** The slot numbers the settings ask for, 1 to `slots`. */
export function slotIds(config: SlotConfig): number[] {
  return Array.from({ length: config.slots }, (_, index) => index + 1);
}

/**
 * Creates the integration branch from the base branch if it does not exist yet. Returns the
 * integration branch's tip and whether it was created.
 */
export async function ensureIntegrationBranch(
  config: SlotConfig,
): Promise<{ tip: string; created: boolean }> {
  const existing = await resolveCommit(config.repoRoot, `refs/heads/${config.integrationBranch}`);
  if (existing) return { tip: existing, created: false };
  const base = await resolveCommit(config.repoRoot, `refs/heads/${config.baseBranch}`);
  if (!base) {
    throw new SlotError(
      `Neither ${config.integrationBranch} nor its base branch ${config.baseBranch} exists.`,
    );
  }
  await git(config.repoRoot, ["branch", config.integrationBranch, base]);
  return { tip: base, created: true };
}

/** Where slot `id` stands, without changing anything. */
export async function slotStatus(config: SlotConfig, id: number): Promise<SlotStatus> {
  const path = slotPath(config, id);
  const base = { id, path, port: config.portBase + id };
  if (!existsSync(path)) return { ...base, state: "missing" };

  const worktrees = await listWorktrees(config.repoRoot);
  if (!worktrees.has(resolve(path))) {
    return { ...base, state: "foreign", detail: "not a worktree of this repository" };
  }

  const head = await git(path, ["rev-parse", "HEAD"]);
  const branch = await currentBranch(path);
  if (branch) return { ...base, state: "held", head, branch };

  const changes = await git(path, ["status", "--porcelain"]);
  if (changes) {
    const count = changes.split("\n").length;
    return { ...base, state: "dirty", head, detail: `${count} changed or untracked path(s)` };
  }

  const tip = await resolveCommit(config.repoRoot, `refs/heads/${config.integrationBranch}`);
  if (head !== tip) {
    return { ...base, state: "stale", head, detail: `not at ${config.integrationBranch}` };
  }
  if ((await readInstallStamp(path)) !== lockfileHash(path)) {
    return { ...base, state: "stale", head, detail: "dependencies not installed for its lockfile" };
  }
  return { ...base, state: "ready", head };
}

/** Every configured slot's status. */
export async function listSlots(config: SlotConfig): Promise<SlotStatus[]> {
  const statuses: SlotStatus[] = [];
  for (const id of slotIds(config)) statuses.push(await slotStatus(config, id));
  return statuses;
}

/**
 * Brings slot `id` to ready: creates its worktree if missing, moves a clean detached checkout to
 * the integration tip, and installs dependencies when its lockfile changed since the last
 * install. Leaves `held`, `dirty` and `foreign` slots alone.
 */
export async function updateSlot(
  config: SlotConfig,
  id: number,
  install: Installer,
): Promise<SlotChange> {
  const { tip } = await ensureIntegrationBranch(config);
  const before = await slotStatus(config, id);
  const path = before.path;

  if (before.state === "held" || before.state === "dirty" || before.state === "foreign") {
    const reason = before.state === "held" ? `held by branch ${before.branch}` : before.detail;
    return { status: before, created: false, moved: false, installed: false, skipped: reason };
  }

  let created = false;
  let moved = false;
  if (before.state === "missing") {
    mkdirSync(join(config.workspace, "slots"), { recursive: true });
    // A worktree whose directory was deleted by hand is still registered; drop the record first.
    await git(config.repoRoot, ["worktree", "prune"]);
    await git(config.repoRoot, ["worktree", "add", "--detach", path, tip]);
    created = true;
  } else if (before.head !== tip) {
    await git(path, ["switch", "--detach", tip]);
    moved = true;
  }

  const installed = await installIfNeeded(path, install);
  return { status: await slotStatus(config, id), created, moved, installed };
}

/** `updateSlot` for every configured slot, in order. */
export async function updateSlots(config: SlotConfig, install: Installer): Promise<SlotChange[]> {
  const changes: SlotChange[] = [];
  for (const id of slotIds(config)) changes.push(await updateSlot(config, id, install));
  return changes;
}

/**
 * Returns slot `id` to a clean detached checkout of the integration tip, as after a ticket is
 * merged or discarded (SPEC.md section 4.1): `git switch --detach` and `git clean -fd`, so
 * ignored files such as `node_modules` and `.wrangler` stay. The ticket's branch itself is kept.
 *
 * Refuses a `held` or `dirty` slot unless `force` is set, since resetting one throws work away.
 */
export async function resetSlot(
  config: SlotConfig,
  id: number,
  install: Installer,
  options: { force?: boolean } = {},
): Promise<SlotChange> {
  const { tip } = await ensureIntegrationBranch(config);
  const before = await slotStatus(config, id);
  if (before.state === "missing" || before.state === "foreign") {
    throw new SlotError(`Slot ${id} cannot be reset: it is ${before.state}.`);
  }
  if ((before.state === "held" || before.state === "dirty") && !options.force) {
    const what = before.state === "held" ? `held by branch ${before.branch}` : `dirty (${before.detail})`;
    throw new SlotError(`Slot ${id} is ${what}; resetting it discards that work. Pass --force to do it anyway.`);
  }

  await git(before.path, ["switch", "--detach", "--discard-changes", tip]);
  await git(before.path, ["clean", "-fd"]);
  const installed = await installIfNeeded(before.path, install);
  return {
    status: await slotStatus(config, id),
    created: false,
    moved: before.head !== tip,
    installed,
    reset: true,
  };
}

/** Environment variables a slot's processes must never see (SPEC.md section 8). */
const SECRET_VARIABLES = ["OPENROUTER_API_KEY", "CFOS_API_PASSWORD"];

/** The environment for a process started in a slot: the coordinator's, without its secrets. */
export function slotEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const result = { ...env };
  for (const name of SECRET_VARIABLES) delete result[name];
  return result;
}

/**
 * The real installer: `pnpm install --offline --frozen-lockfile` in the slot, its output passed
 * through. Offline because every package is already in the store the main checkout filled, and a
 * slot should never change the lockfile.
 */
export const pnpmInstall: Installer = (path) =>
  new Promise((resolvePromise, reject) => {
    const child = spawn("pnpm", ["install", "--offline", "--frozen-lockfile"], {
      cwd: path,
      env: slotEnvironment(),
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) resolvePromise();
      else reject(new SlotError(`pnpm install in ${path} failed (${signal ?? `exit ${code}`}).`));
    });
  });

async function installIfNeeded(path: string, install: Installer): Promise<boolean> {
  const hash = lockfileHash(path);
  if ((await readInstallStamp(path)) === hash) return false;
  await install(path);
  writeFileSync(await installStampPath(path), `${hash}\n`);
  return true;
}

/** The SHA-256 of the slot's `pnpm-lock.yaml`, or `none` when it has none. */
function lockfileHash(path: string): string {
  const lockfile = join(path, "pnpm-lock.yaml");
  if (!existsSync(lockfile)) return "none";
  return createHash("sha256").update(readFileSync(lockfile)).digest("hex");
}

// The stamp lives in the worktree's own git directory (`.git/worktrees/slot-<n>/`), not in the
// checkout, so `git clean` never removes it and removing the worktree removes it too.
async function installStampPath(path: string): Promise<string> {
  return resolve(path, await git(path, ["rev-parse", "--git-path", "swarm-install-stamp"]));
}

async function readInstallStamp(path: string): Promise<string | undefined> {
  const stamp = await installStampPath(path);
  return existsSync(stamp) ? readFileSync(stamp, "utf8").trim() : undefined;
}

async function currentBranch(path: string): Promise<string | undefined> {
  try {
    return await git(path, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  } catch {
    return undefined;
  }
}

async function listWorktrees(repoRoot: string): Promise<Set<string>> {
  const porcelain = await git(repoRoot, ["worktree", "list", "--porcelain"]);
  return new Set(
    porcelain
      .split("\n")
      .filter((line) => line.startsWith("worktree "))
      .map((line) => resolve(line.slice("worktree ".length))),
  );
}
