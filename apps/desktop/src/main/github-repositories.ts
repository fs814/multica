import { execFile } from "node:child_process";
import { lstat, mkdir, readFile, readdir, realpath } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import type { GithubAction, GithubCatalog, GithubConflictEdit, GithubMerge, GithubRepository, GithubReview } from "@multica/core/tools";
import { buildToolApps, type ToolApp } from "@multica/core/tools/apps";
import { daemonSpawnEnv } from "./daemon-spawn-env";
import { conflictSnapshot } from "./github-conflict";
import { LocalToolsRunner } from "./local-tools-runner";

const execute = promisify(execFile);
const query = 'query($endCursor:String) { viewer { login repositories(' +
  'first:30, after:$endCursor, affiliations:[OWNER], orderBy:{field:PUSHED_AT,direction:DESC}' +
  ') { pageInfo { hasNextPage endCursor } nodes { nameWithOwner isPrivate isArchived isFork ' +
  'defaultBranchRef { name } parent { nameWithOwner defaultBranchRef { name } } } } } }';
const validName = /^[a-z0-9][a-z0-9-]*\/(?!\.{1,2}$)[a-z0-9_.-]+$/i;

type Remote = {
  nameWithOwner: string; isPrivate: boolean; isArchived: boolean; isFork: boolean;
  defaultBranchRef: { name: string } | null; parent: { nameWithOwner: string; defaultBranchRef: { name: string } | null } | null;
};
type Page = { data: { viewer: { login: string; repositories: { nodes: Remote[] } } } };
type Checkout = { name: string; path: string; branch: string | null };

function environment() {
  return { ...daemonSpawnEnv(process.env), GH_HOST: "github.com", GH_PROMPT_DISABLED: "1",
    GH_NO_UPDATE_NOTIFIER: "1", GH_DEBUG: "", GIT_TERMINAL_PROMPT: "0" };
}

async function readCommand(command: string, args: string[]) {
  const result = await execute(command, args, {
    env: environment(), timeout: 60_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true,
  });
  return args.includes("-z") ? result.stdout : result.stdout.trim();
}

function githubOrigin(url: string) {
  return /^(?:https:\/\/(?:[^/]*@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([a-z0-9-]+\/[a-z0-9_.-]+?)\/?$/i
    .exec(url)?.[1]?.replace(/\.git$/i, "").toLowerCase();
}

async function checkout(path: string): Promise<Checkout | undefined> {
  const [config, head] = await Promise.all(["config", "HEAD"].map(file => readFile(join(path, ".git", file), "utf8")));
  const origin = config?.split(/^\s*\[/m).find(section => /^remote\s+"origin"\]/i.test(section));
  const name = githubOrigin(origin?.match(/^\s*url\s*=\s*"?([^"\s]+)"?\s*$/mi)?.[1] ?? "");
  if (!name) return undefined;
  return { name, path, branch: head?.trim().match(/^ref: refs\/heads\/(.+)$/)?.[1] ?? null };
}

// Bound the search to source directories. Never descend into another checkout or follow links.
async function discover(root: string) {
  const found: Checkout[] = [];
  const pending = [{ path: root, depth: 0 }];
  const skip = new Set(["node_modules", "build", "dist", "target", "vendor", "out"]);
  while (pending.length) {
    await Promise.all(pending.splice(0, 24).map(async ({ path, depth }) => {
      const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
      const git = entries.find(entry => entry.name === ".git");
      if (git) {
        const local = git.isDirectory() && await checkout(path).catch(() => undefined);
        if (local) found.push(local);
        return;
      }
      if (depth < 6) for (const entry of entries) {
        if (entry.isDirectory() && !entry.name.startsWith(".") && !skip.has(entry.name)) {
          pending.push({ path: join(path, entry.name), depth: depth + 1 });
        }
      }
    }));
  }
  return found.sort((a, b) => a.path.localeCompare(b.path));
}

async function tasks(path: string, app?: ToolApp) {
  const scripts = (phase: "build" | "run") =>
    app?.phases.find(group => group.phase === phase)?.scripts.map(script => script.path) ?? [];
  const build = scripts("build");
  const run = scripts("run");
  const files = new Set(await readdir(path));
  if (files.has("package.json")) {
    const pkg = await readFile(join(path, "package.json"), "utf8").then(text => JSON.parse(text)).catch(() => null);
    const manager = files.has("pnpm-lock.yaml") ? "pnpm" : files.has("yarn.lock") ? "yarn" : "npm";
    if (!build.length && pkg?.scripts?.build) build.push(manager + " run build");
    if (!run.length) for (const key of ["start", "dev"]) if (pkg?.scripts?.[key]) run.push(manager + " run " + key);
  }
  if (files.has("Cargo.toml")) {
    if (!build.length) build.push("cargo build");
    if (!run.length) run.push("cargo run");
  }
  if (!build.length && files.has("Makefile")) build.push("make");
  if (!build.length && files.has("go.mod")) build.push("go build ./...");
  if (!run.length && files.has("go.mod") && files.has("main.go")) run.push("go run .");
  return { build, run };
}

async function exists(path: string) {
  return lstat(path).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return false;
    throw error;
  });
}

