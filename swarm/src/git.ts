// Runs git as a child process. Never through a shell: arguments go to git as they are.

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** A git command that exited non-zero, with what it wrote to stderr. */
export class GitError extends Error {
  /** The git arguments that failed. */
  readonly args: string[];
  /** git's stderr, trimmed. */
  readonly stderr: string;

  constructor(args: string[], stderr: string) {
    super(`git ${args.join(" ")} failed${stderr ? `: ${stderr}` : ""}`);
    this.name = "GitError";
    this.args = args;
    this.stderr = stderr;
  }
}

/** Runs `git -C <cwd> <args>` and returns its stdout with the trailing newline removed. */
export async function git(cwd: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], {
      // Never wait on a credential prompt: nothing here talks to a remote.
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      maxBuffer: 64 * 1024 * 1024,
    });
    return stdout.replace(/\n$/, "");
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr?.trim() ?? "";
    throw new GitError(args, stderr || String(error));
  }
}

/** The commit `ref` names, or undefined when it names none. */
export async function resolveCommit(cwd: string, ref: string): Promise<string | undefined> {
  try {
    return await git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  } catch {
    return undefined;
  }
}
