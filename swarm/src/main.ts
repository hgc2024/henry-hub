// `pnpm swarm [command]`: the swarm coordinator's entry point (SPEC.md). Commands arrive phase by
// phase (SPEC.md section 10).

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigError, describeConfig, loadConfig, type SwarmConfig } from "./config.ts";
import { GitError } from "./git.ts";
import {
  ensureIntegrationBranch,
  listSlots,
  pnpmInstall,
  resetSlot,
  SlotError,
  slotIds,
  updateSlots,
  type SlotChange,
  type SlotStatus,
} from "./slots.ts";
import { resetStackData, startStack, stackStatus, stopStack, type StackStatus } from "./stacks.ts";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const USAGE = `Usage: pnpm swarm <command>

Commands:
  config                    Show the settings in use (secrets only as set or not set)
  slots                     Show each slot worktree's state and its local stack's
  slots update              Create missing slots and bring clean ones to the integration tip
  slots reset <n> [--force] Return slot n to a clean checkout of the integration tip
                            (--force: even if a ticket's branch or uncommitted work is there)
  slots start <n>           Start slot n's local stack and wait until it answers
  slots stop <n|all>        Stop slot n's local stack, or every slot's
  slots reset-data <n>      Delete slot n's local instance data (its stack must be stopped)
  help                      Show this message`;

/** A usage mistake: printed with the usage, exit code 2. */
class UsageError extends Error {}

async function main(args: string[]): Promise<number> {
  const [command = "help", ...rest] = args;
  if (command === "help" || command === "--help" || command === "-h") {
    console.log(USAGE);
    return 0;
  }
  const config = loadConfig({ repoRoot: REPO_ROOT });
  switch (command) {
    case "config":
      expectNoMore(rest);
      console.log(describeConfig(config).join("\n"));
      return 0;
    case "slots":
      return slotsCommand(config, rest);
    default:
      throw new UsageError(`Unknown command: ${command}`);
  }
}

async function slotsCommand(config: SwarmConfig, args: string[]): Promise<number> {
  const [action, ...rest] = args;
  if (action === undefined) {
    for (const status of await listSlots(config)) {
      printStatus(status, await stackStatus(config, status.id));
    }
    return 0;
  }
  if (action === "update") {
    expectNoMore(rest);
    const { created } = await ensureIntegrationBranch(config);
    if (created) console.log(`Created ${config.integrationBranch} from ${config.baseBranch}.`);
    const changes = await updateSlots(config, pnpmInstall);
    changes.forEach(printChange);
    return changes.some((change) => change.skipped) ? 1 : 0;
  }
  if (action === "reset") {
    const force = rest.includes("--force");
    const id = slotNumber(config, action, rest.filter((arg) => arg !== "--force"));
    printChange(await resetSlot(config, id, pnpmInstall, { force }));
    return 0;
  }
  if (action === "start") {
    const id = slotNumber(config, action, rest);
    console.log(`Starting slot ${id}'s stack (output in ${(await stackStatus(config, id)).logFile})...`);
    printStack(await startStack(config, id));
    return 0;
  }
  if (action === "stop") {
    const ids = rest.length === 1 && rest[0] === "all" ? slotIds(config) : [slotNumber(config, action, rest)];
    for (const id of ids) printStack(await stopStack(config, id));
    return 0;
  }
  if (action === "reset-data") {
    const id = slotNumber(config, action, rest);
    await resetStackData(config, id);
    console.log(`Deleted slot ${id}'s local instance data.`);
    return 0;
  }
  throw new UsageError(`Unknown slots action: ${action}`);
}

function printStatus(status: SlotStatus, stack: StackStatus): void {
  const head = status.head ? ` ${status.head.slice(0, 8)}` : "";
  const extra = status.branch ?? status.detail;
  console.log(
    `slot ${status.id}  ${status.state.padEnd(7)} stack ${describeStack(stack)}${head}  ${status.path}${extra ? `  (${extra})` : ""}`,
  );
}

function printStack(stack: StackStatus): void {
  console.log(`slot ${stack.id}  stack ${describeStack(stack)}`);
}

function describeStack(stack: StackStatus): string {
  const memory =
    stack.memoryCurrent === undefined
      ? ""
      : ` ${gigabytes(stack.memoryCurrent)} (peak ${gigabytes(stack.memoryPeak ?? 0)})`;
  return `${stack.state.padEnd(8)} :${stack.port}${memory}`;
}

function gigabytes(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function slotNumber(config: SwarmConfig, action: string, args: string[]): number {
  const id = Number(args[0]);
  if (args.length !== 1 || !slotIds(config).includes(id)) {
    throw new UsageError(`slots ${action} takes one slot number from 1 to ${config.slots}.`);
  }
  return id;
}

function printChange(change: SlotChange): void {
  const done = [
    change.reset && "reset to a clean checkout",
    change.created && "created",
    change.moved && "moved to the integration tip",
    change.installed && "installed dependencies",
  ].filter(Boolean);
  const summary = change.skipped
    ? `left alone: ${change.skipped}`
    : done.length > 0
      ? done.join(", ")
      : "unchanged";
  console.log(`slot ${change.status.id}  ${change.status.state.padEnd(7)} ${summary}`);
}

function expectNoMore(args: string[]): void {
  if (args.length > 0) throw new UsageError(`Unexpected arguments: ${args.join(" ")}`);
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  if (error instanceof UsageError) {
    console.error(`${error.message}\n\n${USAGE}`);
    process.exitCode = 2;
  } else if (error instanceof ConfigError || error instanceof SlotError || error instanceof GitError) {
    console.error(error.message);
    process.exitCode = 1;
  } else {
    throw error;
  }
}
