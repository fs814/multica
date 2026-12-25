"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isAgentRuntimeBound } from "@multica/core/agents";
import { useAuthStore } from "@multica/core/auth";
import { chatKeys } from "@multica/core/chat/queries";
import { useWorkspaceId } from "@multica/core/hooks";
import { canAssignAgentToIssue } from "@multica/core/permissions";
import { getCurrentWsId } from "@multica/core/platform";
import { searchWeb, useWebLinksStore, type WebSearchResult } from "@multica/core/web-links";
import { agentListOptions, memberListOptions } from "@multica/core/workspace/queries";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Input } from "@multica/ui/components/ui/input";
import { Check, ChevronDown, ExternalLink, FolderInput, Loader2, Search, X } from "@multica/ui/icons";
import { AgentPicker } from "../chat/components/new-chat-button";
import { useT } from "../i18n";
import { openExternal } from "../platform/open-external";

export function WebSearchBar({ categories }: { categories: string[] }) {
  const workspaceId = useWorkspaceId();
  return <WorkspaceSearch key={workspaceId} workspaceId={workspaceId} categories={categories} />;
}

function WorkspaceSearch({ workspaceId, categories }: { workspaceId: string; categories: string[] }) {
  const { t } = useT("web-links");
  const client = useQueryClient();
  const userId = useAuthStore(s => s.user?.id);
  const [agentId, setAgentId] = useState<string>();
  const [query, setQuery] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const agents = useQuery(agentListOptions(workspaceId));
  const members = useQuery(memberListOptions(workspaceId));
  const role = members.data?.find(m => m.user_id === userId)?.role;
  const available = (agents.data ?? []).filter(agent => !agent.archived_at && isAgentRuntimeBound(agent)
    && userId && role && canAssignAgentToIssue(agent, { userId, role }).allowed);
  const selected = available.find(a => a.id === agentId);
  const search = useMutation({
    mutationFn: ({ id, text, signal }: { id: string; text: string; signal: AbortSignal }) =>
      searchWeb(workspaceId, id, text, signal),
    onSettled: () => { void client.invalidateQueries({ queryKey: chatKeys.sessions(workspaceId) }); },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!selected || !query.trim() || search.isPending) return;
    request.current = new AbortController();
    search.mutate({ id: selected.id, text: query.trim(), signal: request.current.signal });
  };
  const dismiss = () => {
    request.current?.abort();
    search.reset();
  };

  return <section className="flex flex-col gap-3 rounded-lg border p-3" aria-label={t($ => $.search)}>
    <div className="flex flex-wrap items-center gap-2">
      <AgentPicker agents={available} userId={userId} currentAgentId={selected?.id}
        onSelect={agent => setAgentId(agent.id)}
        triggerRender={<Button size="sm" variant="outline" disabled={search.isPending} />}
        trigger={<><span className="max-w-48 truncate">{selected?.name ?? t($ => $.choose_agent)}</span><ChevronDown /></>} />
      <form className="order-last flex min-w-0 flex-1 basis-full items-center gap-2 sm:order-none sm:basis-72" onSubmit={submit}>
        <Input type="search" className="min-w-0 flex-1" maxLength={1000} value={query}
          aria-label={t($ => $.query)} placeholder={t($ => $.query)} disabled={search.isPending}
          onChange={event => setQuery(event.target.value)} />
        <Button type="submit" size="sm" disabled={!selected || !query.trim() || search.isPending}>
          {search.isPending ? <Loader2 className="animate-spin" /> : <Search />}{t($ => $.search)}
        </Button>
      </form>
      {!search.isIdle && <Button size="icon-sm" variant="ghost" className="ml-auto" onClick={dismiss}
        aria-label={search.isPending ? t($ => $.stop_waiting) : t($ => $.dismiss)}><X /></Button>}
    </div>
    {search.isIdle && <p className="text-caption text-muted-foreground">
      {agents.isError || members.isError ? t($ => $.agents_error) :
        !agents.isPending && !members.isPending && !available.length ? t($ => $.no_agents) : t($ => $.search_hint)}
    </p>}
    {search.isPending && <p role="status" className="text-body text-muted-foreground">{t($ => $.searching)}</p>}
    {search.isError && <p role="alert" className="text-body text-destructive">{t($ => $.search_error)}</p>}
    {search.isSuccess && (search.data.length
      ? <SearchResults results={search.data} categories={categories} workspaceId={workspaceId} query={search.variables.text}
          onOrganized={() => {
            setQuery("");
            search.reset();
          }} />
      : <p role="status" className="text-body text-muted-foreground">{t($ => $.no_results)}</p>)}
  </section>;
}

