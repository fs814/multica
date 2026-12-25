"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { isAgentRuntimeBound } from "@multica/core/agents";
import { useAuthStore } from "@multica/core/auth";
import { useWorkspaceId } from "@multica/core/hooks";
import { canAssignAgentToIssue } from "@multica/core/permissions";
import { agentListOptions, memberListOptions } from "@multica/core/workspace/queries";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Button } from "@multica/ui/components/ui/button";
import { ChevronDown, Loader2 } from "@multica/ui/icons";
import { AgentPicker } from "../chat/components/new-chat-button";
import { useT } from "../i18n";

export function ZoteroOrganizer({ enabled, pending, onOrganize }: {
  enabled: boolean;
  pending: boolean;
  onOrganize: (target: { workspaceId: string; agentId: string; trashOriginal: boolean }) => void;
}) {
  const { t } = useT("zotero");
  const workspaceId = useWorkspaceId();
  const userId = useAuthStore((s) => s.user?.id);
  const [agentId, setAgentId] = useState<string>();
  const [trashOriginal, setTrashOriginal] = useState(true);
  const agents = useQuery(agentListOptions(workspaceId));
  const members = useQuery(memberListOptions(workspaceId));
  const role = members.data?.find((m) => m.user_id === userId)?.role;
  const available = (agents.data ?? []).filter((a) => !a.archived_at && role
    && canAssignAgentToIssue(a, { userId: userId ?? null, role }).allowed);
  const selected = available.find((a) => a.id === agentId && isAgentRuntimeBound(a));
  const error = agents.error ?? members.error;

  return <div className="flex flex-wrap items-center gap-2">
    <AgentPicker agents={available} userId={userId} currentAgentId={selected?.id}
      onSelect={(agent) => setAgentId(agent.id)}
      triggerRender={<Button size="sm" variant="outline" disabled={pending} />}
      trigger={<><span className="max-w-48 truncate">{selected?.name ?? t(($) => $.choose_agent)}</span><ChevronDown className="size-4" /></>} />
    <Button size="sm" disabled={!enabled || !selected || pending}
      onClick={() => selected && onOrganize({ workspaceId, agentId: selected.id, trashOriginal })}>
      {pending && <Loader2 className="size-4 animate-spin" />}{t(($) => $.organize)}
    </Button>
    <label className="flex items-center gap-2 text-body">
      <Checkbox checked={trashOriginal} disabled={pending} onCheckedChange={(on) => setTrashOriginal(on === true)} />
      {t(($) => $.organize_trash)}
    </label>
    {error ? <span role="alert" className="text-caption text-destructive">{error.message}</span>
      : <span className="text-caption text-muted-foreground">{t(($) => $.organize_hint)}</span>}
  </div>;
}
