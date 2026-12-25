import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, open, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";

async function findViewer() {
  // Finder-launched apps often lack Homebrew on PATH.
  for (const path of ["/opt/homebrew/bin/zathura", "/usr/local/bin/zathura", "/usr/bin/zathura"]) {
    try { await access(path, constants.X_OK); return path; } catch { /* try the next prefix */ }
  }
  throw new Error("Install Zathura and its PDF plugin to open this file.");
}

export async function openInZathura(path: string): Promise<void> {
  if (!isAbsolute(path) || !(await stat(path).catch(() => null))?.isFile()) {
    throw new Error("PDF unavailable. Download the file in Zotero and refresh.");
  }
  const file = await open(path, "r");
  try {
    const header = Buffer.alloc(1024);
    await file.read(header, 0, header.length, 0);
    if (!header.includes("%PDF-")) throw new Error("This attachment is not a PDF.");
  } finally {
    await file.close();
  }
  const viewer = await findViewer();
  await new Promise<void>((resolve, reject) => {
    const child = spawn(viewer, ["--", path], { detached: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(); });
  });
}