function SearchResults({ results, categories, workspaceId, query, onOrganized }: {
  results: WebSearchResult[]; categories: string[]; workspaceId: string; query: string;
  onOrganized: () => void;
}) {
  const { t } = useT("web-links");
  const listId = useId();
  const links = useWebLinksStore(state => state.links);
  const saveResults = useWebLinksStore(state => state.saveResults);
  const saved = new Map(links.map(link => [link.url, link.category ?? t($ => $.uncategorized)]));
  const [error, setError] = useState(false);
  const [rows, setRows] = useState(() => results.map(result => ({
    ...result, checked: !saved.has(result.url),
    category: categories.find(c => c.toLowerCase() === result.category?.toLowerCase()) ?? result.category ?? query.slice(0, 60),
  })));
  const chosen = rows.filter(row => row.checked && !saved.has(row.url));
  const update = (index: number, patch: { checked?: boolean; category?: string }) =>
    setRows(prev => prev.map((row, i) => i === index ? { ...row, ...patch } : row));
  const organize = () => {
    if (getCurrentWsId() !== workspaceId) { setError(true); return; }
    try {
      saveResults(chosen);
    } catch { setError(true); return; }
    onOrganized();
  };
  return <>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="min-w-0 wrap-anywhere text-label font-medium">{t($ => $.results, { query })}</h2>
      <Button size="sm" variant="outline" onClick={organize} disabled={!chosen.length || chosen.some(row => !row.category.trim())}>
        <FolderInput />{t($ => $.organize)} ({chosen.length})
      </Button>
    </div>
    {error && <p role="alert" className="text-body text-destructive">{t($ => $.save_error)}</p>}
    <datalist id={listId}>{categories.map(category => <option key={category} value={category} />)}</datalist>
    <ul className="divide-y">
      {rows.map((site, i) => <li key={site.url} className="flex flex-wrap items-center gap-3 py-3">
        <div className="flex min-w-0 flex-1 basis-64 items-start gap-3">
          <Checkbox className="mt-1" checked={site.checked && !saved.has(site.url)} disabled={saved.has(site.url)}
            aria-label={t($ => $.select_result, { name: site.name })} onCheckedChange={on => update(i, { checked: on === true })} />
          <div className="min-w-0">
            <button type="button" className="rounded-sm text-left text-label font-medium wrap-anywhere text-brand hover:underline focus-visible:outline-2 focus-visible:outline-ring"
              onClick={() => openExternal(site.url)} title={t($ => $.open_browser)}>
              {site.name} <ExternalLink className="inline size-3.5" />
            </button>
            <p className="break-all text-caption text-muted-foreground">{site.url}</p>
            {site.description && <p className="mt-1 break-words text-body">{site.description}</p>}
          </div>
        </div>
        {saved.has(site.url)
          ? <span className="flex items-center gap-1 text-caption wrap-anywhere text-muted-foreground"><Check className="size-4 shrink-0" />{t($ => $.saved)} · {saved.get(site.url)}</span>
          : <Input className="w-full sm:w-48" list={listId} maxLength={60} value={site.category}
            placeholder={t($ => $.category)} aria-label={t($ => $.collection_for, { name: site.name })}
            onChange={event => update(i, { category: event.target.value })} />}
      </li>)}
    </ul>
  </>;
}
