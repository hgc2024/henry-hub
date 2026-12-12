// The coordinator's settings: `swarm/.env` (from `swarm/.env.example`), with values already set in
// the shell winning, as with the repo's `.dev.vars`. An empty value counts as unset.
//
// The two secrets are held here but never shown: `describeConfig` reports only whether each is set.

import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parseEnv } from "node:util";

/** The coordinator's settings, validated. */
export type SwarmConfig = {
  /** The main checkout the coordinator runs from. */
  repoRoot: string;
  /** The settings file read, whether or not it exists. */
  envFile: string;
  /** Given to OpenCode and the vision check only. Undefined when unset. */
  openRouterApiKey: string | undefined;
  /** The agents' model, as OpenCode names it (`provider/model`). */
  agentModel: string;
  /** The vision check's model, as OpenRouter names it. */
  vlmModel: string;
  /** The dashboard's port, on 127.0.0.1. */
  uiPort: number;
  /** Where slot worktrees and coordinator state live; absolute, outside the repository. */
  workspace: string;
  /** How many slot worktrees exist. */
  slots: number;
  /** How many agents run at once, 1 to `slots`. */
  maxWorkers: number;
  /** Slot n serves its local stack on `portBase + n`. */
  portBase: number;
  /** Agent attempts per ticket before it fails. */
  maxAttempts: number;
  /** A ticket fails after running this long. */
  ticketTimeoutMinutes: number;
  /** Tickets branch from this branch and fast-forward into it. */
  integrationBranch: string;
  /** The repository's main branch: the integration branch starts from it and is promoted into it. */
  baseBranch: string;
  /** systemd's `MemoryMax` for each slot's local stack, such as `4G`. */
  stackMemoryMax: string;
  /** A slot's stack fails to start if its port does not answer within this long. */
  stackStartTimeoutMinutes: number;
  /** The password of each slot's local test account. Undefined when unset. */
  cfosApiPassword: string | undefined;
};

/** Raised with every invalid setting at once, so one run shows them all. */
export class ConfigError extends Error {
  /** One line per invalid setting. */
  readonly problems: string[];

  constructor(problems: string[]) {
    super(`Invalid swarm settings:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    this.name = "ConfigError";
    this.problems = problems;
  }
}

/** Where `loadConfig` reads from; each part can be replaced in tests. */
export type ConfigSources = {
  /** The main checkout. */
  repoRoot: string;
  /** The shell's environment. Defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** The settings file's text, instead of reading `swarm/.env`. */
  envFileText?: string;
};

/** Reads and validates the settings, throwing a `ConfigError` that lists every problem. */
export function loadConfig(sources: ConfigSources): SwarmConfig {
  const repoRoot = resolve(sources.repoRoot);
  const envFile = join(repoRoot, "swarm", ".env");
  const fileText =
    sources.envFileText ?? (existsSync(envFile) ? readFileSync(envFile, "utf8") : "");
  const fromFile = parseEnv(fileText);
  const shell = sources.env ?? process.env;

  const get = (name: string): string | undefined => {
    const value = shell[name] || fromFile[name];
    return value === undefined || value.trim() === "" ? undefined : value.trim();
  };

  const problems: string[] = [];
  const integer = (name: string, fallback: number, min: number, max: number): number => {
    const raw = get(name);
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min || value > max) {
      problems.push(`${name} must be a whole number from ${min} to ${max}, not "${raw}".`);
      return fallback;
    }
    return value;
  };

  const slots = integer("SWARM_SLOTS", 3, 1, 9);
  const maxWorkers = integer("SWARM_MAX_WORKERS", 2, 1, 9);
  if (maxWorkers > slots) {
    problems.push(`SWARM_MAX_WORKERS (${maxWorkers}) cannot exceed SWARM_SLOTS (${slots}).`);
  }
  const portBase = integer("SWARM_PORT_BASE", 3100, 1024, 65_000);
  const uiPort = integer("SWARM_UI_PORT", 4000, 1024, 65_535);
  if (uiPort > portBase && uiPort <= portBase + slots) {
    problems.push(`SWARM_UI_PORT (${uiPort}) is one of the slots' ports.`);
  }

  const stackMemoryMax = get("SWARM_STACK_MEMORY_MAX") ?? "6G";
  if (!/^[1-9]\d*[KMG]$/.test(stackMemoryMax)) {
    problems.push(`SWARM_STACK_MEMORY_MAX must be a size such as 4G or 3500M, not "${stackMemoryMax}".`);
  }

  const workspaceSetting = get("SWARM_WORKSPACE");
  const workspace = workspaceSetting
    ? resolve(repoRoot, workspaceSetting)
    : join(dirname(repoRoot), "henry-swarm");
  if (isInside(repoRoot, workspace)) {
    problems.push(`SWARM_WORKSPACE (${workspace}) must be outside the repository.`);
  }

  const config: SwarmConfig = {
    repoRoot,
    envFile,
    openRouterApiKey: get("OPENROUTER_API_KEY"),
    agentModel: get("SWARM_AGENT_MODEL") ?? "openrouter/anthropic/claude-sonnet-5.5",
    vlmModel: get("SWARM_VLM_MODEL") ?? "anthropic/claude-sonnet-5.5",
    uiPort,
    workspace,
    slots,
    maxWorkers,
    portBase,
    maxAttempts: integer("SWARM_MAX_ATTEMPTS", 3, 1, 10),
    ticketTimeoutMinutes: integer("SWARM_TICKET_TIMEOUT_MINUTES", 45, 1, 24 * 60),
    integrationBranch: get("SWARM_INTEGRATION_BRANCH") ?? "swarm/integration",
    baseBranch: get("SWARM_BASE_BRANCH") ?? "main",
    stackMemoryMax,
    stackStartTimeoutMinutes: integer("SWARM_STACK_START_TIMEOUT_MINUTES", 15, 1, 120),
    cfosApiPassword: get("CFOS_API_PASSWORD"),
  };

  if (problems.length > 0) throw new ConfigError(problems);
  return config;
}

/** The port slot `slot` (1-based) serves its local stack on. */
export function slotPort(config: SwarmConfig, slot: number): number {
  return config.portBase + slot;
}

/** The settings as printable lines, with each secret shown only as set or not. */
export function describeConfig(config: SwarmConfig): string[] {
  const envFileNote = existsSync(config.envFile) ? "" : " (missing: using defaults)";
  return [
    `settings file          ${config.envFile}${envFileNote}`,
    `OPENROUTER_API_KEY     ${secret(config.openRouterApiKey)}`,
    `CFOS_API_PASSWORD      ${secret(config.cfosApiPassword)}`,
    `agent model            ${config.agentModel}`,
    `vision model           ${config.vlmModel}`,
    `dashboard              http://127.0.0.1:${config.uiPort}`,
    `workspace              ${config.workspace}`,
    `slots                  ${config.slots} (ports ${slotPort(config, 1)}-${slotPort(config, config.slots)})`,
    `max workers            ${config.maxWorkers}`,
    `stack memory cap       ${config.stackMemoryMax} each (start timeout ${config.stackStartTimeoutMinutes} min)`,
    `max attempts           ${config.maxAttempts}`,
    `ticket timeout         ${config.ticketTimeoutMinutes} min`,
    `integration branch     ${config.integrationBranch} (from ${config.baseBranch})`,
  ];
}

function secret(value: string | undefined): string {
  return value ? "(set)" : "(not set)";
}

function isInside(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
}
