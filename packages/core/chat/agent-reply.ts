import { api } from "../api";
import { parseWithFallback } from "../api/schema";
import { ChatSessionSchema } from "../api/schemas";
import { getCurrentWsId } from "../platform/workspace-storage";
import type { ChatSession } from "../types/chat";

/** Run one request in a fresh workspace chat. A retry may have a different task ID. */
export async function requestAgentReply(
  workspaceId: string, agentId: string, title: string, prompt: string, signal?: AbortSignal,
  options?: { cancelOnAbort?: boolean },
): Promise<string | null> {
  const checkWorkspace = () => {
    signal?.throwIfAborted();
    if (!workspaceId || workspaceId !== getCurrentWsId()) throw new Error("The workspace changed. Retry in the original workspace.");
  };
  checkWorkspace();
  const workspace = { workspaceId };
  const session = parseWithFallback<ChatSession | null>(await api.createChatSession({ agent_id: agentId, title }, workspace),
    ChatSessionSchema, null, { endpoint: "POST /api/chat/sessions" });
  checkWorkspace();
  if (!session?.id || session.workspace_id !== workspaceId || session.agent_id !== agentId) {
    throw new Error("Could not start the selected agent's chat.");
  }
  const sent = await api.sendChatMessage(session.id, prompt, undefined, { workspace });
  if (!sent.task_id || sent.steered) throw new Error("Could not start the agent task.");
  // Keep the send request alive until we have its exact ID, even if Stop was
  // pressed in flight. Never cancel the agent's other tasks or a steered turn.
  const cancelOnAbort = options?.cancelOnAbort ? signal : undefined;
  const deadline = Date.now() + 180_000;
  const poll = async () => {
    // A queued conflict task can outlive the normal reply deadline. Keep
    // Stop available and poll less often while the panel is still open.
    while (cancelOnAbort || Date.now() < deadline) {
      checkWorkspace();
      const messages = await api.listChatMessages(session.id);
      checkWorkspace();
      const reply = messages.find((m) => m.chat_session_id === session.id && m.role === "assistant"
        && (m.input_task_id ?? m.task_id) === sent.task_id);
      if (reply) {
        return reply.failure_reason ? null : reply.content || null;
      }
      await new Promise<void>(resolve => setTimeout(resolve, Date.now() >= deadline ? 10_000 : 2000));
    }
    throw new Error("Timed out waiting for the agent.");
  };
  if (!cancelOnAbort) return poll();

  let abort: (() => void) | undefined;
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(cancelOnAbort.reason);
    cancelOnAbort.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([poll(), stopped]);
  } catch (error) {
    if (cancelOnAbort.aborted) {
      const result = await api.cancelTaskById(sent.task_id, { workspace });
      if (result.id !== sent.task_id || result.status !== "cancelled") {
        throw new Error("Agent task cancellation was not confirmed.");
      }
      cancelOnAbort.throwIfAborted();
    }
    throw error;
  } finally {
    if (abort) cancelOnAbort.removeEventListener("abort", abort);
  }
}
