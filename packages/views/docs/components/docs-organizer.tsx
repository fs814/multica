"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isAgentRuntimeBound } from "@multica/core/agents";
import { useAuthStore } from "@multica/core/auth";
import { chatKeys } from "@multica/core/chat/queries";
import { DocsOrganizerError, docTreeOptions, organizeDocs, parseDocLocation, useDocSidebarStore, type OrganizerSource } from "@multica/core/docs";
import { docFile, DOC_MAX_BYTES, type DocFolderBridge, type LinkedDocFolder } from "@multica/core/docs/linked-folders";
import { useWorkspacePaths } from "@multica/core/paths";
import { getCurrentWsId } from "@multica/core/platform";
import { canAssignAgentToIssue } from "@multica/core/permissions";
import { agentListOptions, memberListOptions } from "@multica/core/workspace/queries";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { ChevronDown, Folder, Loader2 } from "@multica/ui/icons";
import { AgentPicker } from "../../chat/components/new-chat-button";
import { useT } from "../../i18n";

type Props = {
  workspace: string;
  bridge?: DocFolderBridge;
  opened?: LinkedDocFolder;
  current?: { path: string; text: string };
  navigate: (id: string, file?: string) => void;
};

export function DocsOrganizer({ workspace, bridge, opened, current, navigate }: Props) {
  const { t } = useT("docs");
  const paths = useWorkspacePaths();
  const client = useQueryClient();
  const base = useQuery({
    queryKey: ["linked-folders", workspace, "knowledge-base"],
    queryFn: async () => await bridge?.knowledgeBase?.(workspace) ?? null,
    retry: false,
  });
  const userId = useAuthStore(s => s.user?.id);
  const agents = useQuery(agentListOptions(workspace));
  const members = useQuery(memberListOptions(workspace));
  const role = members.data?.find(m => m.user_id === userId)?.role;
  const available = (agents.data ?? []).filter(a => userId && role && !a.archived_at && isAgentRuntimeBound(a)
    && canAssignAgentToIssue(a, { userId, role }).allowed);
  const agentId = useDocSidebarStore(s => s.organizerAgentId);
  const agent = available.find(a => a.id === agentId);
  const home = base.data?.folder;
  useEffect(() => {
    const config = useDocSidebarStore.getState();
    if (home && !config.docsSource && getCurrentWsId() === workspace) config.setDocsSource(home);
  }, [home, workspace]);
  const folder = opened ?? home;
  const docs = useQuery(docTreeOptions(workspace)).data?.docs ?? [];
  const [location, setLocation] = useState<string>();
  const [pageText, setPageText] = useState("");
  const filePicker = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const run = useMutation({
    mutationFn: (source: OrganizerSource) => {
      if (!agent || !bridge || !home) throw new Error("Select an agent and link Settings/markdown.");
      request.current = new AbortController();
      return organizeDocs({ workspace, agentId: agent.id, source, store: bridge, folder, signal: request.current.signal });
    },
    onSuccess: (saved, source) => {
      if (source.type !== "index") { setLocation(""); setFile(undefined); setPageText(""); }
      void client.invalidateQueries({ queryKey: ["linked-folder-page", workspace, saved.folderId] });
    },
    onSettled: () => { void client.invalidateQueries({ queryKey: chatKeys.sessions(workspace) }); },
  });
  const busy = run.isPending;
  const failure = run.error instanceof DocsOrganizerError ? run.error.reason : "failed";
  const disabled = busy || !agent || !home;
  const input = location ?? current?.path ?? "";
  const path = input.trim();
  const parsed = parseDocLocation(path, !!bridge?.readLocalFile, !!folder);
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const docPath = origin && path.startsWith(origin + "/") ? path.slice(origin.length) : path;
  const doc = docPath.startsWith("/") ? docs.find(d => docPath === paths.docDetail(d.id)) : undefined;
  const source: OrganizerSource | null = file
    ? docFile(file.name) && file.size <= DOC_MAX_BYTES ? { type: "file", file } : null
    : doc ? { type: "doc", id: doc.id }
    : current && path === current.path ? { type: "current", ...current } : parsed;
  if (!bridge) return null;
  return <section aria-label={t($ => $.organizer.mine)} className="flex flex-col gap-2 rounded-lg border p-3">
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-label font-medium">{t($ => $.organizer.mine)}</span>
      <span className="min-w-0 flex-1 truncate text-body text-muted-foreground" title={home?.local}>
        {home?.local ?? (base.isPending ? t($ => $.history.loading) : t($ => $.organizer.missing))}
      </span>
      {home && <Button size="sm" variant="outline" disabled={busy} onClick={() => navigate(home.id, "README.md")}>
        <Folder />{t($ => $.organizer.open)}
      </Button>}
      <AgentPicker agents={available} userId={userId} currentAgentId={agent?.id}
        onSelect={a => { useDocSidebarStore.getState().setOrganizerAgent(a.id); run.reset(); }}
        triggerRender={<Button size="sm" variant="outline" disabled={busy} />}
        trigger={<><span className="max-w-40 truncate">{agent?.name ?? t($ => $.organizer.choose)}</span><ChevronDown /></>} />
      <Button size="sm" disabled={disabled}
        onClick={() => run.mutate({ type: "index" })}>{t($ => $.organizer.index)}</Button>
    </div>
    <form className="flex flex-wrap items-center gap-2" onSubmit={event => {
      event.preventDefault();
      if (!disabled && source) run.mutate(source.type === "url" ? { ...source, text: pageText } : source);
    }}>
      <Input type="text" value={input} maxLength={4096} className="min-w-0 flex-1 basis-56"
        aria-label={t($ => $.organizer.source)} placeholder={t($ => $.organizer.source)}
        autoComplete="off" spellCheck={false} disabled={busy}
        onChange={e => { setLocation(e.target.value); setFile(undefined); setPageText(""); run.reset(); }} />
      <input hidden ref={filePicker} type="file" accept=".md,.mdx,.markdown,.txt,.rst,.org,.adoc,.asciidoc"
        disabled={busy} onChange={e => {
          const picked = e.target.files?.[0];
          e.target.value = "";
          if (!picked) return;
          setFile(picked);
          setPageText("");
          setLocation(picked.name);
          run.reset();
        }} />
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => filePicker.current?.click()}>
        <Folder />{t($ => $.organizer.file)}
      </Button>
      <Button type="submit" size="sm" variant="outline" disabled={disabled || !source}>{t($ => $.organizer.add)}</Button>
      {source?.type === "url" && <Textarea className="max-h-48 basis-full animate-in fade-in duration-150 ease-ui-out motion-reduce:animate-none"
        aria-label={t($ => $.organizer.pageText)} placeholder={t($ => $.organizer.pageText)}
        disabled={busy} value={pageText} onChange={e => { setPageText(e.target.value); run.reset(); }} />}
    </form>
    {path && !source && <p className="text-caption text-muted-foreground">{t($ => $.organizer.invalid)}</p>}
    <p className="text-caption text-muted-foreground">{t($ => $.organizer.hint)}</p>
    {busy ? <p role="status" className="flex items-center gap-2 text-body"><Loader2 className="size-4 animate-spin" />{t($ => $.organizer.pending)}</p>
      : (run.isError && run.error.name !== "AbortError") || agents.isError || members.isError || base.isError ? <p role="alert" className="text-body text-destructive">{t($ => $.organizer[failure])}</p>
      : run.data ? <p role="status" className="text-body wrap-anywhere">{t($ => $.organizer.saved)}{" "}
        <button className="text-brand hover:underline" onClick={() => run.data && navigate(run.data.folderId, run.data.filename)}>{run.data.filename}</button>
        {run.data.partial && " · " + t($ => $.organizer.partial)}</p>
      : !agents.isPending && !members.isPending && !available.length ? <p className="text-caption">{t($ => $.organizer.none)}</p>
      : null}
  </section>;
}
