// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { docFolderSchema } from "@multica/core/docs/linked-folders";
import { detectDocUpstream, docUpstreamId, webRepository } from "./doc-folder-git";

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "multica-git-test-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

function git(path: string, ...args: string[]) {
  execFileSync("git", ["-C", path, ...args], { stdio: "pipe", windowsHide: true });
}

it("recognizes clone URLs without copying passwords, access tokens, query strings or ports", () => {
  expect(webRepository("git@github.com:owner/docs.git")).toBe("https://github.com/owner/docs");
  expect(webRepository("ssh://git@gitee.com:22/group/docs.git")).toBe("https://gitee.com/group/docs");
  expect(webRepository("https://me:secret@github.com/owner/docs.git?token=private")).toBe("https://github.com/owner/docs");
  for (const remote of ["file:///repo", "https://github.com.example.com/o/r", "git@example.com:o/r.git", "https://gitee.com/o/a/b"])
    expect(webRepository(remote)).toBeNull();
});

it("prefers upstream, then the tracked remote, then origin without contacting any server", async () => {
  expect(await detectDocUpstream(dir)).toBeNull();
  git(dir, "init", "-b", "local");
  git(dir, "remote", "add", "origin", "git@github.com:me/fork.git");
  expect(await detectDocUpstream(dir)).toBe("https://github.com/me/fork");
  git(dir, "remote", "add", "project", "https://github.com/project/docs.git");
  git(dir, "config", "branch.local.remote", "project");
  expect(await detectDocUpstream(dir)).toBe("https://github.com/project/docs");
  git(dir, "remote", "add", "upstream", "git@gitee.com:team/docs.git");
  expect(await detectDocUpstream(dir)).toBe("https://gitee.com/team/docs");
});

it("maps different local checkouts and working branches to the same upstream subdirectory", async () => {
  const ids = new Set<string>();
  for (const name of ["main", "feature"]) {
    const root = join(dir, name);
    const nested = join(root, "Docs", "手册 #1");
    await mkdir(nested, { recursive: true });
    git(root, "init", "-b", name);
    git(root, "remote", "add", "origin", name === "main" ? "https://github.com/team/repo.git" : "git@github.com:team/repo.git");
    const remote = await detectDocUpstream(nested);
    expect(remote).toBe("https://github.com/team/repo/tree/HEAD/Docs/" + encodeURIComponent("手册 #1"));
    ids.add(docFolderSchema.shape.id.parse(docUpstreamId(remote!)));
  }
  expect(ids.size).toBe(1);
  expect(ids.has(docUpstreamId("https://github.com/team/repo"))).toBe(false);
});

it("does not guess among multiple unrelated remotes", async () => {
  git(dir, "init");
  git(dir, "remote", "add", "a", "https://github.com/one/docs");
  git(dir, "remote", "add", "b", "https://github.com/two/docs");
  expect(await detectDocUpstream(dir)).toBeNull();
});
