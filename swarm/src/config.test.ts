import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { ConfigError, describeConfig, loadConfig, slotPort } from "./config.ts";

const REPO = "/home/me/code/henry-hub";

describe("loadConfig", () => {
  it("uses the defaults when nothing is set", () => {
    const config = loadConfig({ repoRoot: REPO, env: {}, envFileText: "" });
    assert.equal(config.workspace, "/home/me/code/henry-swarm");
    assert.equal(config.slots, 3);
    assert.equal(config.maxWorkers, 2);
    assert.equal(config.portBase, 3100);
    assert.equal(config.uiPort, 4000);
    assert.equal(config.integrationBranch, "swarm/integration");
    assert.equal(config.openRouterApiKey, undefined);
    assert.equal(config.cfosApiPassword, undefined);
    assert.equal(slotPort(config, 2), 3102);
    assert.equal(config.baseBranch, "main");
    assert.equal(config.stackMemoryMax, "6G");
    assert.equal(config.stackStartTimeoutMinutes, 15);
  });

  it("rejects a stack memory cap systemd would not read as a size", () => {
    assert.throws(
      () => loadConfig({ repoRoot: REPO, env: { SWARM_STACK_MEMORY_MAX: "6GB" }, envFileText: "" }),
      /SWARM_STACK_MEMORY_MAX/,
    );
    const config = loadConfig({ repoRoot: REPO, env: { SWARM_STACK_MEMORY_MAX: "3500M" }, envFileText: "" });
    assert.equal(config.stackMemoryMax, "3500M");
  });

  it("reads the settings file, with the shell winning and empty values counting as unset", () => {
    const config = loadConfig({
      repoRoot: REPO,
      env: { SWARM_SLOTS: "2", SWARM_MAX_WORKERS: "" },
      envFileText: "SWARM_SLOTS=5\nSWARM_MAX_WORKERS=1\nSWARM_AGENT_MODEL=openrouter/x/y\nOPENROUTER_API_KEY=\n",
    });
    assert.equal(config.slots, 2);
    assert.equal(config.maxWorkers, 1);
    assert.equal(config.agentModel, "openrouter/x/y");
    assert.equal(config.openRouterApiKey, undefined);
  });

  it("resolves a relative workspace against the repository", () => {
    const config = loadConfig({ repoRoot: REPO, env: { SWARM_WORKSPACE: "../elsewhere" }, envFileText: "" });
    assert.equal(config.workspace, "/home/me/code/elsewhere");
  });

  it("lists every invalid setting at once", () => {
    assert.throws(
      () =>
        loadConfig({
          repoRoot: REPO,
          env: {
            SWARM_SLOTS: "two",
            SWARM_MAX_WORKERS: "4",
            SWARM_WORKSPACE: "state",
            SWARM_UI_PORT: "3101",
          },
          envFileText: "",
        }),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError);
        assert.equal(error.problems.length, 4);
        assert.match(error.problems[0], /SWARM_SLOTS/);
        assert.match(error.problems[1], /cannot exceed/);
        assert.match(error.problems[2], /one of the slots' ports/);
        assert.match(error.problems[3], /outside the repository/);
        return true;
      },
    );
  });

  it("rejects the repository itself as the workspace", () => {
    assert.throws(
      () => loadConfig({ repoRoot: REPO, env: { SWARM_WORKSPACE: REPO }, envFileText: "" }),
      ConfigError,
    );
  });

  describe("with a settings file on disk", () => {
    const root = mkdtempSync(join(tmpdir(), "swarm-config-"));
    after(() => rmSync(root, { recursive: true, force: true }));

    it("reads swarm/.env under the repository", () => {
      mkdirSync(join(root, "swarm"));
      writeFileSync(join(root, "swarm", ".env"), "SWARM_UI_PORT=4100\n");
      const config = loadConfig({ repoRoot: root, env: {} });
      assert.equal(config.uiPort, 4100);
    });
  });
});

describe("describeConfig", () => {
  it("never shows a secret's value", () => {
    const config = loadConfig({
      repoRoot: REPO,
      env: { OPENROUTER_API_KEY: "sk-or-very-secret", CFOS_API_PASSWORD: "hunter2" },
      envFileText: "",
    });
    const text = describeConfig(config).join("\n");
    assert.doesNotMatch(text, /very-secret|hunter2/);
    assert.match(text, /OPENROUTER_API_KEY\s+\(set\)/);
    assert.match(text, /CFOS_API_PASSWORD\s+\(set\)/);
  });
});
