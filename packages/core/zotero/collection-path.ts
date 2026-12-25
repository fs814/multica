/** Only collection names can come back from an agent, never keys or local paths. */
export function normalizeZoteroPath(path: string): string {
  const parts = path.split("/").map((part) => part.trim());
  if (path.length > 512 || parts.length > 8 || /[\\:\p{Cc}]/u.test(path)
    || parts.some((part) => !part || part === "." || part === "..")) {
    throw new Error("Invalid Zotero collection path");
  }
  return parts.join("/");
}
