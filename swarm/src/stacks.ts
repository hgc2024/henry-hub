// Each slot's local VPOS stack (SPEC.md section 2, "Local stack per slot"): `pnpm run-local` on
// port SWARM_PORT_BASE + n, without the UI watchers (`--no-watch`), which hold most of a stack's
// memory and which a slot has no use for.
//
// A stack runs as a transient systemd user service, `swarm-slot-<n>.service`, rather than as a child
// of the coordinator:
//
// - its own cgroup, so `MemoryMax` caps it alone and the kernel's out-of-memory killer, if it
//   strikes, ends that stack instead of the coordinator or the session that started it;
// - stopping it signals every process in that cgroup, so no watcher or workerd outlives it
//   (Phase 0 found that signalling `run-local.ts` alone leaves the stack running);
// - the cgroup's `memory.peak` measures the whole stack exactly;
// - it outlives a coordinator restart, and the next coordinator finds it by name.
//
// Stopping sends SIGINT to the whole cgroup, as Ctrl-C does to a terminal's process group, which is
// the shutdown `run-dev-server.ts` is written for; systemd sends SIGKILL after `TimeoutStopSec`.

import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import type { SwarmConfig } from "./config.ts";
import { slotPath, slotStatus, SlotError } from "./slots.ts";

const execFileAsync = promisify(execFile);

/** The settings the stack manager reads. */
export type StackConfig = Pick<
  SwarmConfig,
  | "repoRoot"
  | "workspace"
  | "slots"
  | "portBase"
  | "integrationBranch"
  | "baseBranch"
  | "stackMemoryMax"
  | "stackStartTimeoutMinutes"
>;

/**
 * Where a slot's stack stands: `down` (no service), `starting` (service running, port not
 * answering yet) or `up` (port answering HTTP).
 */
export type StackState = "down" | "starting" | "up";

/** One stack as `stackStatus` found it. */
export type StackStatus = {
  /** 1-based slot number. */
  id: number;
  /** The port the stack serves on. */
  port: number;
  /** The systemd user unit that runs it. */
  unit: string;
  /** Where it stands. */
  state: StackState;
  /** Bytes the stack's cgroup holds now, while running. */
  memoryCurrent?: number;
  /** The most bytes the stack's cgroup has held since it started, while running. */
  memoryPeak?: number;
  /** Where the stack's output goes. */
  logFile: string;
};

/** The environment variables a stack gets from the coordinator's; nothing else, no secrets. */
const STACK_ENVIRONMENT = ["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TZ", "TMPDIR", "VP_RUN_CONCURRENCY_LIMIT"];

/** The systemd user unit slot `id`'s stack runs as. */
export function stackUnit(id: number): string {
  return `swarm-slot-${id}.service`;
}

/** Where slot `id`'s stack writes its output. */
export function stackLogFile(config: Pick<SwarmConfig, "workspace">, id: number): string {
  return join(config.workspace, "state", "stacks", `slot-${id}.log`);
}

/** The command line systemd runs for slot `id`: `systemd-run` arguments, not a shell string. */
export function stackCommand(
  config: StackConfig,
  id: number,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const path = slotPath(config, id);
  const log = stackLogFile(config, id);
  const setenv = STACK_ENVIRONMENT.filter((name) => env[name] !== undefined).map(
    (name) => `--setenv=${name}=${env[name]}`,
  );
  return [
    "--user",
    `--unit=${stackUnit(id)}`,
    "--collect",
    "--quiet",
    `--working-directory=${path}`,
    `--property=StandardOutput=append:${log}`,
    `--property=StandardError=append:${log}`,
    "--property=KillMode=control-group",
    "--property=KillSignal=SIGINT",
    "--property=TimeoutStopSec=30",
    `--property=MemoryMax=${config.stackMemoryMax}`,
    ...setenv,
    "--",
    process.execPath,
    join(path, "scripts", "run-local.ts"),
    "--port",
    String(config.portBase + id),
    "--no-watch",
  ];
}

/** Where slot `id`'s stack stands, without changing anything. */
export async function stackStatus(config: StackConfig, id: number): Promise<StackStatus> {
  const unit = stackUnit(id);
  const port = config.portBase + id;
  const base = { id, port, unit, logFile: stackLogFile(config, id) };
  const props = await unitProperties(unit);
  if (props.ActiveState !== "active" && props.ActiveState !== "activating") {
    return { ...base, state: "down" };
  }
  const memory = readCgroupMemory(props.ControlGroup);
  const state = (await answersHttp(port)) ? "up" : "starting";
  return { ...base, state, ...memory };
}

