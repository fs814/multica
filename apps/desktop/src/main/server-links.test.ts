// @vitest-environment node
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readServerLinks } from "./server-links";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "server-links-"));
  await mkdir(join(home, ".multica"));
});
afterEach(() => rm(home, { recursive: true, force: true }));

const writeLinks = (text: string) => writeFile(join(home, ".multica", "servers.json"), text);
it("reads only display fields, preserving ports and paths", async () => {
  expect(await readServerLinks(home)).toEqual([]);
  const links = [
    { name: "Vault", description: "Passwords", url: "https://example.org:8443/" },
    { name: "WebDAV", description: "Files", url: "http://example.org:8081/files/" },
  ];
  await writeLinks(JSON.stringify(links.map(link => ({ ...link, extra: "private" }))));
  expect(await readServerLinks(home)).toEqual(links);
});

it.each(["file:///tmp/test", "javascript:alert(1)", "https://a:b@example.org/",
  "https://example.org/?token=private", "https://example.org/#private", "bad"])(
  "rejects unsafe service URLs without echoing input (%s)", async url => {
    await writeLinks(JSON.stringify([{ name: "Example", description: "Service", url }]));
    await expect(readServerLinks(home)).rejects.toThrow(/^Invalid ~\/.multica\/servers.json$/);
  },
);

it("requires a matching private Miniflux configuration and refuses a changed destination", async () => {
  const { readServiceLogin } = await import("./server-links");
  const dir = join(home, ".config", "miniflux");
  await mkdir(dir, { recursive: true });
  const link = { name: "Miniflux", description: "RSS", url: "https://reader.example.org/" };
  await writeFile(join(dir, "multica.env"),
    "MINIFLUX_URL=" + link.url + "\nMINIFLUX_ADMIN_USERNAME=reader\nMINIFLUX_ADMIN_PASSWORD=fixture", { mode: 0o600 });
  await writeLinks(JSON.stringify([link]));
  expect((await readServiceLogin(home, "Miniflux")).username).toBe("reader");
  await writeLinks(JSON.stringify([{ ...link, url: "https://other.example.org/" }]));
  await expect(readServiceLogin(home, "Miniflux")).rejects.toThrow("address mismatch");
});
