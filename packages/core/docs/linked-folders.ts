import { z } from "zod";
import { parseWithFallback } from "../api/schema";

export const docFolderSchema = z.object({
  id: z.string().uuid(),
  local: z.string().max(4096),
  git: z.string().max(2048),
});
export type LinkedDocFolder = z.infer<typeof docFolderSchema>;
export type DocEntry = { name: string; directory: boolean };
export type FolderPage = { source: "local" | "github.com" | "gitee.com" } &
  ({ entries: DocEntry[] } | { text: string });

export interface DocFolderBridge {
  pick(): Promise<string | null>;
  list(workspace: string): Promise<LinkedDocFolder[]>;
  add(workspace: string, local: string, git: string): Promise<LinkedDocFolder | null>;
  remove(workspace: string, id: string): Promise<void>;
  read(workspace: string, id: string, parts: string[]): Promise<FolderPage>;
}

export function docSegment(name: string) {
  return !!name && !name.startsWith(".") && !/[\\/:\p{Cc}]/u.test(name);
}

export function docFile(name: string) {
  return docSegment(name) && /\.(?:md|markdown|mdx|txt|rst|org|adoc|asciidoc)$/i.test(name);
}

export const DOC_MAX_BYTES = 1024 * 1024;
export function docText(bytes: Uint8Array) {
  if (bytes.length > DOC_MAX_BYTES || bytes.includes(0)) throw new Error("Expected a text document up to 1 MiB.");
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

export function gitFolder(url: string) {
  const parsed = new URL(url);
  const host = parsed.hostname;
  const [owner, rawRepo, tree, ref, ...folder] = parsed.pathname.replace(/\/+$/, "").slice(1).split("/").map(decodeURIComponent);
  const repo = rawRepo?.replace(/\.git$/, "");
  if (parsed.protocol !== "https:" || (host !== "github.com" && host !== "gitee.com") ||
      parsed.username || parsed.password || parsed.port || parsed.search || parsed.hash ||
      !owner || !repo || ![owner, repo].every(docSegment) ||
      (tree !== undefined && (tree !== "tree" || !ref)) || !folder.every(docSegment)) {
    throw new Error("Use an HTTPS GitHub or Gitee repository or folder URL.");
  }
  return { host, owner, repo, ref, folder } as const;
}

const gitListing = z.union([
  z.array(z.object({ type: z.string(), name: z.string() })),
  z.object({ type: z.literal("file"), content: z.string(), encoding: z.literal("base64") }),
]);

/** Public repository contents only. Never send Multica session headers to a Git host. */
export async function readGitFolder(git: string, parts: string[], signal?: AbortSignal): Promise<FolderPage> {
  const { host, owner, repo, ref, folder } = gitFolder(git);
  if (!parts.every(docSegment)) throw new Error("Invalid document path.");
  const api = host === "github.com" ? "https://api.github.com" : "https://gitee.com/api/v5";
  const path = [owner, repo, "contents", ...folder, ...parts].map(encodeURIComponent).join("/");
  const url = new URL(api + "/repos/" + path);
  if (!folder.length && !parts.length && host === "gitee.com") url.pathname += "/";
  if (ref) url.searchParams.set("ref", ref);
  const response = await fetch(url, {
    credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    headers: typeof window === "undefined" ? { "User-Agent": "Multica-Docs" } : undefined,
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
  });
  if (!response.ok) {
    if (response.status === 429 || response.headers.get("x-ratelimit-remaining") === "0") {
      throw new Error(host + " request limit reached. Refresh later.");
    }
    throw new Error(host + " HTTP " + response.status + ". Check public access and the folder URL, then refresh.");
  }
  const data = parseWithFallback<z.infer<typeof gitListing> | null>(
    await response.json(), gitListing, null, { endpoint: "Docs repository contents" },
  );
  if (!data) throw new Error("Cannot read this Git folder or document. The file limit is 1 MiB.");
  if (Array.isArray(data)) {
    const entries = data.filter(entry => entry.type === "dir" ? docSegment(entry.name) :
      entry.type === "file" && docFile(entry.name));
    return { source: host, entries: entries.map(entry => ({ name: entry.name, directory: entry.type === "dir" })) };
  }
  if (!docFile(parts.at(-1) ?? "")) throw new Error("Expected a documentation directory.");
  const bytes = Uint8Array.from(atob(data.content), char => char.charCodeAt(0));
  return { source: host, text: docText(bytes) };
}
