import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { docSegment, gitFolder } from "@multica/core/docs/linked-folders";
import { daemonSpawnEnv } from "./daemon-spawn-env";

const exec = promisify(execFile);

/** Convert clone URLs to public web URLs. Never retain user info, tokens or SSH ports. */
export function webRepository(remote: string): string | null {
  const scp = /^(?:[^@/:]+@)?(github\.com|gitee\.com):([^/].*)$/i.exec(remote);
  try {
    const url = new URL(scp ? "ssh://" + scp[1] + "/" + scp[2] : remote);
    if (!["https:", "http:", "ssh:", "git:"].includes(url.protocol)) return null;
    if (url.hostname !== "github.com" && url.hostname !== "gitee.com") return null;
    const match = /^\/([^/]+)\/([^/]+)\/?$/.exec(url.pathname);
    if (!match) return null;
    const owner = decodeURIComponent(match[1]!);
    const repo = decodeURIComponent(match[2]!).replace(/\.git$/i, "");
    if (![owner, repo].every(docSegment)) return null;
    return "https://" + url.hostname + "/" + [owner, repo].map(encodeURIComponent).join("/");
  } catch {
    return null;
  }
}

/** Local metadata only. Git locates the enclosing checkout, including worktrees and submodules. */
export async function detectDocUpstream(local: string): Promise<string | null> {
  const env = daemonSpawnEnv(process.env);
  // A parent process may itself have been started inside a different checkout.
  for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_OPTIONAL_LOCKS = "0";
  const git = async (...args: string[]) => {
    try {
      const { stdout } = await exec("git", ["-C", local, ...args], {
        env, timeout: 4000, maxBuffer: 64 * 1024, windowsHide: true,
      });
      return stdout.replace(/\r?\n$/, "");
    } catch {
      // Raw Git errors can contain a credential-bearing URL.
      return null;
    }
  };
  const prefix = await git("rev-parse", "--show-prefix");
  if (prefix === null) return null;
  const parts = prefix.split("/").filter(Boolean);
  if (!parts.every(docSegment)) return null;
  const [config, branch] = await Promise.all([
    git("config", "--null", "--get-regexp", "^remote\\..*\\.url$"),
    git("symbolic-ref", "-q", "--short", "HEAD"),
  ]);
  const urls = new Map<string, string>();
  for (const row of config?.split("\0") ?? []) {
    const match = /^remote\.(.+)\.url\n([^\n]+)$/.exec(row);
    if (!match) continue;
    const repo = webRepository(match[2]!);
    if (repo && !urls.has(match[1]!)) urls.set(match[1]!, repo);
  }
  if (!urls.size) return null;
  const tracked = branch ? await git("config", "--get", "branch." + branch + ".remote") : null;
  const remote = ["upstream", tracked, "origin", urls.size === 1 ? [...urls.keys()][0] : null]
    .find(name => name && urls.has(name));
  if (!remote) return null;
  const repo = urls.get(remote)!;
  if (!parts.length) return repo;
  // Use the remote default rather than a machine-specific working branch.
  return repo + "/tree/HEAD/" + parts.map(encodeURIComponent).join("/");
}

/** Stable UUIDv8 for a repository folder. Checkout paths are device-specific. */
export function docUpstreamId(git: string) {
  const { host, owner, repo, ref, folder } = gitFolder(git);
  const key = JSON.stringify([host, owner.toLowerCase(), repo.toLowerCase(), ref, ...folder]);
  const bytes = createHash("sha256").update(key).digest();
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString("hex");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}
