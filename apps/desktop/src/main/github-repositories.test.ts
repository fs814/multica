// @vitest-environment node
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GithubRunner } from "./github-repositories";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async importOriginal => ({
  ...await importOriginal<typeof import("node:child_process")>(), spawn,
}));

const fork = { nameWithOwner: "alice/editor", isPrivate: true, isFork: true, isArchived: false,
  parent: { nameWithOwner: "org/editor", defaultBranchRef: { name: "trunk" } }, defaultBranchRef: { name: "main" } };
const other = { ...fork, nameWithOwner: "alice/app", isFork: false, parent: null };
const page = (repo: typeof fork | typeof other) => ({ data: { viewer: { login: "alice", repositories: { nodes: [repo] } } } });
let source: string;
let scripts: string;
let path: string;
let runner: GithubRunner;
let dirty: boolean;
let conflicts: string;
let mergeHead: string;
let origin: string;
let pushTarget: string;
let status: string;
let committed: string;
const head = "a".repeat(40);
const tree = "b".repeat(40);
const next = "c".repeat(40);
const revision = head + ":" + tree;
const commit = vi.fn();

beforeEach(async () => {
  source = await mkdtemp(join(tmpdir(), "multica-github-"));
  const root = join(source, "Settings", "macbuild");
  scripts = join(root, "apps", "editor");
  path = join(source, "apps", "editor");
  await mkdir(scripts, { recursive: true });
  await writeFile(join(scripts, "build_editor.sh"), "#!/bin/bash\n");
  origin = "git@github.com:alice/editor.git";
  pushTarget = origin;
  status = "";
  committed = [next, tree, head].join(":");
  commit.mockReset().mockReturnValue("done");
  dirty = false;
  conflicts = "";
  mergeHead = "abc123";
  spawn.mockReset().mockImplementation(() => {
    const child = new EventEmitter();
    queueMicrotask(() => child.emit("close", 0));
    return child;
  });
  runner = new GithubRunner(root, async (command, args) => {
    if (command === "gh" && args.includes("graphql")) return JSON.stringify([page(fork), page(other)]);
    if (command === "gh" && args.at(-1)?.includes("/branches?")) return '[[{"name":"main"}],[{"name":"release/1"}]]';
    if (command === "git" && args.includes("remote")) return args.includes("--push") ? pushTarget : origin;
    if (command === "git" && args.includes("--porcelain=v1")) return status;
    if (command === "git" && args.includes("write-tree")) return tree;
    if (command === "git" && args.includes("rev-parse") && args.includes("HEAD")) return head;
    if (command === "git" && args.includes("commit")) return commit(args);
    if (command === "git" && args.includes("log")) return committed;
    if (command === "git" && args.includes("branch")) return "main";
    if (command === "git" && args.includes("status")) return dirty ? " M file" : "";
    if (command === "git" && args.includes("rev-parse")) return args.includes("MERGE_HEAD") ? mergeHead : "abc123";
    if (command === "git" && args.includes("ls-files")) return conflicts;
    if (command === "git" && args.includes("--cached")) return "staged.txt\0";
    if (command === "git" && args.includes("--check")) return "";
    throw new Error("Unexpected read");
  });
});

afterEach(async () => {
  await runner.stopAll();
  await rm(source, { recursive: true, force: true });
});

async function checkout(url: string) {
  await mkdir(join(path, ".git"), { recursive: true });
  await writeFile(join(path, ".git", "config"), '[remote "origin"]\n url = ' + url + '\n');
  await writeFile(join(path, ".git", "HEAD"), "ref: refs/heads/main\n");
  await writeFile(join(path, "package.json"), '{"scripts":{"dev":"example"}}');
}

