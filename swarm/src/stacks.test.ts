import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { stackCommand, stackLogFile, stackUnit, type StackConfig } from "./stacks.ts";

const CONFIG: StackConfig = {
  repoRoot: "/home/me/code/henry-hub",
  workspace: "/home/me/code/henry-swarm",
  slots: 3,
  portBase: 3100,
  integrationBranch: "swarm/integration",
  baseBranch: "main",
  stackMemoryMax: "5G",
  stackStartTimeoutMinutes: 15,
};

// The systemd unit, its start-up and the memory measurements need a real systemd and a real stack,
// so they are checked on the laptop (SPEC.md, Phase 1 findings); this covers the command line.
describe("stackCommand", () => {
  const env = {
    PATH: "/usr/bin",
    HOME: "/home/me",
    OPENROUTER_API_KEY: "sk-or-secret",
    CFOS_API_PASSWORD: "hunter2",
    GITHUB_TOKEN: "ghp-secret",
  };
  const command = stackCommand(CONFIG, 2, env);

  it("runs run-local in the slot on the slot's port, without the UI watchers", () => {
    const program = command.slice(command.indexOf("--") + 1);
    assert.deepEqual(program.slice(1), [
      "/home/me/code/henry-swarm/slots/slot-2/scripts/run-local.ts",
      "--port",
      "3102",
      "--no-watch",
    ]);
    assert.ok(command.includes("--working-directory=/home/me/code/henry-swarm/slots/slot-2"));
  });

  it("runs as the slot's own capped user service, stopped by SIGINT to its whole cgroup", () => {
    assert.ok(command.includes("--user"));
    assert.ok(command.includes(`--unit=${stackUnit(2)}`));
    assert.ok(command.includes("--property=MemoryMax=5G"));
    assert.ok(command.includes("--property=KillMode=control-group"));
    assert.ok(command.includes("--property=KillSignal=SIGINT"));
    assert.ok(command.includes(`--property=StandardOutput=append:${stackLogFile(CONFIG, 2)}`));
  });

  it("passes only an allowlist of environment variables, never a secret", () => {
    const setenv = command.filter((arg) => arg.startsWith("--setenv="));
    assert.deepEqual(setenv, ["--setenv=PATH=/usr/bin", "--setenv=HOME=/home/me"]);
    assert.doesNotMatch(command.join(" "), /secret|hunter2/);
  });
});
