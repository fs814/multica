// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setCurrentWorkspace } from "../platform/workspace-storage";
import { parseWebResults, searchWeb } from "./search";

const api = vi.hoisted(() => ({
  createChatSession: vi.fn(), sendChatMessage: vi.fn(), listChatMessages: vi.fn(),
}));
vi.mock("../api", () => ({ api }));

const site = { name: " Docs ", url: "https://docs.example", collection: " Code " };
const search = (controller = new AbortController()) => searchWeb("ws", "agent", "example docs", controller.signal);

beforeEach(() => {
  vi.resetAllMocks();
  setCurrentWorkspace("workspace", "ws");
  api.createChatSession.mockResolvedValue({ id: "session", workspace_id: "ws", agent_id: "agent" });
  api.sendChatMessage.mockResolvedValue({ task_id: "task" });
});
afterEach(() => { setCurrentWorkspace(null, null); vi.useRealTimers(); });

it("accepts fenced results and filters duplicates, unsafe URLs and malformed entries", () => {
  const content = JSON.stringify([site, null, { ...site, url: "https://docs.example/" }, { ...site, url: "file:///tmp" },
    { ...site, url: "javascript:alert(1)" }, { ...site, url: "https://user:secret@example.com" }, { url: site.url }]);
  expect(parseWebResults(["```json", content, "```"].join("\n"))).toEqual([
    { name: "Docs", url: "https://docs.example/", category: "Code", description: "" },
  ]);
  expect(parseWebResults("[]")).toEqual([]);
  expect(() => parseWebResults("No search available")).toThrow();
  expect(() => parseWebResults('[{"name":"File","url":"file:///tmp"}]')).toThrow();
});

it("checks workspace and agent before sending the query", async () => {
  api.createChatSession.mockResolvedValueOnce({ id: "session", workspace_id: "other", agent_id: "agent" });
  await expect(search()).rejects.toThrow("selected agent");
  api.createChatSession.mockResolvedValueOnce({ id: "session", workspace_id: "ws", agent_id: "other" });
  await expect(search()).rejects.toThrow("selected agent");
  expect(api.sendChatMessage).not.toHaveBeenCalled();
});

it("waits for the matching task and ignores unrelated messages", async () => {
  const reply = { role: "assistant", chat_session_id: "session", task_id: "task" };
  api.listChatMessages.mockResolvedValue([
    { ...reply, task_id: "other", content: "[]" },
    { ...reply, chat_session_id: "other", content: "[]" },
    { ...reply, task_id: "retry", input_task_id: "task", content: JSON.stringify([site]) },
  ]);
  expect(await search()).toHaveLength(1);
  expect(api.sendChatMessage).toHaveBeenCalledWith("session", expect.stringContaining('{"query":"example docs"}'),
    undefined, { workspace: { workspaceId: "ws" } });
});

it("stops polling when dismissed and ignores replies after switching workspaces", async () => {
  vi.useFakeTimers();
  api.listChatMessages.mockResolvedValue([]);
  const controller = new AbortController();
  const waiting = expect(search(controller)).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(1);
  controller.abort();
  await vi.advanceTimersByTimeAsync(2000);
  await waiting;
  expect(api.listChatMessages).toHaveBeenCalledTimes(1);
  api.listChatMessages.mockImplementationOnce(() => {
    setCurrentWorkspace("another", "other");
    return [{ role: "assistant", chat_session_id: "session", task_id: "task", content: JSON.stringify([site]) }];
  });
  await expect(search()).rejects.toThrow("workspace changed");
});