export class GithubRunner extends LocalToolsRunner {
  private readonly source: string;
  private index = new Map<string, GithubRepository>();
  private branchesByName = new Map<string, string[]>();

  constructor(root?: string, private readonly read = readCommand) {
    super(process.platform, root);
    this.source = dirname(dirname(this.root));
  }

  private async pages<T>(args: string[]): Promise<T[]> {
    try {
      return JSON.parse(await this.read("gh", ["api", "--hostname", "github.com", "--paginate", "--slurp", ...args]));
    } catch {
      throw new Error("Could not load GitHub. Check the network and GitHub CLI (gh auth status), then refresh.");
    }
  }

  async list(): Promise<GithubCatalog> {
    const [pages, locals, catalog] = await Promise.all([
      this.pages<Page>(["graphql", "-f", "query=" + query]),
      discover(this.source),
      this.catalog().catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return { scripts: [] };
        throw error;
      }),
    ]);
    const account = pages[0]?.data.viewer.login;
    if (!account || !pages.every(page => page.data.viewer.login === account)) throw new Error("Invalid GitHub account");
    const apps = buildToolApps(catalog.scripts);
    const repositories = await Promise.all(pages.flatMap(page => page.data.viewer.repositories.nodes).map(async remote => {
      const name = remote.nameWithOwner;
      const key = name.toLowerCase();
      if (!validName.test(name) || key.split("/")[0] !== account.toLowerCase()) throw new Error("Unexpected repository owner");
      const matching = apps.filter(app => app.name.toLowerCase() === key.split("/")[1]);
      const preferred = matching.length === 1 ? join(this.source, matching[0]!.path) : null;
      const local = locals.find(item => item.name === key && item.path === preferred) ?? locals.find(item => item.name === key);
      const path = local?.path ?? (preferred && !(await exists(preferred)) ? preferred : join(this.source, "github", name));
      const app = apps.find(item => item.path === relative(this.source, path).split(sep).join("/"));
      const parent = remote.isFork && remote.parent?.nameWithOwner;
      return {
        name, private: remote.isPrivate, archived: remote.isArchived,
        parent: parent && validName.test(parent) ? parent : null,
        originalBranch: remote.parent?.defaultBranchRef?.name ?? null,
        defaultBranch: remote.defaultBranchRef?.name ?? null,
        path, cloned: !!local, localBranch: local?.branch ?? null,
        ...(local ? await tasks(path, app) : { build: [], run: [] }),
      };
    }));
    this.index = new Map(repositories.map(repo => [repo.name, repo]));
    this.branchesByName.clear();
    return { account, repositories };
  }

  private lookup(name: string) {
    const repo = this.index.get(name);
    if (!repo) throw new Error("Unknown repository. Refresh GitHub.");
    return repo;
  }

  async branches(name: string, upstream = false) {
    const repo = this.lookup(name);
    const source = upstream ? repo.parent : name;
    if (!source) throw new Error("No original repository");
    const pages = await this.pages<{ name: string }[]>(["repos/" + source + "/branches?per_page=100"]);
    const branches = pages.flat().map(branch => branch.name);
    if (this.index.get(name) !== repo) throw new Error("Repository changed. Reopen the branch list.");
    this.branchesByName.set(source, branches);
    return branches;
  }

  async mergeState(name: string): Promise<GithubMerge | null> {
    const repo = this.lookup(name);
    const cwd = repo.path;
    if (!repo.cloned || !repo.parent || !(await exists(join(cwd, ".git", "MERGE_HEAD")))) return null;
    const git = (...args: string[]) => this.read("git", ["-C", cwd, ...args]);
    // A separate local ref survives restarts and background fetches that replace FETCH_HEAD.
    const head = await git("rev-parse", "--verify", "MERGE_HEAD");
    const original = await git("rev-parse", "--verify", "refs/multica/original/" + repo.parent).catch(() => null);
    if (head !== original) return null;
    const entries = new Map<string, GithubMerge["conflicts"][number]>();
    for (const record of (await git("ls-files", "--unmerged", "-z")).split("\0")) {
      if (!record) continue;
      const match = /^\d+ [0-9a-f]+ ([123])\t([\s\S]+)$/.exec(record);
      if (!match) throw new Error("Invalid merge index");
      const path = match[2]!;
      const entry = entries.get(path) ?? { path, local: false, original: false };
      if (match[1] === "2") entry.local = true;
      if (match[1] === "3") entry.original = true;
      entries.set(path, entry);
    }
    const staged = (await git("diff", "--cached", "--diff-filter=u", "--name-only", "-z")).split("\0").filter(Boolean);
    return { head, conflicts: [...entries.values()], staged };
  }

  private async agentConflict(name: string, branch: string, head: string, file: string) {
    const repo = this.lookup(name);
    await this.verifyCheckout(repo, branch);
    const state = await this.mergeState(name);
    if (!state || state.head !== head || !state.conflicts.some(item => item.path === file && item.local && item.original)) {
      throw new Error("Select a current conflict with both local and original versions.");
    }
    return conflictSnapshot(repo.path, file);
  }

  async conflictInput(name: string, branch: string, head: string, file: string) {
    return (await this.agentConflict(name, branch, head, file)).input;
  }

  async applyConflict(name: string, branch: string, head: string, edit: GithubConflictEdit) {
    return this.startRun(name, async () => {
      const snapshot = await this.agentConflict(name, branch, head, edit.file);
      await snapshot.apply(edit.version, edit.replacements);
      const args = await this.resolution(name, "stage", edit.file, head);
      return { command: "git", args, cwd: this.lookup(name).path, env: environment() };
    }, "stage · " + branch);
  }

  private async resolution(name: string, action: GithubAction, file?: string, mergeHead?: string) {
    const state = await this.mergeState(name);
    if (!state || state.head !== mergeHead) throw new Error("The upstream merge changed. Refresh the conflict list.");
    if (action === "abort") return ["merge", "--abort"];
    if (action === "finish") {
      if (state.conflicts.length) throw new Error("Resolve every conflict before finishing the merge.");
      return ["commit", "--no-edit"];
    }
    const entry = state.conflicts.find(item => item.path === file);
    if (!entry || !file) throw new Error("Choose a currently conflicted file.");
    // File names come from Git's NUL-delimited index. Treat even wildcards and leading colons literally.
    if (action === "stage") {
      try {
        await this.read("git", ["-C", this.lookup(name).path, "--literal-pathspecs", "diff", "--check", "--", file]);
      } catch {
        throw new Error("Check the edited file for conflict markers or whitespace errors before staging.");
      }
      return ["--literal-pathspecs", "add", "--", file];
    }
    if (action !== "ours" && action !== "theirs") throw new Error("Invalid conflict resolution");
    if (!(action === "ours" ? entry.local : entry.original)) return ["--literal-pathspecs", "rm", "--", file];
    return ["--literal-pathspecs", "restore", "--source=" + (action === "ours" ? "HEAD" : state.head),
      "--staged", "--worktree", "--", file];
  }

  private async verifyCheckout(repo: GithubRepository, branch: string) {
    const cwd = repo.path;
    if (!repo.cloned || await realpath(cwd) !== join(await realpath(this.source), relative(this.source, cwd))) {
      throw new Error("Invalid checkout path");
    }
    const origin = await this.read("git", ["-C", cwd, "remote", "get-url", "origin"]);
    if (githubOrigin(origin) !== repo.name.toLowerCase()
        || await this.read("git", ["-C", cwd, "branch", "--show-current"]) !== branch) {
      throw new Error("Local origin or branch differs. Refresh GitHub and select the checked-out branch.");
    }
    return origin;
  }

  private async requireIdleGit(cwd: string) {
    const gitFiles = await readdir(join(cwd, ".git"));
    if (["MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD", "REVERT_HEAD", "sequencer"].some(file => gitFiles.includes(file))) {
      throw new Error("Finish the active Git operation first.");
    }
  }

  private async verifyPushTarget(repo: GithubRepository) {
    if (repo.archived) throw new Error("This repository is archived.");
    const urls = await this.read("git", ["-C", repo.path, "remote", "get-url", "--push", "--all", "origin"]);
    if (urls.includes("\n") || githubOrigin(urls) !== repo.name.toLowerCase()) {
      throw new Error("The origin push destination does not match this GitHub repository.");
    }
  }

  async review(name: string, branch: string) {
    const repo = this.lookup(name);
    await this.verifyCheckout(repo, branch);
    return this.readReview(repo, branch);
  }

  private async readReview(repo: GithubRepository, branch: string): Promise<GithubReview> {
    if (!branch || repo.localBranch !== branch) throw new Error("Refresh the checked-out branch.");
    await this.requireIdleGit(repo.path);
    await this.verifyPushTarget(repo);
    const git = (...args: string[]) => this.read("git", ["-C", repo.path, ...args]);
    const head = await git("rev-parse", "--verify", "HEAD").catch(() => "");
    const tree = await git("write-tree");
    const status = await git("status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all");
    const review: GithubReview = { revision: head + ":" + tree, staged: [], unstaged: [] };
    for (const record of status.split("\0")) {
      if (!record) continue;
      if (record[0] !== " " && record[0] !== "?") review.staged.push(record.slice(3));
      if (record[1] !== " ") review.unstaged.push(record.slice(3));
    }
    return review;
  }

  async start(name: string, action: GithubAction, branch: string, task?: string, revision?: string) {
    const repo = this.lookup(name);
    const localTask = action === "build" || action === "run";
    if (typeof branch !== "string" || !branch || branch.startsWith("-")) throw new Error("Invalid branch");
    if (action === "upstream") {
      if (!repo.parent || typeof task !== "string" || !task || task.startsWith("-")) throw new Error("Select an original branch.");
      if (task !== repo.originalBranch && !(this.branchesByName.get(repo.parent) ?? await this.branches(name, true)).includes(task)) {
        throw new Error("Unknown original branch.");
      }
    }
    if (["clone", "sync", "pull"].includes(action) && branch !== repo.defaultBranch) {
      const names = this.branchesByName.get(name) ?? await this.branches(name);
      if (!names.includes(branch)) throw new Error("Choose an existing GitHub branch.");
    }
    if (localTask && (!task || !repo[action].includes(task))) throw new Error("Unknown build or run task");
    return this.startRun(name, async () => {
      const env: NodeJS.ProcessEnv = environment();
      if (action === "sync") {
        if (!repo.parent || repo.archived) throw new Error("Only writable forks can sync");
        return { command: "gh", args: ["repo", "sync", name, "--source", repo.parent, "--branch", branch], cwd: this.source, env };
      }
      if (action === "clone" && !repo.cloned) {
        await mkdir(this.source, { recursive: true });
        const root = await realpath(this.source);
        let cwd = root;
        for (const segment of relative(this.source, dirname(repo.path)).split(sep)) {
          cwd = join(cwd, segment);
          if (!(await exists(cwd))) await mkdir(cwd);
          if (!(await lstat(cwd)).isDirectory() || await exists(join(cwd, ".git"))) throw new Error("Unsafe clone destination");
        }
        if (await exists(repo.path)) throw new Error("Destination already exists. Refresh GitHub.");
        return { command: "gh", args: ["repo", "clone", name, repo.path, "--", "--branch", branch], cwd, env };
      }
      const cwd = repo.path;
      const origin = await this.verifyCheckout(repo, branch);
      if (["ours", "theirs", "stage", "finish", "abort"].includes(action)) {
        return { command: "git", args: await this.resolution(name, action, task, revision), cwd, env };
      }
      if (action === "include" || action === "publish") {
        const review = await this.readReview(repo, branch);
        if (review.revision !== revision) throw new Error("The commit or staged files changed. Refresh and review again.");
        if (action === "include") {
          if (!task || !review.unstaged.includes(task)) throw new Error("Choose a changed file from the review.");
          return { command: "git", args: ["--literal-pathspecs", "add", "--", task], cwd, env };
        }
        const [head, tree] = revision.split(":");
        let target = head;
        if (review.staged.length) {
          if (typeof task !== "string" || !task.trim() || task.includes("\0")) throw new Error("Enter a commit message.");
          await this.read("git", ["-C", cwd, "commit", "-m", task.trim()]);
          // A hook can change the index or branch. Only publish the tree and parent reviewed in the UI.
          await this.verifyCheckout(repo, branch);
          await this.verifyPushTarget(repo);
          const [commit, committedTree, parent] = (await this.read("git", ["-C", cwd, "log", "-1", "--format=%H:%T:%P"])).split(":");
          if (committedTree !== tree || parent !== head) throw new Error("Local commit differs from the review. Check it before pushing.");
          target = commit;
        } else if (task) {
          throw new Error("No staged changes. Refresh to push existing commits.");
        }
        if (!target || !/^[0-9a-f]{40,64}$/.test(target)) throw new Error("No local commit to push.");
        return { command: "git", args: ["-c", "remote.origin.mirror=false", "push", "--no-follow-tags",
          "--recurse-submodules=no", "origin", target + ":refs/heads/" + branch], cwd, env };
      }
      if (await exists(join(cwd, ".git", "MERGE_HEAD"))) throw new Error("Finish the active merge first.");
      if (action === "pull" || action === "upstream") {
        await this.requireIdleGit(cwd);
        if (await this.read("git", ["-C", cwd, "status", "--porcelain"])) throw new Error("Local changes detected. Commit or stash before updating.");
        if (action === "upstream") {
          const url = (origin.startsWith("https://") ? "https://github.com/" : "git@github.com:") + repo.parent + ".git";
          const refspec = "refs/heads/" + task + ":refs/multica/original/" + repo.parent;
          return { command: "git", args: ["pull", "--no-rebase", "--ff", "--no-squash", "--no-autostash",
            "--no-edit", "--no-recurse-submodules", "--no-tags", url, refspec], cwd, env };
        }
        return { command: "git", args: ["pull", "--ff-only", "origin", branch], cwd, env };
      }
      if (!localTask || !task) throw new Error("Invalid repository action");
      delete env.GH_TOKEN;
      delete env.GITHUB_TOKEN;
      if (/\.(sh|bash|zsh|cmd|bat|ps1)$/i.test(task)) return { ...await this.prepareScript(task), env };
      const [command, ...args] = task.split(" ");
      return { command: command!, args, cwd, env };
    }, localTask ? task : action + " · " + (action === "upstream" ? task + " → " : "") + branch);
  }
}

