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

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const USAGE = `Usage: pnpm swarm <command>

Commands:
  config                    Show the settings in use (secrets only as set or not set)
  slots                     Show each slot worktree's state
  slots update              Create missing slots and bring clean ones to the integration tip
  slots reset <n> [--force] Return slot n to a clean checkout of the integration tip
                            (--force: even if a ticket's branch or uncommitted work is there)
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
    printStatuses(await listSlots(config));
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
    const positional = rest.filter((arg) => arg !== "--force");
    const id = Number(positional[0]);
    if (positional.length !== 1 || !slotIds(config).includes(id)) {
      throw new UsageError(`slots reset takes one slot number from 1 to ${config.slots}.`);
    }
    printChange(await resetSlot(config, id, pnpmInstall, { force }));
    return 0;
  }
  throw new UsageError(`Unknown slots action: ${action}`);
}

function printStatuses(statuses: SlotStatus[]): void {
  for (const status of statuses) {
    const head = status.head ? ` ${status.head.slice(0, 8)}` : "";
    const extra = status.branch ?? status.detail;
    console.log(
      `slot ${status.id}  ${status.state.padEnd(7)} :${status.port}${head}  ${status.path}${extra ? `  (${extra})` : ""}`,
    );
  }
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
