import type { ChatSession } from "@multica/core/types";

// A project attached as context is still a private conversation. Channel
// bindings survive retirement, so exclude historical external routes too.
export function directChats(sessions: readonly ChatSession[], userId: string | undefined) {
  if (!userId) return [];
  return sessions.filter((session) =>
    session.creator_id === userId &&
    !session.is_project_main &&
    !session.channel_source &&
    session.is_current_channel_route == null,
  );
}