it("joins all owned pages and syncs only the selected existing fork branch with its own parent", async () => {
  const catalog = await runner.list();
  expect(catalog.repositories).toHaveLength(2);
  expect(catalog.repositories[0]).toMatchObject({ private: true, parent: "org/editor", path, cloned: false });
  await expect(runner.branches("alice/editor")).resolves.toEqual(["main", "release/1"]);
  await expect(runner.start("alice/app", "sync", "main")).rejects.toThrow("fork");
  await expect(runner.start("alice/editor", "sync", "unknown")).rejects.toThrow("existing");
  await expect(runner.start("other/editor", "sync", "main")).rejects.toThrow("Unknown");
  await expect(runner.start("alice/editor", "sync", "--force")).rejects.toThrow("Invalid");
  expect(spawn).not.toHaveBeenCalled();
  await runner.start("alice/editor", "sync", "release/1");
  expect(spawn).toHaveBeenCalledWith("gh", ["repo", "sync", "alice/editor", "--source", "org/editor", "--branch", "release/1"],
    expect.objectContaining({ shell: false }));
});

it("uses the Settings destination, refuses occupied paths and ignores same-name upstream checkouts", async () => {
  await runner.list();
  await runner.start("alice/editor", "clone", "main");
  expect(spawn.mock.calls[0]?.[1]).toEqual(["repo", "clone", "alice/editor", path, "--", "--branch", "main"]);
  await checkout("https://github.com/org/editor.git");
  await expect(runner.start("alice/editor", "clone", "main")).rejects.toThrow("exists");
  expect((await runner.list()).repositories[0]).toMatchObject({ cloned: false, path: join(source, "github", "alice", "editor") });
});

it.skipIf(process.platform === "win32")("rejects symlink clone destinations", async () => {
  await runner.list();
  await symlink(scripts, join(source, "apps"));
  await expect(runner.start("alice/editor", "clone", "main")).rejects.toThrow("Unsafe");
  expect(spawn).not.toHaveBeenCalled();
});

it.skipIf(process.platform === "win32")("uses only approved Settings and manifest tasks on the matching local branch", async () => {
  await checkout(origin);
  expect((await runner.list()).repositories[0]).toMatchObject({
    cloned: true, localBranch: "main", build: ["apps/editor/build_editor.sh"], run: ["npm run dev"],
  });
  await expect(runner.start("alice/editor", "run", "main", "npm run other")).rejects.toThrow("Unknown");
  await expect(runner.start("alice/editor", "run", "release/1", "npm run dev")).rejects.toThrow("differs");
  await runner.start("alice/editor", "build", "main", "apps/editor/build_editor.sh");
  expect(spawn.mock.calls[0]?.[0]).toBe("/bin/bash");
  await runner.start("alice/editor", "run", "main", "npm run dev");
  expect(spawn).toHaveBeenLastCalledWith("npm", ["run", "dev"], expect.objectContaining({ cwd: path, shell: false }));
  origin = "https://github.com/another/editor.git";
  await expect(runner.start("alice/editor", "pull", "main")).rejects.toThrow("differs");
});

it("pulls only clean checkouts using fast-forward only", async () => {
  await checkout("https://github.com/Alice/Editor.git");
  await runner.list();
  dirty = true;
  await expect(runner.start("alice/editor", "pull", "main")).rejects.toThrow("Local changes");
  expect(spawn).not.toHaveBeenCalled();
  dirty = false;
  await runner.start("alice/editor", "pull", "main");
  expect(spawn.mock.calls[0]?.[1]).toEqual(["pull", "--ff-only", "origin", "main"]);
});

it("merges the selected parent branch into a clean local branch without updating the fork", async () => {
  await checkout(origin);
  const catalog = await runner.list();
  expect(catalog.repositories[0]?.originalBranch).toBe("trunk");
  dirty = true;
  await expect(runner.start("alice/editor", "upstream", "main", "trunk")).rejects.toThrow("Local changes");
  dirty = false;
  await expect(runner.start("alice/editor", "upstream", "main", "fake:ref")).rejects.toThrow("Unknown original");
  await expect(runner.start("alice/app", "upstream", "main", "main")).rejects.toThrow("original branch");
  await expect(runner.start("alice/editor", "upstream", "release/1", "trunk")).rejects.toThrow("differs");
  expect(spawn).not.toHaveBeenCalled();
  await runner.start("alice/editor", "upstream", "main", "release/1");
  expect(spawn.mock.calls[0]?.[0]).toBe("git");
  expect(spawn.mock.calls[0]?.[1]).toEqual(["pull", "--no-rebase", "--ff", "--no-squash", "--no-autostash",
    "--no-edit", "--no-recurse-submodules", "--no-tags", "git@github.com:org/editor.git",
    "refs/heads/release/1:refs/multica/original/org/editor"]);
});

