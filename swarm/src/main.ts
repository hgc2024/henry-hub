// `pnpm swarm [command]`: the swarm coordinator's entry point (SPEC.md). Commands arrive phase by
// phase (SPEC.md section 10); so far only `config` exists.

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigError, describeConfig, loadConfig } from "./config.ts";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const USAGE = `Usage: pnpm swarm <command>

Commands:
  config    Show the settings in use (secrets only as set or not set)
  help      Show this message`;

function main(args: string[]): number {
  const [command = "help", ...rest] = args;
  if (command === "help" || command === "--help" || command === "-h") {
    console.log(USAGE);
    return 0;
  }
  if (rest.length > 0) {
    console.error(`Unexpected arguments: ${rest.join(" ")}\n\n${USAGE}`);
    return 2;
  }
  if (command === "config") {
    try {
      console.log(describeConfig(loadConfig({ repoRoot: REPO_ROOT })).join("\n"));
      return 0;
    } catch (error) {
      if (error instanceof ConfigError) {
        console.error(error.message);
        return 1;
      }
      throw error;
    }
  }
  console.error(`Unknown command: ${command}\n\n${USAGE}`);
  return 2;
}

process.exitCode = main(process.argv.slice(2));
