"use client";

import { memo, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  githubKeys, parseToolRun, toolsRunsOptions, toolOutputOptions,
  type GithubAction, type GithubBridge, type GithubConflictEdit, type GithubMerge, type GithubRepository, type ToolRun,
} from "@multica/core/tools";
import { Button } from "@multica/ui/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@multica/ui/components/ui/dialog";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { Input } from "@multica/ui/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@multica/ui/components/ui/select";
import { Command, CommandInput, CommandItem, CommandList } from "@multica/ui/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@multica/ui/components/ui/popover";
import { ChevronDown, GitBranch, Lock, RefreshCw, Square, Terminal } from "@multica/ui/icons";
import { SegmentedToggle } from "../common/segmented-toggle";
import { useT } from "../i18n";
import { PAGE_GUTTER, PageHeader } from "../layout/page-header";
import { GithubConflictAgent } from "./github-conflict-agent";
import { RunStatus } from "./tools-page";

export function GithubPage({ bridge }: { bridge?: GithubBridge }) {
  const { t } = useT("tools");
  return <>
    <PageHeader><h1 className="text-label font-medium">{t($ => $.github.title)}</h1></PageHeader>
    <div className={"flex min-h-0 flex-1 flex-col gap-3 py-4 " + PAGE_GUTTER}>
      {bridge ? <Repositories bridge={bridge} /> :
        <p className="text-body text-muted-foreground">{t($ => $.github.desktop)}</p>}
    </div>
  </>;
}

function Repositories({ bridge }: { bridge: GithubBridge }) {
  const { t } = useT("tools");
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "forks" | "local">("all");
  const catalog = useQuery({
    queryKey: githubKeys.catalog, queryFn: () => bridge.list(), staleTime: 60_000, retry: false,
    refetchOnWindowFocus: false,
  });
  const runs = useQuery(toolsRunsOptions(bridge, githubKeys));
  const refreshed = useRef(new Set<string>());
  useEffect(() => {
    if (!catalog.data || !runs.data) return;
    // A clone can finish while this tab is unmounted. Re-index the new checkout once.
    const completed = runs.data.filter(run => run.status === "succeeded" && !refreshed.current.has(run.id)
      && ((run.label?.startsWith("clone · ") && catalog.data.repositories.some(repo => repo.name === run.path && !repo.cloned))
        || (/^(pull|upstream|finish|abort) · /.test(run.label ?? "") && Date.parse(run.finishedAt ?? "") > catalog.dataUpdatedAt)));
    if (completed.length) {
      for (const run of completed) refreshed.current.add(run.id);
      void client.invalidateQueries({ queryKey: githubKeys.catalog });
    }
  }, [client, runs.data, catalog.data, catalog.dataUpdatedAt]);
  const all = catalog.data?.repositories ?? [];
  const query = search.trim().toLowerCase();
  const rows = all.filter(repo => (filter === "all" || (filter === "local" ? repo.cloned : repo.parent)) &&
    [repo.name, repo.parent, repo.path, repo.localBranch].some(value => value?.toLowerCase().includes(query)));
  const error = catalog.error ?? runs.error;
  return <>
    <div className="flex flex-wrap items-center gap-3">
      {catalog.data && <span className="text-label font-medium">{catalog.data.account}
        <span className="ml-2 text-muted-foreground">{rows.length} / {all.length}</span></span>}
      <Input className="min-w-48 flex-1" aria-label={t($ => $.github.search)} placeholder={t($ => $.github.search)}
        value={search} onChange={event => setSearch(event.target.value)} />
      <SegmentedToggle value={filter} onChange={setFilter}
        options={[["all", t($ => $.github.all)], ["forks", t($ => $.github.forks)], ["local", t($ => $.github.local)]]} />
      <Button size="sm" variant="outline" disabled={catalog.isFetching} onClick={() => {
        void catalog.refetch();
        void client.invalidateQueries({ queryKey: ["local-github", "merge"] });
        void client.invalidateQueries({ queryKey: ["local-github", "branches"] });
      }}>
        <RefreshCw className={catalog.isFetching ? "animate-spin" : ""} />{t($ => $.refresh)}
      </Button>
    </div>
    <p className="text-caption text-muted-foreground">{t($ => $.github.hint)}</p>
    {error && <p role="alert" className="text-body text-destructive">{error.message}</p>}
    {catalog.isPending ? <p role="status">{t($ => $.github.loading)}</p> : catalog.data && (
      rows.length === 0 ? <p className="text-body text-muted-foreground">{t($ => $.github.empty)}</p> :
        <div className="min-h-0 overflow-auto rounded-lg border">
          <table className="w-full text-left text-body">
            <thead className="sticky top-0 z-10 bg-muted text-caption text-muted-foreground">
              <tr>{[t($ => $.github.repo), t($ => $.github.branch), t($ => $.github.sync), t($ => $.github.local),
                t($ => $.github.original), t($ => $.github.resolve), t($ => $.phases.build), t($ => $.phases.run), t($ => $.github.publish)].map(label =>
                <th key={label} className="px-3 py-2 font-medium">{label}</th>)}</tr>
            </thead>
            {rows.map(repo => <RepositoryRow key={repo.name} repo={repo} bridge={bridge}
              run={runs.data?.find(item => item.path === repo.name)} />)}
          </table>
        </div>
    )}
  </>;
}

