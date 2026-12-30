import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { toolsKeys, type LocalToolsBridge } from "@multica/core/tools";
import tools from "../locales/en/tools.json";
import { ServersPage } from "./servers-page";

vi.mock("../layout/page-header", () => ({
  PageHeader: ({ children }: { children: React.ReactNode }) => <header>{children}</header>, PAGE_GUTTER: "",
}));

function mount(bridge?: LocalToolsBridge, loadLinks?: React.ComponentProps<typeof ServersPage>["loadLinks"], openZotero?: () => Promise<void>, openMiniflux?: () => Promise<void>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(toolsKeys.catalog, { scripts: [], root: "macbuild", platform: "darwin" });
  return render(<QueryClientProvider client={client}>
    <I18nProvider locale="en" resources={{ en: { tools } }}><ServersPage bridge={bridge} loadLinks={loadLinks} openZotero={openZotero} openMiniflux={openMiniflux} /></I18nProvider>
  </QueryClientProvider>);
}

it("explains the Mac requirement without exposing controls on web", () => {
  mount();
  expect(screen.getByText(tools.servers.desktop)).toBeVisible();
  expect(screen.queryByRole("button")).toBeNull();
});

it.each([["MacBook", "connect-macbook.sh"], ["Mac Studio", "connect-macstudio.sh"]])(
  "starts %s on one click, restores output and can stop the process", async (name, path) => {
    const run = { id: "run-id", status: "running", path, pid: 55, startedAt: "now", output: "Agent log" };
    let history: typeof run[] = [];
    const bridge = {
      catalog: vi.fn().mockResolvedValue({ root: "binmac/work/jenkins", platform: "darwin", scripts: [{ path, name: path }] }),
      runs: vi.fn(async () => history),
      run: vi.fn(async () => { history = [run]; return run; }),
      output: vi.fn(async () => history[0]),
      stop: vi.fn(async () => { history = [{ ...run, status: "stopped" }]; return history[0]; }),
    };
    const first = mount(bridge);
    const card = within(await screen.findByRole("region", { name }));
    expect(screen.getByText(tools.servers.missing)).toBeVisible();
    expect(screen.getAllByRole("button", { name: tools.servers.connect }).filter(b => b.hasAttribute("disabled"))).toHaveLength(1);
    fireEvent.click(card.getByRole("button", { name: tools.servers.connect }));
    await card.findByText("Agent log");
    expect(bridge.run).toHaveBeenCalledWith(path);
    first.unmount();
    mount(bridge);
    fireEvent.click(await screen.findByRole("button", { name: tools.stop }));
    await screen.findByText(tools.stopped);
    expect(bridge.stop).toHaveBeenCalledWith(run.id);
    expect(bridge.run).toHaveBeenCalledTimes(1);
  });

it("opens the configured service links externally without running any agents", async () => {
  const links = ["Zotero WebDAV", "Multica", "Miniflux", "Syncthing", "Vaultwarden", "Memos", "Jenkins", "Uptime Kuma", "ntfy"]
    .map((name, i) => ({ name, description: "Service " + i, url: "https://example.org:" + (8100 + i) + "/" }));
  mount(undefined, async () => links);
  expect(await screen.findAllByRole("link")).toHaveLength(9);
  for (const { name, url, description } of links) {
    const link = screen.getByRole("link", { name });
    expect(link).toHaveAttribute("href", url);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link).toHaveTextContent(description);
  }
  expect(screen.queryByRole("button")).toBeNull();
});

it("opens only Zotero WebDAV through the native login action and surfaces failures", async () => {
  const openZotero = vi.fn().mockRejectedValue(new Error("Login unavailable"));
  const names = ["Zotero WebDAV", "Multica", "Miniflux", "Syncthing", "Vaultwarden", "Memos", "Jenkins", "Uptime Kuma", "ntfy"];
  mount(undefined, async () => names.map((name, i) => ({
    name, description: "Test", url: "https://example.org:" + (8100 + i) + "/",
  })), openZotero);
  const button = await screen.findByRole("button", { name: "Zotero WebDAV" });
  expect(screen.getAllByRole("link")).toHaveLength(8);
  expect(screen.queryByRole("link", { name: "Zotero WebDAV" })).toBeNull();
  fireEvent.click(button);
  expect(await screen.findByRole("alert")).toHaveTextContent("Login unavailable");
  expect(openZotero.mock.calls).toEqual([[]]);
  expect(button).toBeEnabled();
});

it("routes Miniflux directly to its own sign-in action without passing URLs or credentials", async () => {
  const openReader = vi.fn().mockResolvedValue(undefined);
  const openDav = vi.fn();
  mount(undefined, async () => [
    { name: "Miniflux", description: "RSS", url: "https://reader.example.org/" },
    { name: "Zotero WebDAV", description: "Files", url: "https://files.example.org/" },
    { name: "Memos", description: "Notes", url: "https://notes.example.org/" },
  ], openDav, openReader);
  fireEvent.click(await screen.findByRole("button", { name: "Miniflux" }));
  await vi.waitFor(() => expect(openReader.mock.calls).toEqual([[]]));
  expect(openDav).not.toHaveBeenCalled();
  expect(screen.getByRole("link", { name: "Memos" })).toHaveAttribute("target", "_blank");
});
