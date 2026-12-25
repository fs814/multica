// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setCurrentWorkspace } from "../platform/workspace-storage";
import { parseZoteroPlan, planZoteroFiles } from "./organize";

const api = vi.hoisted(() => ({
  createChatSession: vi.fn(), sendChatMessage: vi.fn(), listChatMessages: vi.fn(),
}));
vi.mock("../api", () => ({ api }));

describe("Zotero agent plan", () => {
  it("accepts fenced JSON and canonicalizes suggestions in selection order", () => {
    const content = '[{"index":1,"path":" Papers / AI "},{"index":0,"path":"Slides"}]';
    expect(parseZoteroPlan(["```json", content, "```"].join("\n"), 2)).toEqual(["Slides", "Papers/AI"]);
  });

  it.each([
    "No recommendation", "[]", '[{"index":0,"path":"One"},{"index":0,"path":"Two"}]',
    '[{"index":0,"path":"Books","library":"group"}]', '[{"index":-1,"path":"Books"}]',
    '[{"index":0,"path":"/absolute"}]', '[{"index":0,"path":"A//B"}]',
    '[{"index":0,"path":"A/../B"}]', '[{"index":0,"path":"https://invalid.example"}]',
    JSON.stringify([{ index: 0, path: "A\\B" }]), JSON.stringify([{ index: 0, path: "A\nB" }]),
    JSON.stringify([{ index: 0, path: "A".repeat(513) }]),
  ])("rejects invalid plans (%#)", (content) => {
    expect(() => parseZoteroPlan(content, content.includes("Two") ? 2 : 1)).toThrow("invalid Zotero plan");
  });

  const plan = () => planZoteroFiles("ws", "agent", [{ name: "slides.pdf" }], []);
  beforeEach(() => {
    vi.resetAllMocks();
    setCurrentWorkspace("test", "ws");
    api.createChatSession.mockResolvedValue({ id: "chat", workspace_id: "ws", agent_id: "agent" });
    api.sendChatMessage.mockResolvedValue({ task_id: "task" });
  });
  afterEach(() => {
    vi.useRealTimers();
    setCurrentWorkspace(null, null);
  });

  it("withholds file names from a mismatched chat", async () => {
    api.createChatSession.mockResolvedValue({ id: "chat", workspace_id: "elsewhere", agent_id: "agent" });
    await expect(plan()).rejects.toThrow("selected agent");
    expect(api.sendChatMessage).not.toHaveBeenCalled();
  });

  it("ignores unrelated replies and stops on a workspace change", async () => {
    vi.useFakeTimers();
    api.listChatMessages.mockResolvedValue([{ role: "assistant", task_id: "task", chat_session_id: "other", content: "bad" }]);
    const result = expect(plan()).rejects.toThrow("workspace changed");
    await vi.advanceTimersByTimeAsync(1);
    setCurrentWorkspace("elsewhere", "other");
    await vi.advanceTimersByTimeAsync(2000);
    await result;
    expect(api.listChatMessages).toHaveBeenCalledTimes(1);
  });

  it("reports failed turns and bounds the wait for a missing reply", async () => {
    api.listChatMessages.mockResolvedValueOnce([{ role: "assistant", task_id: "task", chat_session_id: "chat", failure_reason: "timeout" }]);
    await expect(plan()).rejects.toThrow("failed to classify");
    vi.useFakeTimers();
    api.listChatMessages.mockResolvedValue([]);
    const timeout = expect(plan()).rejects.toThrow("Timed out");
    await vi.advanceTimersByTimeAsync(180_000);
    await timeout;
  });
});