function BranchPicker({ repo, bridge, value, select, upstream = false }: {
  repo: GithubRepository; bridge: GithubBridge; value: string; select: (branch: string) => void; upstream?: boolean;
}) {
  const { t } = useT("tools");
  const label = upstream ? t($ => $.github.source) : t($ => $.github.branch);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(80);
  const branches = useQuery({
    queryKey: ["local-github", "branches", repo.name, upstream ? repo.parent : null],
    queryFn: () => bridge.branches(repo.name, upstream), enabled: open, retry: false, staleTime: 300_000,
  });
  const defaults = upstream ? [repo.originalBranch] : [repo.localBranch, repo.defaultBranch];
  const matches = open ? Array.from(new Set([value, ...defaults, ...(branches.data ?? [])]))
    .filter((name): name is string => !!name && name.toLowerCase().includes(query.toLowerCase())) : [];
  return <Popover open={open} onOpenChange={next => { setOpen(next); setQuery(""); setLimit(80); }}>
    <PopoverTrigger render={<Button size="sm" variant="outline" className="max-w-44" aria-label={label} title={value} />}>
      <span className="truncate">{value}</span><ChevronDown />
    </PopoverTrigger>
    <PopoverContent className="w-80 p-0" align="start">
      <Command shouldFilter={false} label={label}>
        <CommandInput placeholder={label} value={query} onValueChange={text => { setQuery(text); setLimit(80); }} />
        {branches.error && <p role="alert" className="p-2 text-caption text-destructive">{branches.error.message}</p>}
        <div className="px-3 pt-2 text-caption text-muted-foreground" role="status">
          {branches.isFetching ? t($ => $.github.loading) : label + " (" + matches.length + ")"}
        </div>
        <CommandList onScroll={({ currentTarget }) => {
          if (currentTarget.scrollTop + currentTarget.clientHeight >= currentTarget.scrollHeight - 80) setLimit(size => size + 80);
        }}>
          {matches.slice(0, limit).map(name => <CommandItem key={name} value={name} onSelect={() => {
            select(name);
            setOpen(false);
          }}><span className="break-all">{name}</span></CommandItem>)}
        </CommandList>
      </Command>
    </PopoverContent>
  </Popover>;
}

function Choice({ label, value, values, select }: {
  label: string; value: string; values: string[]; select: (value: string) => void;
}) {
  const items = values.map(item => ({ value: item, label: item.split("/").at(-1) }));
  return <Select items={items} value={value} onValueChange={item => { if (item) select(item); }}>
    <SelectTrigger size="sm" aria-label={label} title={value} className="max-w-44">
      <SelectValue className="truncate" />
    </SelectTrigger>
    <SelectContent>{items.map(item => <SelectItem key={item.value} value={item.value} title={item.value}>
      {item.label}
    </SelectItem>)}</SelectContent>
  </Select>;
}