it("limits conflict actions to the active upstream merge and literal unmerged paths", async () => {
  await checkout(origin);
  await runner.list();
  await writeFile(join(path, ".git", "MERGE_HEAD"), "abc123\n");
  const file = ":(glob)*\nname";
  conflicts = "100644 ab 2\t" + file + "\0" + "100644 cd 3\t" + file + "\0" + "100644 ef 2\tdeleted\0";
  const resolve = (action: "ours" | "theirs" | "stage" | "finish" | "abort", target?: string) =>
    runner.start("alice/editor", action, "main", target, "abc123");
  mergeHead = "other";
  expect(await runner.mergeState("alice/editor")).toBeNull();
  await expect(resolve("abort")).rejects.toThrow("changed");
  mergeHead = "abc123";
  expect(await runner.mergeState("alice/editor")).toEqual({ head: "abc123", staged: ["staged.txt"],
    conflicts: [{ path: file, local: true, original: true }, { path: "deleted", local: true, original: false }] });
  await expect(resolve("finish")).rejects.toThrow("every conflict");
  await expect(resolve("theirs", "staged.txt")).rejects.toThrow("conflicted");
  await expect(resolve("stage", "../another")).rejects.toThrow("conflicted");
  await expect(runner.start("alice/editor", "ours", "main", file, "stale")).rejects.toThrow("changed");
  expect(spawn).not.toHaveBeenCalled();
  await resolve("ours", file);
  expect(spawn.mock.lastCall?.[1]).toEqual(["--literal-pathspecs", "restore", "--source=HEAD", "--staged", "--worktree", "--", file]);
  await resolve("theirs", file);
  expect(spawn.mock.lastCall?.[1]).toContain("--source=abc123");
  await resolve("theirs", "deleted");
  expect(spawn.mock.lastCall?.[1]).toEqual(["--literal-pathspecs", "rm", "--", "deleted"]);
  await resolve("stage", file);
  expect(spawn.mock.lastCall?.[1]).toEqual(["--literal-pathspecs", "add", "--", file]);
  conflicts = "";
  await resolve("finish");
  expect(spawn.mock.lastCall?.[1]).toEqual(["commit", "--no-edit"]);
  await resolve("abort");
  expect(spawn.mock.lastCall?.[1]).toEqual(["merge", "--abort"]);
});

it("reviews changes and stages only explicitly selected literal paths", async () => {
  await checkout(origin);
  await runner.list();
  status = "M  readme.md\0?? :(glob)*\0 D removed.txt\0MM partial.ts\0";
  expect(await runner.review("alice/editor", "main")).toEqual({
    revision, staged: ["readme.md", "partial.ts"], unstaged: [":(glob)*", "removed.txt", "partial.ts"],
  });
  await expect(runner.start("alice/editor", "include", "main", "../outside", revision)).rejects.toThrow("changed file");
  await runner.start("alice/editor", "include", "main", ":(glob)*", revision);
  expect(spawn.mock.lastCall?.[1]).toEqual(["--literal-pathspecs", "add", "--", ":(glob)*"]);
});

it("commits staged files with a literal message and pushes only that commit to the checked-out origin branch", async () => {
  await checkout(origin);
  await runner.list();
  status = "M  readme.md\0?? local.txt\0";
  await runner.start("alice/editor", "publish", "main", "Message $(literal)", revision);
  expect(commit).toHaveBeenCalledWith(["-C", path, "commit", "-m", "Message $(literal)"]);
  expect(spawn.mock.lastCall?.[1]).toEqual(["-c", "remote.origin.mirror=false", "push", "--no-follow-tags",
    "--recurse-submodules=no", "origin", next + ":refs/heads/main"]);
  status = "?? local.txt\0";
  await runner.start("alice/editor", "publish", "main", undefined, revision);
  expect(commit).toHaveBeenCalledTimes(1);
  expect(spawn.mock.lastCall?.[1].at(-1)).toBe(head + ":refs/heads/main");
});

