// Git worktrees: give a subagent its own checkout so its edits never collide with the main session's files.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface Worktree {
  root: string;
  path: string;
  branch: string;
  base: string;
}

async function git(args: string[], cwd: string): Promise<{ code: number; out: string; err: string }> {
  const p = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, out: out.trim(), err: err.trim() };
}

export async function createWorktree(cwd: string, name: string): Promise<Worktree> {
  const top = await git(["rev-parse", "--show-toplevel"], cwd);
  if (top.code !== 0) throw new Error("Worktree isolation needs a git repository.");
  const root = top.out.replace(/\//g, process.platform === "win32" ? "\\" : "/");
  const head = await git(["rev-parse", "HEAD"], root);
  if (head.code !== 0) throw new Error("Worktree isolation needs at least one commit.");
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "task";
  const id = `${slug}-${Date.now().toString(36)}`;
  const path = join(root, ".localcoder", "worktrees", id);
  const branch = `localcoder/${id}`;
  // keep worktrees out of `git status` without touching the project's .gitignore
  const exclude = join(root, ".git", "info", "exclude");
  if (existsSync(join(root, ".git", "info")) && !readFileSync(exclude, "utf8").includes(".localcoder/worktrees/")) appendFileSync(exclude, "\n.localcoder/worktrees/\n");
  const add = await git(["worktree", "add", "-b", branch, path, "HEAD"], root);
  if (add.code !== 0) throw new Error(`git worktree add failed: ${add.err}`);
  return { root, path, branch, base: head.out };
}

/** Remove the worktree if the subagent changed nothing; otherwise keep it and describe where the work is. */
export async function finishWorktree(wt: Worktree): Promise<string> {
  const status = await git(["status", "--porcelain"], wt.path);
  const commits = await git(["rev-list", "--count", `${wt.base}..HEAD`], wt.path);
  const dirty = status.out.length > 0;
  const ahead = Number(commits.out || 0);
  if (!dirty && ahead === 0) {
    await git(["worktree", "remove", "--force", wt.path], wt.root);
    await git(["branch", "-D", wt.branch], wt.root);
    return "The worktree had no changes and was removed.";
  }
  const files = status.out
    .split("\n")
    .filter(Boolean)
    .map((l) => l.slice(3))
    .slice(0, 30);
  return [
    `The subagent's work is kept in worktree ${wt.path} on branch ${wt.branch}.`,
    dirty ? `Uncommitted changes: ${files.join(", ")}` : "",
    ahead ? `${ahead} new commit(s) on the branch.` : "",
    `Merge with: git merge ${wt.branch} (commit inside the worktree first), or inspect with: git -C "${wt.path}" diff`,
  ]
    .filter(Boolean)
    .join("\n");
}