const RepositoryRow = memo(function RepositoryRow({ bridge, repo, run }: {
  bridge: GithubBridge; repo: GithubRepository; run?: ToolRun;
}) {
  const { t } = useT("tools");
  const client = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState("");
  const [source, setSource] = useState("");
  const [publishing, setPublishing] = useState(false);
  const [agentId, setAgentId] = useState<string>();
  const [resolving, setResolving] = useState(false);
  const original = source || repo.originalBranch;
  const merge = useQuery({
    queryKey: ["local-github", "merge", repo.name, repo.path, repo.localBranch, run?.id, run?.status],
    queryFn: () => bridge.mergeState(repo.name),
    enabled: repo.cloned && !!repo.parent && run?.status !== "running", retry: false,
  });
  const [tasks, setTasks] = useState({ build: "", run: "" });
  const branch = selected || repo.localBranch || repo.defaultBranch || "";
  const matches = !!branch && repo.localBranch === branch;
  const output = useQuery(toolOutputOptions(bridge, expanded && run ? run.id : "", githubKeys));
  const action = useMutation({
    mutationFn: async (request: { action: GithubAction; task?: string; revision?: string } | { stop: string } | { edit: GithubConflictEdit; head: string }) => parseToolRun(
      "stop" in request ? await bridge.stop(request.stop) : "edit" in request
        ? await bridge.applyConflict(repo.name, branch, request.head, request.edit) : request.revision
        ? await bridge.start(repo.name, request.action, branch, request.task, request.revision)
        : await bridge.start(repo.name, request.action, branch, request.task)),
    onSuccess: result => {
      setExpanded(true);
      client.setQueryData(githubKeys.output(result.id), result);
      void client.invalidateQueries({ queryKey: githubKeys.runs });
    },
  });
  const busy = action.isPending || run?.status === "running";
  const blocked = busy || !!merge.data || merge.isFetching;
  const error = action.error ?? merge.error ?? output.error;
  return <tbody className="border-t hover:bg-muted/30">
    <tr>
      <td className="min-w-48 max-w-80 px-3 py-3">
        <div className="flex items-center gap-1.5 font-medium">
          {repo.private && <Lock className="size-3.5 shrink-0" aria-label={t($ => $.github.private)} />}
          <a className="break-all hover:underline" target="_blank" rel="noopener noreferrer" href={"https://github.com/" + repo.name}>{repo.name}</a>
          {repo.archived && <span className="text-caption text-muted-foreground">{t($ => $.github.archived)}</span>}
        </div>
        {repo.parent && <a className="flex items-center gap-1 break-all text-caption text-muted-foreground hover:underline"
          target="_blank" rel="noopener noreferrer" href={"https://github.com/" + repo.parent}><GitBranch className="size-3 shrink-0" />{repo.parent}</a>}
        <div className="mt-1 truncate text-caption text-muted-foreground" title={repo.path}>{repo.path}</div>
      </td>
      <td className="px-3 py-2">{branch && <BranchPicker repo={repo} bridge={bridge} value={branch} select={setSelected} />}</td>
      <td className="px-3 py-2">{repo.parent && <Button size="sm" variant="outline" disabled={busy || !branch || repo.archived}
        onClick={() => {
          if (window.confirm(t($ => $.github.confirm, { repo: repo.name, parent: repo.parent, branch }))) action.mutate({ action: "sync" });
        }}>{t($ => $.github.sync)}</Button>}</td>
      <td className="px-3 py-2">
        <Button size="sm" variant="outline" title={repo.path} disabled={blocked || !branch || (repo.cloned && !matches)}
          onClick={() => action.mutate({ action: repo.cloned ? "pull" : "clone" })}>
          {repo.cloned ? t($ => $.github.pull) : t($ => $.phases.clone)}
        </Button>
        {repo.cloned && <div className="mt-1 max-w-36 truncate font-mono text-caption text-muted-foreground" title={repo.localBranch ?? undefined}>
          {repo.localBranch ?? "HEAD"}
        </div>}
      </td>
      <td className="px-3 py-2">{repo.parent && <div className="flex flex-col items-start gap-1">
        <Button size="sm" variant="outline" disabled={blocked || !matches || !original} onClick={() => {
          if (original && window.confirm(t($ => $.github.confirmOriginal, {
            source: repo.parent + "@" + original, destination: repo.path + "@" + branch,
          }))) action.mutate({ action: "upstream", task: original });
        }}>{t($ => $.github.pullOriginal)}</Button>
        {original && <BranchPicker repo={repo} bridge={bridge} upstream value={original} select={setSource} />}
      </div>}</td>
      <td className="px-3 py-2">{repo.parent && repo.cloned &&
        <Button size="sm" variant={merge.data ? "default" : "outline"} disabled={busy || !matches || !merge.data}
          aria-expanded={!!merge.data && resolving} onClick={() => setResolving(!resolving)}>
          {t($ => $.github.resolve) + (merge.data ? " (" + merge.data.conflicts.length + ")" : "")}
        </Button>}</td>
      {(["build", "run"] as const).map(phase => {
        const options = repo[phase];
        const task = options.includes(tasks[phase]) ? tasks[phase] : options[0];
        const label = phase === "build" ? t($ => $.phases.build) : t($ => $.phases.run);
        return <td key={phase} className="px-3 py-2"><div className="flex flex-col items-start gap-1">
          <Button size="sm" variant="outline" disabled={blocked || !matches || !task} title={task || t($ => $.github.missing)}
            onClick={() => action.mutate({ action: phase, task })}>{label}</Button>
          {task && (options.length > 1 ?
            <Choice label={label} value={task} values={options} select={value => setTasks({ ...tasks, [phase]: value })} /> :
            <span className="max-w-36 truncate text-caption text-muted-foreground" title={task}>{task.split("/").at(-1)}</span>)}
        </div></td>;
      })}
      <td className="px-3 py-2">
        <Button size="sm" variant="outline" disabled={blocked || !matches || !repo.cloned || repo.archived}
          onClick={() => { action.reset(); setPublishing(true); }}>{t($ => $.github.publish)}</Button>
        {publishing && <PublishDialog key={branch} bridge={bridge} repo={repo} branch={branch} run={run}
          blocked={blocked || !matches || repo.archived} error={action.error?.message}
          close={() => setPublishing(false)} submit={(choice, task, revision) => {
            action.mutate({ action: choice, task, revision }, {
              onSuccess: () => { if (choice === "publish") setPublishing(false); },
            });
          }} />}
      </td>
    </tr>
    {resolving && merge.data && matches && <tr><td colSpan={9} className="px-3 pb-3">
      <ConflictPanel state={merge.data} busy={busy || merge.isFetching} refresh={() => void merge.refetch()}
        resolve={(choice, file) => action.mutate({ action: choice, task: file, revision: merge.data?.head })}>
        {!!merge.data.conflicts.length && <GithubConflictAgent key={merge.data.head} bridge={bridge} name={repo.name}
          branch={branch} state={merge.data} busy={busy || merge.isFetching} agentId={agentId} select={setAgentId}
          apply={edit => { if (merge.data) action.mutate({ edit, head: merge.data.head }); }} />}
      </ConflictPanel>
    </td></tr>}
    {(error || run || (repo.cloned && !matches)) && <tr><td colSpan={9} className="px-3 pb-2">
      {repo.cloned && !matches && <p className="text-caption text-muted-foreground">{t($ => $.github.mismatch)}</p>}
      {error && <p role="alert" className="break-all text-body text-destructive">{error.message}</p>}
      {run && <div className="flex items-center gap-2">
        <Button size="xs" variant="ghost" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <Terminal />{t($ => $.output)}<RunStatus status={run.status} />
        </Button>
        <span className="truncate font-mono text-caption">{run.label}</span>
        {run.status === "running" && <Button size="xs" variant="outline" disabled={action.isPending}
          onClick={() => action.mutate({ stop: run.id })}><Square />{t($ => $.stop)}</Button>}
      </div>}
      {expanded && output.data && <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-3 text-caption">
        {output.data.truncated && t($ => $.truncated) + "\n"}{output.data.output || t($ => $.no_output)}
      </pre>}
    </td></tr>}
  </tbody>;
});


