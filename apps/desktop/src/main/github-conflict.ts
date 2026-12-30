import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import type { GithubConflictInput } from "@multica/core/tools";

const unsupported = "Choose a regular UTF-8 file with standard Git conflict markers.";
const marker = /^(<{7,}|\|{7,}|={7,}|>{7,})(?:[ \t].*)?\r?$/;

// Keep all text outside Git's conflict markers in Desktop. Only short context goes to chat.
function parse(text: string) {
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const hunks: GithubConflictInput["hunks"] = [];
  const ranges: { start: number; end: number; newline: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const opening = marker.exec(lines[i]!.replace(/\n$/, ""))?.[1];
    if (!opening?.startsWith("<")) continue;
    const start = i;
    let base = -1;
    let middle = -1;
    while (++i < lines.length) {
      const token = marker.exec(lines[i]!.replace(/\n$/, ""))?.[1];
      if (!token) continue;
      if (token.length !== opening.length) throw new Error(unsupported);
      if (token[0] === "|" && base < 0 && middle < 0) base = i;
      else if (token[0] === "=" && middle < 0) middle = i;
      else if (token[0] === ">" && middle >= 0) break;
      else throw new Error(unsupported);
    }
    if (i === lines.length) throw new Error(unsupported);
    const segment = (from: number, to: number) => lines.slice(from, to).join("");
    hunks.push({
      before: segment(Math.max(0, start - 4), start).slice(-1200),
      local: segment(start + 1, base < 0 ? middle : base),
      base: base < 0 ? undefined : segment(base + 1, middle),
      original: segment(middle + 1, i),
      after: segment(i + 1, i + 5).slice(0, 1200),
    });
    ranges.push({ start, end: i + 1, newline: lines[start]!.endsWith("\r\n") ? "\r\n" : "\n" });
    if (ranges.length > 100) throw new Error(unsupported);
  }
  if (!ranges.length || JSON.stringify(hunks).length > 80_000) throw new Error(unsupported);
  return { hunks, ranges, lines };
}

export async function conflictSnapshot(cwd: string, file: string) {
  const root = await realpath(cwd);
  const path = resolve(root, file);
  if (!path.startsWith(root + sep) || await realpath(path) !== path) throw new Error(unsupported);
  const stat = await lstat(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4 * 1024 * 1024) throw new Error(unsupported);
  const bytes = await readFile(path);
  if (bytes.includes(0)) throw new Error(unsupported);
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const { hunks, ranges, lines } = parse(text);
  const version = createHash("sha256").update(bytes).digest("hex");
  return {
    input: { version, hunks },
    async apply(expected: string, replacements: string[]) {
      if (version !== expected) throw new Error("File changed. Request a new suggestion.");
      if (!Array.isArray(replacements) || replacements.length !== ranges.length || JSON.stringify(replacements).length > 200_000) {
        throw new Error("Invalid replacement count or size.");
      }
      for (let i = ranges.length - 1; i >= 0; i--) {
        const replacement = replacements[i];
        if (typeof replacement !== "string" || replacement.includes("\0") ||
          replacement.split("\n").some(line => marker.test(line))) throw new Error("Invalid replacement or unresolved conflict markers.");
        const { start, end, newline } = ranges[i]!;
        let block = replacement.replace(/\r?\n/g, newline);
        if (block && !block.endsWith("\n") && lines[end - 1]!.endsWith("\n")) block += newline;
        lines.splice(start, end - start, block);
      }
      const temp = join(dirname(path), ".multica-merge-" + randomUUID());
      await writeFile(temp, lines.join(""), { flag: "wx", mode: stat.mode & 0o777 });
      try {
        if (await realpath(path) !== path || !(await readFile(path)).equals(bytes)) throw new Error("File changed. Refresh the merge.");
        await rename(temp, path);
      } finally {
        await unlink(temp).catch(() => undefined);
      }
    },
  };
}
