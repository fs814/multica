// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { requestAgentReply } from "../chat/agent-reply";
import { setCurrentWorkspace } from "../platform/workspace-storage";
import { suggestConflictResolution } from "./github-agent";

const api = vi.hoisted(() => ({ createChatSession: vi.fn(), sendChatMessage: vi.fn(), listChatMessages: vi.fn(), cancelTaskById: vi.fn() }));
vi.mock("../api", () => ({ api }));

beforeEach(() => {
  vi.resetAllMocks();
  setCurrentWorkspace("demo", "workspace");
  api.createChatSession.mockResolvedValue({ id: "session", workspace_id: "workspace", agent_id: "chosen" });
  api.sendChatMessage.mockResolvedValue({ task_id: "task" });
  api.cancelTaskById.mockResolvedValue({ id: "task", status: "cancelled" });
});
afterEach(() => { setCurrentWorkspace(null, null); });

function suggest(content: string, signal = new AbortController().signal) {
  api.listChatMessages.mockResolvedValue([{ chat_session_id: "session", role: "assistant", task_id: "task", content }]);
  return suggestConflictResolution("workspace", "chosen", "test.ts", {
    version: "local-digest", hunks: [{ before: "", local: "ours", original: "theirs", after: "" }],
  }, signal);
}

it("addresses the selected agent and limits the payload to the chosen path and conflict context", async () => {
  await expect(suggest('{"replacements":["resolved"]}')).resolves.toEqual(["resolved"]);
  expect(api.createChatSession).toHaveBeenCalledWith(expect.objectContaining({ agent_id: "chosen" }), { workspaceId: "workspace" });
  const prompt = api.sendChatMessage.mock.calls[0]![1];
  expect(prompt).toContain("test.ts");
  expect(prompt).toContain("ours");
  expect(prompt).not.toContain("local-digest");
});

it("does not send code when the session switches agents", async () => {
  api.createChatSession.mockResolvedValue({ id: "session", workspace_id: "workspace", agent_id: "another" });
  await expect(suggest("null")).rejects.toThrow("selected agent");
  expect(api.sendChatMessage).not.toHaveBeenCalled();
});

it.each(["null", "invalid", '{"replacements":[]}', '{"replacements":["one","two"]}',
  '{"replacements":["<<<<<<< HEAD"]}', '{"replacements":["ok"],"path":"elsewhere"}'])("rejects unsafe or incomplete proposals (%#)", async content => {
  await expect(suggest(content)).rejects.toThrow();
});

it("recovers compact replies decoded by older servers without altering code escapes", async () => {
  const code = 'if (ready) {\n\n  printf("a\\nb");\n}\n';
  const damaged = '{"replacements":["if (ready) {\n\n  printf(\\"a\\\\nb\\");\n}\n"]}';
  await expect(suggest(damaged)).resolves.toEqual([code]);
  await expect(suggest(JSON.stringify({ replacements: [code] }, null, 2))).resolves.toEqual([code]);
});

it("keeps safety checks in the compatibility path", async () => {
  await expect(suggest('{"replacements":["one\n=======\ntwo"]}')).rejects.toMatchObject({ reason: "invalid" });
  await expect(suggest('{"replacements":["a\nb","c"]}')).rejects.toMatchObject({ reason: "count" });
  await expect(suggest("null")).rejects.toMatchObject({ reason: "declined" });
});

it("stops before sending conflict text if cancelled while opening the chat", async () => {
  const request = new AbortController();
  const result = suggest("null", request.signal);
  request.abort();
  await expect(result).rejects.toBe(request.signal.reason);
  expect(api.sendChatMessage).not.toHaveBeenCalled();
  expect(api.cancelTaskById).not.toHaveBeenCalled();
});

it("waits for the task ID after Stop during send and cancels only that task in its original workspace", async () => {
  const request = new AbortController();
  let acknowledge!: (reply: { task_id: string }) => void;
  api.sendChatMessage.mockImplementationOnce(() => new Promise(resolve => { acknowledge = resolve; }));
  const result = suggest("null", request.signal);
  await vi.waitFor(() => expect(acknowledge).toBeDefined());
  request.abort();
  setCurrentWorkspace("other", "other");
  acknowledge({ task_id: "task" });
  await expect(result).rejects.toBe(request.signal.reason);
  expect(api.listChatMessages).not.toHaveBeenCalled();
  expect(api.cancelTaskById).toHaveBeenCalledTimes(1);
  expect(api.cancelTaskById).toHaveBeenCalledWith("task", { workspace: { workspaceId: "workspace" } });
});

it("cancels a running task even while polling is blocked", async () => {
  const request = new AbortController();
  api.listChatMessages.mockImplementationOnce(() => new Promise(() => {}));
  const result = suggest("null", request.signal);
  await vi.waitFor(() => expect(api.listChatMessages).toHaveBeenCalled());
  request.abort();
  await expect(result).rejects.toBe(request.signal.reason);
  expect(api.cancelTaskById).toHaveBeenCalledTimes(1);
});

it("reports an unconfirmed cancellation while waiting between polls", async () => {
  const request = new AbortController();
  api.listChatMessages.mockResolvedValueOnce([]);
  api.cancelTaskById.mockResolvedValueOnce({ id: "another", status: "cancelled" });
  const result = suggest("null", request.signal);
  await vi.waitFor(() => expect(api.listChatMessages).toHaveBeenCalled());
  request.abort();
  await expect(result).rejects.toThrow("not confirmed");
});

it("does not cancel an already completed task or a steered turn", async () => {
  const request = new AbortController();
  await suggest('{"replacements":["ok"]}', request.signal);
  request.abort();
  const next = new AbortController();
  api.sendChatMessage.mockImplementationOnce(async () => {
    next.abort();
    return { task_id: "another", steered: true };
  });
  await expect(suggest("null", next.signal)).rejects.toThrow("start the agent task");
  expect(api.cancelTaskById).not.toHaveBeenCalled();
});

it("leaves other chat callers' tasks alone when they stop polling", async () => {
  const request = new AbortController();
  api.listChatMessages.mockImplementationOnce(async () => { request.abort(); return []; });
  await expect(requestAgentReply("workspace", "chosen", "Other", "prompt", request.signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(api.cancelTaskById).not.toHaveBeenCalled();
});

it("keeps Stop available after three minutes in the queue and polls less frequently", async () => {
  vi.useFakeTimers();
  try {
    const request = new AbortController();
    api.listChatMessages.mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + 181_000);
      return [];
    });
    const result = suggest("null", request.signal);
    await vi.advanceTimersByTimeAsync(9000);
    expect(api.listChatMessages).toHaveBeenCalledTimes(1);
    request.abort();
    await expect(result).rejects.toBe(request.signal.reason);
    expect(api.cancelTaskById).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