function PublishDialog({ bridge, repo, branch, run, blocked, error, close, submit }: {
  bridge: GithubBridge; repo: GithubRepository; branch: string; run?: ToolRun;
  blocked: boolean; error?: string; close: () => void;
  submit: (action: "publish" | "include", task: string | undefined, revision: string) => void;
}) {
  const { t } = useT("tools");
  const [message, setMessage] = useState("");
  const review = useQuery({
    queryKey: ["local-github", "review", repo.name, repo.path, branch, run?.id, run?.status],
    queryFn: () => bridge.review(repo.name, branch), enabled: run?.status !== "running",
    retry: false, refetchOnWindowFocus: false, gcTime: 0,
  });
  const data = review.data;
  const busy = blocked || review.isFetching;
  const problem = review.error?.message ?? error;
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="max-h-[85%] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>{t($ => $.github.publish)}</DialogTitle>
        <DialogDescription className="break-all">
          {t($ => $.github.destination, { destination: repo.name + "@" + branch })}
        </DialogDescription>
      </DialogHeader>
      <code className="break-all text-caption text-muted-foreground">{repo.path}</code>
      {problem && <p role="alert" className="break-all text-body text-destructive">{problem}</p>}
      {data && <>
        <div>
          <h3 className="text-label font-medium">{t($ => $.github.staged)} ({data.staged.length})</h3>
          <ul className="max-h-40 overflow-auto font-mono text-caption">
            {data.staged.map(file => <li className="whitespace-pre-wrap break-all py-1" key={file}>{file}</li>)}
          </ul>
        </div>
        {!!data.unstaged.length && <div>
          <h3 className="text-label font-medium">{t($ => $.github.unstaged)} ({data.unstaged.length})</h3>
          <ul className="max-h-48 overflow-auto">
            {data.unstaged.map(file => <li key={file} className="flex items-center gap-2 border-b py-1">
              <code className="flex-1 whitespace-pre-wrap break-all text-caption">{file}</code>
              <Button size="xs" variant="outline" disabled={busy}
                onClick={() => submit("include", file, data.revision)}>{t($ => $.github.stage)}</Button>
            </li>)}
          </ul>
        </div>}
        {!!data.staged.length && <Textarea value={message} onChange={event => setMessage(event.target.value)}
          aria-label={t($ => $.github.message)} placeholder={t($ => $.github.message)} />}
      </>}
      <div className="flex items-center justify-between gap-2">
        <Button variant="outline" size="sm" disabled={busy} onClick={() => void review.refetch()}>
          <RefreshCw className={review.isFetching ? "animate-spin" : ""} />{t($ => $.refresh)}
        </Button>
        {data && <Button size="sm" disabled={busy || review.isError || (data.staged.length ? !message.trim() : data.revision.startsWith(":"))}
          onClick={() => submit("publish", data.staged.length ? message.trim() : undefined, data.revision)}>
          {data.staged.length ? t($ => $.github.publish) : t($ => $.github.push)}
        </Button>}
      </div>
    </DialogContent>
  </Dialog>;
}

