"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isAgentRuntimeBound } from "@multica/core/agents";
import { useAuthStore } from "@multica/core/auth";
import { chatKeys } from "@multica/core/chat/queries";
import { useWorkspaceId } from "@multica/core/hooks";
import { canAssignAgentToIssue } from "@multica/core/permissions";
import {
  ConflictResolutionError, suggestConflictResolution, type GithubBridge, type GithubConflictEdit, type GithubMerge,
} from "@multica/core/tools";
import { agentListOptions, memberListOptions } from "@multica/core/workspace/queries";
import { Button } from "@multica/ui/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@multica/ui/components/ui/select";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { ChevronDown, Loader2, Square } from "@multica/ui/icons";
import { AgentPicker } from "../chat/components/new-chat-button";
import { useT } from "../i18n";

export function GithubConflictAgent({ bridge, name, branch, state, busy, agentId, select, apply }: {
  bridge: GithubBridge; name: string; branch: string; state: GithubMerge; busy: boolean;
  agentId?: string; select: (id: string) => void; apply: (edit: GithubConflictEdit) => void;
}) {
  const { t } = useT("tools");
  const workspace = useWorkspaceId();
  const client = useQueryClient();
  const userId = useAuthStore(s => s.user?.id);
  const agents = useQuery(agentListOptions(workspace));
  const members = useQuery(memberListOptions(workspace));
  const role = members.data?.find(m => m.user_id === userId)?.role;
  const available = (agents.data ?? []).filter(agent => userId && role && !agent.archived_at && isAgentRuntimeBound(agent)
    && canAssignAgentToIssue(agent, { userId, role }).allowed);
  const agent = available.find(a => a.id === agentId);
  const files = state.conflicts.filter(f => f.local && f.original).map(f => ({ value: f.path, label: f.path }));
  const [chosen, setChosen] = useState("");
  const file = files.find(f => f.value === chosen)?.value ?? files[0]?.value;
  const [edits, setEdits] = useState<string[]>([]);
  const controller = useRef<AbortController | null>(null);
  const [stopState, setStopState] = useState<"stopping" | "stopped" | "failed">();
  useEffect(() => () => controller.current?.abort(), [workspace]);
  const ask = useMutation({
    gcTime: 0,
    retry: false,
    mutationFn: async ({ path, id, request }: { path: string; id: string; request: AbortController }) => {
      request.signal.throwIfAborted();
      const input = await bridge.conflictInput(name, branch, state.head, path).catch(() => {
        request.signal.throwIfAborted();
        throw new ConflictResolutionError("file");
      });
      request.signal.throwIfAborted();
      const replacements = await suggestConflictResolution(workspace, id, path, input, request.signal);
      request.signal.throwIfAborted();
      return { input, replacements, path, id, workspace };
    },
    onSuccess: (result, { request }) => {
      if (!request.signal.aborted && controller.current === request) setEdits(result.replacements);
    },
    onSettled: (_, error, { request }) => {
      if (request.signal.aborted) {
        if (error && error !== request.signal.reason) setStopState("failed");
        else if (controller.current === request) setStopState("stopped");
        void client.invalidateQueries({ queryKey: chatKeys.pendingTasks(workspace) });
      }
      if (controller.current === request) controller.current = null;
      void client.invalidateQueries({ queryKey: chatKeys.sessions(workspace) });
    },
  });
  const problem = ask.error instanceof ConflictResolutionError ? ask.error.reason : undefined;
  const locked = busy || ask.isPending;
  const proposal = ask.data?.workspace === workspace && ask.data.id === agent?.id && ask.data.path === file ? ask.data.input : null;
  if (!file) return <p className="text-caption text-muted-foreground">{t($ => $.github.agent.manual)}</p>;
  return <div className="space-y-2 rounded-lg bg-muted/50 p-3">
    <div className="flex flex-wrap items-center gap-2">
      <AgentPicker agents={available} userId={userId} currentAgentId={agent?.id}
        onSelect={a => { select(a.id); ask.reset(); }}
        triggerRender={<Button size="sm" variant="outline" disabled={locked} />}
        trigger={<><span className="max-w-48 truncate">{agent?.name ?? t($ => $.github.agent.choose)}</span><ChevronDown /></>} />
      {files.length > 1 ? <Select items={files} value={file} disabled={locked} onValueChange={path => {
        if (path) { setChosen(path); ask.reset(); }
      }}>
        <SelectTrigger size="sm" className="max-w-72" aria-label={t($ => $.github.agent.file)} title={file}>
          <SelectValue className="truncate" />
        </SelectTrigger>
        <SelectContent>{files.map(f => <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>)}</SelectContent>
      </Select> : <code className="max-w-72 truncate text-caption" title={file}>{file}</code>}
      {ask.isPending ? <Button size="sm" variant="outline" onClick={() => {
        setStopState("stopping");
        controller.current?.abort();
        ask.reset();
        select("");
        setEdits([]);
      }}><Square />{t($ => $.stop)}</Button> :
        <Button size="sm" disabled={locked || !agent} onClick={() => {
          if (!agent) return;
          const request = new AbortController();
          controller.current = request;
          setStopState(undefined);
          ask.mutate({ path: file, id: agent.id, request });
        }}>{t($ => $.github.agent.ask)}</Button>}
      {stopState === "stopping" && <span role="status" className="flex items-center gap-1 text-caption">
        <Loader2 className="size-4 animate-spin" />{t($ => $.github.agent.stopping)}
      </span>}
      {stopState === "stopped" && <span role="status" className="text-caption">{t($ => $.stopped)}</span>}
    </div>
    <p className="text-caption text-muted-foreground">{t($ => $.github.agent.disclosure)}</p>
    {(agents.error || members.error || (!agents.isPending && !members.isPending && !available.length)) &&
      <p role="status" className="text-caption">{t($ => $.github.agent.none)}</p>}
    {stopState === "failed" && <p role="alert" className="text-body text-destructive">{t($ => $.github.agent.stopFailed)}</p>}
    {ask.error && <p role="alert" className="text-body text-destructive">
      {problem === "file" ? t($ => $.github.agent.readFailed)
        : problem === "invalid" ? t($ => $.github.agent.invalid)
        : problem === "count" ? t($ => $.github.agent.count)
        : problem === "declined" ? t($ => $.github.agent.declined)
        : t($ => $.github.agent.failed)}
    </p>}
    {proposal && <>
      {proposal.hunks.map((hunk, index) => <div className="space-y-2 border-t pt-2" key={index}>
        <div className="grid grid-cols-2 gap-2">
          {[hunk.local, hunk.original].map((side, i) => <div className="min-w-0" key={i}>
            <span className="text-caption text-muted-foreground">{i ? t($ => $.github.original) : t($ => $.github.local)}</span>
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all text-caption">{side}</pre>
          </div>)}
        </div>
        <label className="flex flex-col gap-1 text-label">
          {t($ => $.github.agent.result, { number: index + 1 })}
          <Textarea className="max-h-60 font-mono" value={edits[index] ?? ""} disabled={locked}
            onChange={event => setEdits(edits.map((text, i) => i === index ? event.target.value : text))} />
        </label>
      </div>)}
      <Button size="sm" disabled={locked || edits.length !== proposal.hunks.length}
        onClick={() => apply({ file, version: proposal.version, replacements: edits })}>
        {t($ => $.github.agent.apply)}
      </Button>
    </>}
  </div>;
}