/**
 * Starts slot `id`'s stack and waits until its port answers HTTP. Does nothing to a stack that is
 * already running. Fails, stopping the half-started stack, if it exits or does not answer within
 * `stackStartTimeoutMinutes`; the error ends with the log's last lines.
 */
export async function startStack(config: StackConfig, id: number): Promise<StackStatus> {
  const slot = await slotStatus(config, id);
  if (slot.state === "missing" || slot.state === "foreign") {
    throw new SlotError(`Slot ${id} is ${slot.state}; run \`pnpm swarm slots update\` first.`);
  }
  const before = await stackStatus(config, id);
  if (before.state !== "down") return waitUntilUp(config, id);
  if (await portInUse(before.port)) {
    throw new SlotError(`Port ${before.port} is already in use by something other than slot ${id}'s stack.`);
  }

  mkdirSync(join(config.workspace, "state", "stacks"), { recursive: true });
  appendFileSync(before.logFile, `\n=== swarm: starting slot ${id}'s stack, ${new Date().toISOString()} ===\n`);
  await execFileAsync("systemd-run", stackCommand(config, id));
  return waitUntilUp(config, id);
}

/** Stops slot `id`'s stack, waiting until every process in it has exited. Safe when it is down. */
export async function stopStack(config: StackConfig, id: number): Promise<StackStatus> {
  const unit = stackUnit(id);
  const props = await unitProperties(unit);
  if (props.LoadState === "loaded") {
    await execFileAsync("systemctl", ["--user", "stop", unit]);
  }
  return stackStatus(config, id);
}

/**
 * Deletes slot `id`'s local instance data (`.wrangler/state`): its accounts, workspaces and chats.
 * Refuses while the stack is running.
 */
export async function resetStackData(config: StackConfig, id: number): Promise<void> {
  if ((await stackStatus(config, id)).state !== "down") {
    throw new SlotError(`Stop slot ${id}'s stack before deleting its data.`);
  }
  rmSync(join(slotPath(config, id), ".wrangler", "state"), { recursive: true, force: true });
}

async function waitUntilUp(config: StackConfig, id: number): Promise<StackStatus> {
  const deadline = Date.now() + config.stackStartTimeoutMinutes * 60_000;
  for (;;) {
    const status = await stackStatus(config, id);
    if (status.state === "up") return status;
    if (status.state === "down") {
      throw new SlotError(`Slot ${id}'s stack exited while starting.\n${logTail(status.logFile)}`);
    }
    if (Date.now() > deadline) {
      await stopStack(config, id);
      throw new SlotError(
        `Slot ${id}'s stack did not answer on port ${status.port} within ${config.stackStartTimeoutMinutes} min; stopped it.\n${logTail(status.logFile)}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

async function unitProperties(unit: string): Promise<Record<string, string>> {
  const { stdout } = await execFileAsync("systemctl", [
    "--user",
    "show",
    unit,
    "--property=LoadState,ActiveState,ControlGroup",
  ]);
  return Object.fromEntries(
    stdout
      .split("\n")
      .filter((line) => line.includes("="))
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
}

function readCgroupMemory(controlGroup: string | undefined): { memoryCurrent?: number; memoryPeak?: number } {
  if (!controlGroup) return {};
  const read = (file: string) => {
    const path = join("/sys/fs/cgroup", controlGroup, file);
    return existsSync(path) ? Number(readFileSync(path, "utf8").trim()) : undefined;
  };
  return { memoryCurrent: read("memory.current"), memoryPeak: read("memory.peak") };
}

/** Whether something answers HTTP on the port with a status below 500. */
async function answersHttp(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(3000) });
    await response.body?.cancel();
    return response.status < 500;
  } catch {
    return false;
  }
}

function portInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ port, host: "127.0.0.1" });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

function logTail(logFile: string, lines = 30): string {
  if (!existsSync(logFile)) return "(no log)";
  const text = readFileSync(logFile, "utf8").trimEnd().split("\n");
  return `Last lines of ${logFile}:\n${text.slice(-lines).join("\n")}`;
}