function ConflictPanel({ state, busy, refresh, resolve, children }: {
  children: React.ReactNode;
  state: GithubMerge; busy: boolean; refresh: () => void; resolve: (choice: GithubAction, file?: string) => void;
}) {
  const { t } = useT("tools");
  return <section aria-label={t($ => $.github.resolve)} className="space-y-2 rounded-lg border bg-background p-3">
    <div className="flex items-center gap-3">
      <p className="flex-1 text-body text-muted-foreground">{t($ => $.github.instructions)}</p>
      <Button size="sm" variant="outline" disabled={busy} onClick={refresh}><RefreshCw />{t($ => $.refresh)}</Button>
    </div>
    {children}
    {state.conflicts.map(file => <div key={file.path} className="flex flex-wrap items-center gap-2 border-t pt-2">
      <code className="flex-1 whitespace-pre-wrap break-all text-caption">{file.path}</code>
      {(["ours", "theirs"] as const).map(choice => {
        const keep = choice === "ours" ? file.local : file.original;
        const side = choice === "ours" ? t($ => $.github.ours) : t($ => $.github.theirs);
        const label = keep ? side : t($ => $.github.remove, { side });
        return <Button key={choice} size="sm" variant="outline" disabled={busy} onClick={() => {
          if (window.confirm(t($ => $.github.replace, { file: file.path, choice: label }))) resolve(choice, file.path);
        }}>{label}</Button>;
      })}
      <Button size="sm" variant="outline" disabled={busy} onClick={() => resolve("stage", file.path)}>
        {t($ => $.github.stage)}
      </Button>
    </div>)}
    <details>
      <summary className="cursor-pointer text-caption text-muted-foreground">{t($ => $.github.staged)} ({state.staged.length})</summary>
      <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all text-caption">{state.staged.join("\n")}</pre>
    </details>
    <div className="flex items-center justify-end gap-2">
      <Button size="sm" variant="outline" disabled={busy} onClick={() => {
        if (window.confirm(t($ => $.github.confirmAbort))) resolve("abort");
      }}>{t($ => $.github.abort)}</Button>
      <Button size="sm" disabled={busy || !!state.conflicts.length} onClick={() => {
        if (window.confirm(t($ => $.github.confirmFinish))) resolve("finish");
      }}>{t($ => $.github.finish)}</Button>
    </div>
  </section>;
}