it("rejects stale reviews, mismatched push URLs and failed or unexpected commits before pushing", async () => {
  await checkout(origin);
  await runner.list();
  status = "M  readme.md\0";
  const publish = (message = "update", version = revision) => runner.start("alice/editor", "publish", "main", message, version);
  await expect(publish("  ")).rejects.toThrow("message");
  await expect(publish("update", "stale")).rejects.toThrow("changed");
  pushTarget = "git@github.com:org/editor.git";
  await expect(publish()).rejects.toThrow("destination");
  pushTarget = origin + "\n" + origin;
  await expect(publish()).rejects.toThrow("destination");
  expect(commit).not.toHaveBeenCalled();
  pushTarget = origin;
  commit.mockRejectedValueOnce(new Error("Hook failed"));
  await expect(publish()).rejects.toThrow("Hook failed");
  committed = [next, "changed", head].join(":");
  await expect(publish()).rejects.toThrow("differs");
  await writeFile(join(path, ".git", "MERGE_HEAD"), "abc123\n");
  await expect(publish()).rejects.toThrow("active Git operation");
  expect(spawn).not.toHaveBeenCalled();
});

it("only edits the chosen live conflict, preserving surrounding lines, diff3 base and original line endings", async () => {
  await checkout(origin);
  await runner.list();
  await writeFile(join(path, ".git", "MERGE_HEAD"), "abc123\n");
  const file = "conflict.txt";
  const target = join(path, file);
  conflicts = "100644 ab 2\tconflict.txt\0" + "100644 cd 3\tconflict.txt\0";
  const text = ["a", "b", "c", "d", "e", "<<<<<<< HEAD", "one", "||||||| base", "old", "=======", "two", ">>>>>>> ref",
    "middle", "<<<<<<< HEAD", "3", "=======", "4", ">>>>>>> ref", "end"].join("\r\n");
  await writeFile(target, text);
  const snapshot = () => runner.conflictInput("alice/editor", "main", "abc123", file);
  const { version, hunks } = await snapshot();
  expect(hunks).toHaveLength(2);
  expect(hunks[0]).toMatchObject({ before: "b\r\nc\r\nd\r\ne\r\n", local: "one\r\n", base: "old\r\n", original: "two\r\n" });
  const apply = (replacements: string[]) => runner.applyConflict("alice/editor", "main", "abc123", { file, version, replacements });
  await expect(apply(["missing"])).rejects.toThrow("count");
  await expect(apply(["<<<<<<< unresolved", "ok"])).rejects.toThrow("markers");
  await writeFile(target, "my edits\n" + text);
  await expect(apply(["a", "b"])).rejects.toThrow("changed");
  expect(await readFile(target, "utf8")).toBe("my edits\n" + text);
  await writeFile(target, text);
  mergeHead = "different";
  await expect(apply(["a", "b"])).rejects.toThrow("conflict");
  mergeHead = "abc123";
  expect(spawn).not.toHaveBeenCalled();
  await apply(["first\nnext", ""]);
  expect(await readFile(target, "utf8")).toBe("a\r\nb\r\nc\r\nd\r\ne\r\nfirst\r\nnext\r\nmiddle\r\nend");
  expect(spawn.mock.lastCall?.[1]).toEqual(["--literal-pathspecs", "add", "--", file]);
});

it.skipIf(process.platform === "win32")("rejects non-conflicts, symlinks, binary and malformed files before agent access", async () => {
  await checkout(origin);
  await runner.list();
  await writeFile(join(path, ".git", "MERGE_HEAD"), "abc123\n");
  conflicts = "100644 ab 2\tfile\0" + "100644 cd 3\tfile\0";
  const snapshot = (file: string) => runner.conflictInput("alice/editor", "main", "abc123", file);
  await expect(snapshot("package.json")).rejects.toThrow("conflict");
  await writeFile(join(path, "file"), "binary\0data");
  await expect(snapshot("file")).rejects.toThrow("UTF-8");
  await writeFile(join(path, "file"), "<<<<<<< HEAD\none\n=======\ntwo");
  await expect(snapshot("file")).rejects.toThrow("markers");
  await rm(join(path, "file"));
  await symlink(join(path, "package.json"), join(path, "file"));
  await expect(snapshot("file")).rejects.toThrow("UTF-8");
});
