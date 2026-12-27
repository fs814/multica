// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { gitFolder, readGitFolder } from "./linked-folders";

afterEach(() => vi.unstubAllGlobals());

it("accepts public repository and tree URLs without credentials, arbitrary hosts or file URLs", () => {
  expect(gitFolder("https://github.com/org/repo.git").repo).toBe("repo");
  expect(gitFolder("https://gitee.com/org/repo/tree/release%2Fv1/docs/")).toMatchObject({
    ref: "release/v1", folder: ["docs"],
  });
  for (const url of ["http://github.com/org/repo", "https://user@github.com/org/repo",
    "https://github.com.example.org/org/repo", "https://gitee.com/org/repo/blob/main/x.md",
    "https://github.com/org/repo?token=hidden", "file:///tmp/test"]) {
    expect(() => gitFolder(url)).toThrow();
  }
});

it("requests the upstream default branch for detected subfolders", async () => {
  const request = vi.fn().mockResolvedValue(Response.json([]));
  vi.stubGlobal("fetch", request);
  await readGitFolder("https://github.com/org/repo/tree/HEAD/docs", []);
  expect(String(request.mock.calls[0]![0])).toBe("https://api.github.com/repos/org/repo/contents/docs");
});

it.each(["github.com", "gitee.com"])("reads nested public docs on %s and preserves the branch", async host => {
  const request = vi.fn().mockResolvedValueOnce(Response.json([
    { type: "dir", name: "Guide" }, { type: "file", name: "intro.md" },
    { type: "symlink", name: "link.md" }, { type: "file", name: "binary.exe" },
    { type: "file", name: "../outside.md" },
  ])).mockResolvedValueOnce(Response.json({ type: "file", encoding: "base64", content: Buffer.from("# 文档").toString("base64") }));
  vi.stubGlobal("fetch", request);
  const git = "https://" + host + "/me/project/tree/stable/my%20docs";
  expect(await readGitFolder(git, [])).toEqual({ source: host, entries: [
    { name: "Guide", directory: true }, { name: "intro.md", directory: false },
  ] });
  expect(await readGitFolder(git, ["Guide", "a #.md"])).toEqual({ source: host, text: "# 文档" });
  const prefix = host === "github.com" ? "https://api.github.com" : "https://gitee.com/api/v5";
  expect(String(request.mock.calls[1]![0])).toBe(prefix + "/repos/me/project/contents/my%20docs/Guide/a%20%23.md?ref=stable");
  expect(request.mock.calls[1]![1]).toMatchObject({ credentials: "omit", redirect: "error" });
  await expect(readGitFolder(git, ["..", "x.md"])).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(2);
});
