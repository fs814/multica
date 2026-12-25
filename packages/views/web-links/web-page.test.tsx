import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { useWebLinksStore } from "@multica/core/web-links";
import en from "../locales/en/web-links.json";
import { WebPage } from "./web-page";

vi.mock("./web-search-bar", () => ({ WebSearchBar: () => null }));
vi.mock("../layout/page-header", () => ({ PageHeader: ({ children }: { children: React.ReactNode }) => <header>{children}</header>, PAGE_GUTTER: "" }));
const external = vi.hoisted(() => vi.fn());
vi.mock("../platform/open-external", () => ({ openExternal: external }));
function mount(openSite?: (url: string) => Promise<void>) {
  return render(<I18nProvider locale="en" resources={{ en: { "web-links": en } }}><WebPage openSite={openSite} /></I18nProvider>);
}
beforeEach(() => { useWebLinksStore.setState({ links: [], collapsed: [] }); external.mockReset(); });

it("adds, opens, edits and removes a saved site", async () => {
  const openSite = vi.fn().mockResolvedValue(undefined);
  mount(openSite);
  fireEvent.click(screen.getByRole("button", { name: en.add }));
  fireEvent.change(screen.getByLabelText(en.name), { target: { value: "Jenkins" } });
  fireEvent.change(screen.getByLabelText(en.url), { target: { value: "http://localhost:8080" } });
  fireEvent.click(screen.getByRole("button", { name: en.save }));
  expect(screen.getByRole("heading", { name: "Jenkins" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: en.open }));
  await waitFor(() => expect(openSite).toHaveBeenCalledWith("http://localhost:8080/"));
  fireEvent.click(screen.getByRole("button", { name: en.open_browser }));
  expect(external).toHaveBeenCalledWith("http://localhost:8080/");
  fireEvent.click(screen.getByRole("button", { name: "Edit Jenkins" }));
  fireEvent.change(screen.getByLabelText(en.name), { target: { value: "Builds" } });
  fireEvent.click(screen.getByRole("button", { name: en.save }));
  expect(screen.getByRole("heading", { name: "Builds" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Remove Builds" }));
  expect(screen.getByText(en.empty)).toBeVisible();
});

it("reports a native page load failure and leaves browser opening available", async () => {
  useWebLinksStore.getState().save({ id: "1", name: "CI", url: "https://ci.example.com" });
  mount(vi.fn().mockRejectedValue(new Error("offline")));
  fireEvent.click(screen.getByRole("button", { name: en.open }));
  expect(await screen.findByRole("alert")).toHaveTextContent(en.open_error);
  expect(screen.getByRole("button", { name: en.open_browser })).toBeEnabled();
});

it("opens sites in the browser on web", () => {
  useWebLinksStore.getState().save({ id: "1", name: "CI", url: "https://ci.example.com" });
  mount();
  fireEvent.click(screen.getByRole("button", { name: en.open_browser }));
  expect(external).toHaveBeenCalledWith("https://ci.example.com/");
});

it("groups sites under category headings and saves a category from the form", () => {
  useWebLinksStore.setState({ links: [
    { id: "1", name: "Memos", url: "http://m.local/", category: "Self-hosted" },
    { id: "2", name: "Mine", url: "http://mine.local/" },
    { id: "3", name: "Sipeed", url: "https://sipeed.com/", category: "Embedded" },
    { id: "4", name: "Radxa", url: "https://www.radxa.cn/", category: "Embedded" },
  ] });
  mount();
  expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Other 1", "Self-hosted 1", "Embedded 2"]);
  const embedded = screen.getByRole("region", { name: "Embedded" });
  expect(within(embedded).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Sipeed", "Radxa"]);

  fireEvent.click(screen.getByRole("button", { name: "Edit Mine" }));
  fireEvent.change(screen.getByLabelText(en.category), { target: { value: " Embedded " } });
  fireEvent.click(screen.getByRole("button", { name: en.save }));
  expect(useWebLinksStore.getState().links.find((l) => l.id === "2")?.category).toBe("Embedded");
  expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Self-hosted 1", "Embedded 3"]);
});

it("searches saved names, URLs and collections without changing folded groups", () => {
  useWebLinksStore.setState({ collapsed: ["Embedded"], links: [
    { id: "a", name: "Board guide", url: "https://docs.example/arm", category: "Embedded" },
    { id: "b", name: "Manual", url: "https://docs.example/mips", category: "Embedded" },
    { id: "c", name: "Board notes", url: "https://notes.example/" },
  ] });
  mount();
  const input = screen.getByRole("searchbox", { name: en.search_saved });
  const filter = (value: string) => fireEvent.change(input, { target: { value } });
  const visibleSites = () => screen.queryAllByRole("heading", { level: 3 }).map(h => h.textContent);
  expect(visibleSites()).toEqual(["Board notes"]);
  filter("  EMBEDded  ");
  expect(visibleSites()).toEqual(["Board guide", "Manual"]);
  filter("example/MIPS");
  expect(visibleSites()).toEqual(["Manual"]);
  filter("board  embedded");
  expect(visibleSites()).toEqual(["Board guide"]);
  filter("unknown");
  expect(screen.getByRole("status")).toHaveTextContent(en.no_saved_matches);
  fireEvent.click(screen.getByRole("button", { name: en.clear_filter }));
  expect(input).toHaveFocus();
  expect(input).toHaveValue("");
  expect(visibleSites()).toEqual(["Board notes"]);
  filter("Guide");
  fireEvent.keyDown(input, { key: "Escape" });
  expect(input).toHaveValue("");
  expect(useWebLinksStore.getState().collapsed).toEqual(["Embedded"]);
  expect(external).not.toHaveBeenCalled();
});

it("shows no category headings when nothing is categorized", () => {
  useWebLinksStore.setState({ links: [{ id: "1", name: "CI", url: "https://ci.example.com/" }] });
  mount();
  expect(screen.queryAllByRole("heading", { level: 2 })).toEqual([]);
});

it("folds and unfolds a category, remembering the choice", () => {
  useWebLinksStore.setState({ collapsed: [], links: [
    { id: "1", name: "Memos", url: "http://m.local/", category: "Self-hosted" },
    { id: "3", name: "Sipeed", url: "https://sipeed.com/", category: "Embedded" },
  ] });
  const view = mount();
  const toggle = screen.getByRole("button", { name: "Embedded 1" });
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(toggle);
  expect(screen.queryByRole("heading", { name: "Sipeed" })).toBeNull();
  expect(screen.getByRole("heading", { name: "Memos" })).toBeVisible();
  expect(useWebLinksStore.getState().collapsed).toEqual(["Embedded"]);
  view.unmount();
  mount();
  expect(screen.getByRole("button", { name: "Embedded 1" })).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(screen.getByRole("button", { name: "Embedded 1" }));
  expect(screen.getByRole("heading", { name: "Sipeed" })).toBeVisible();
  expect(useWebLinksStore.getState().collapsed).toEqual([]);
});
