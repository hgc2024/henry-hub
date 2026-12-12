import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  ensureIntegrationBranch,
  listSlots,
  resetSlot,
  slotEnvironment,
  SlotError,
  slotPath,
  slotStatus,
  updateSlot,
  updateSlots,
  type SlotConfig,
} from "./slots.ts";

const GIT_IDENTITY = {
  GIT_AUTHOR_NAME: "Swarm Test",
  GIT_AUTHOR_EMAIL: "swarm@example.invalid",
  GIT_COMMITTER_NAME: "Swarm Test",
  GIT_COMMITTER_EMAIL: "swarm@example.invalid",
};

function run(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    env: { ...process.env, ...GIT_IDENTITY },
    encoding: "utf8",
  }).trim();
}

/** Commits `files` on the current branch of `repo` and returns the new commit. */
function commit(repo: string, files: Record<string, string>, message: string): string {
  for (const [name, content] of Object.entries(files)) writeFileSync(join(repo, name), content);
  run(repo, "add", "--all");
  run(repo, "commit", "--quiet", "--no-verify", "-m", message);
  return run(repo, "rev-parse", "HEAD");
}

describe("slot manager", () => {
  let root: string;
  let config: SlotConfig;
  let installs: string[];
  const install = async (path: string) => {
    installs.push(path);
    // Stands in for pnpm: an ignored directory, which a reset must keep.
    mkdirSync(join(path, "node_modules"), { recursive: true });
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "swarm-slots-"));
    const repo = join(root, "repo");
    mkdirSync(repo);
    run(repo, "init", "--quiet", "--initial-branch=main");
    commit(repo, { "pnpm-lock.yaml": "lock v1\n", ".gitignore": "node_modules/\n" }, "initial");
    config = {
      repoRoot: repo,
      workspace: join(root, "workspace"),
      slots: 2,
      portBase: 3100,
      integrationBranch: "swarm/integration",
      baseBranch: "main",
    };
    installs = [];
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("creates the integration branch from the base branch only when it is missing", async () => {
    const main = run(config.repoRoot, "rev-parse", "main");
    assert.deepEqual(await ensureIntegrationBranch(config), { tip: main, created: true });
    assert.deepEqual(await ensureIntegrationBranch(config), { tip: main, created: false });
  });

  it("creates every slot once, and changes nothing the second time", async () => {
    const first = await updateSlots(config, install);
    assert.deepEqual(first.map((change) => change.created), [true, true]);
    assert.deepEqual(first.map((change) => change.status.state), ["ready", "ready"]);
    assert.equal(installs.length, 2);
    assert.deepEqual(first.map((change) => change.status.port), [3101, 3102]);

    const second = await updateSlots(config, install);
    for (const change of second) {
      assert.equal(change.created, false);
      assert.equal(change.moved, false);
      assert.equal(change.installed, false);
      assert.equal(change.status.state, "ready");
    }
    assert.equal(installs.length, 2);
  });

  it("moves clean slots to a new integration tip and reinstalls only when the lockfile changed", async () => {
    await updateSlots(config, install);
    const integration = join(root, "integration-work");
    run(config.repoRoot, "worktree", "add", "--quiet", integration, "swarm/integration");

    const docsOnly = commit(integration, { "README.md": "hello\n" }, "docs");
    assert.equal((await slotStatus(config, 1)).state, "stale");
    const moved = await updateSlot(config, 1, install);
    assert.equal(moved.moved, true);
    assert.equal(moved.installed, false);
    assert.equal(moved.status.head, docsOnly);

    commit(integration, { "pnpm-lock.yaml": "lock v2\n" }, "dependency");
    const reinstalled = await updateSlot(config, 1, install);
    assert.equal(reinstalled.installed, true);
    assert.equal(reinstalled.status.state, "ready");
  });

  it("leaves held, dirty and foreign slots alone on update", async () => {
    await updateSlots(config, install);
    run(slotPath(config, 1), "switch", "--quiet", "-c", "swarm/t-001");
    writeFileSync(join(slotPath(config, 2), "scratch.txt"), "work in progress\n");

    const changes = await updateSlots(config, install);
    assert.equal(changes[0].status.state, "held");
    assert.match(changes[0].skipped ?? "", /swarm\/t-001/);
    assert.equal(changes[1].status.state, "dirty");
    assert.ok(changes[1].skipped);
    assert.ok(existsSync(join(slotPath(config, 2), "scratch.txt")));

    const foreign = { ...config, slots: 3 };
    mkdirSync(slotPath(foreign, 3), { recursive: true });
    const status = await slotStatus(foreign, 3);
    assert.equal(status.state, "foreign");
    const change = await updateSlot(foreign, 3, install);
    assert.ok(change.skipped);
  });

  it("recreates a slot whose directory was deleted by hand", async () => {
    await updateSlots(config, install);
    rmSync(slotPath(config, 1), { recursive: true, force: true });
    assert.equal((await slotStatus(config, 1)).state, "missing");
    const change = await updateSlot(config, 1, install);
    assert.equal(change.created, true);
    assert.equal(change.status.state, "ready");
  });

  it("resets a slot, removing untracked files but keeping ignored ones and the ticket's branch", async () => {
    await updateSlots(config, install);
    const path = slotPath(config, 1);
    run(path, "switch", "--quiet", "-c", "swarm/t-002");
    commit(path, { "feature.txt": "agent work\n" }, "agent");
    writeFileSync(join(path, "untracked.txt"), "leftover\n");
    writeFileSync(join(path, "pnpm-lock.yaml"), "edited, uncommitted\n");

    await assert.rejects(resetSlot(config, 1, install), SlotError);

    const change = await resetSlot(config, 1, install, { force: true });
    assert.equal(change.status.state, "ready");
    assert.equal(change.reset, true);
    assert.ok(!existsSync(join(path, "untracked.txt")));
    assert.ok(!existsSync(join(path, "feature.txt")));
    assert.ok(existsSync(join(path, "node_modules")));
    assert.ok(run(config.repoRoot, "rev-parse", "--verify", "swarm/t-002"));
  });

  it("refuses to reset a slot that does not exist", async () => {
    await assert.rejects(resetSlot(config, 1, install), /missing/);
  });

  it("lists every configured slot", async () => {
    await updateSlot(config, 2, install);
    const statuses = await listSlots(config);
    assert.deepEqual(
      statuses.map((status) => [status.id, status.state]),
      [
        [1, "missing"],
        [2, "ready"],
      ],
    );
  });
});

describe("slotEnvironment", () => {
  it("drops the coordinator's secrets and keeps everything else", () => {
    const env = slotEnvironment({ PATH: "/bin", OPENROUTER_API_KEY: "k", CFOS_API_PASSWORD: "p" });
    assert.deepEqual(env, { PATH: "/bin" });
  });
});
