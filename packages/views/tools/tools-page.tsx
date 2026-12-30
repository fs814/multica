"use client";

import { memo, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AppWindow, FileCode, Folder, Loader2, Play, RefreshCw, Square, Terminal } from "@multica/ui/icons";
import {
  buildToolApps, buildToolTree, toolAppPath, parseToolRun, toolsCatalogOptions, toolsRunsOptions, toolOutputOptions, toolsKeys,
  type LocalToolsBridge, type ToolApp, type ToolFolder, type ToolRun,
} from "@multica/core/tools";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { SegmentedToggle } from "../common/segmented-toggle";
import { useT } from "../i18n";
import { PAGE_GUTTER, PageHeader } from "../layout/page-header";

export function ToolsPage({ bridge }: { bridge?: LocalToolsBridge }) {
  const { t } = useT("tools");
  return <>
    <PageHeader><h1 className="text-label font-medium">{t(($) => $.title)}</h1></PageHeader>
    {bridge ? <LocalTools bridge={bridge} /> : <p className={`${PAGE_GUTTER} py-6 text-body text-muted-foreground`}>{t(($) => $.desktop_required)}</p>}
  </>;
}

function LocalTools({ bridge }: { bridge: LocalToolsBridge }) {
  const { t } = useT("tools");
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [mode, setMode] = useState<"scripts" | "apps">("scripts");
  const [appPath, setAppPath] = useState<string | null>(null);
  const [scriptPath, setScriptPath] = useState<string | null>(null);
  const catalog = useQuery(toolsCatalogOptions(bridge));
  const runs = useQuery(toolsRunsOptions(bridge));
  const tree = useMemo(() => mode === "scripts" ? buildToolTree(catalog.data?.scripts ?? [], search) : null,
    [mode, catalog.data, search]);
  const apps = useMemo(() => mode === "apps" ? buildToolApps(catalog.data?.scripts ?? []) : [], [mode, catalog.data]);
  const matches = useMemo(() => {
    const query = search.trim().toLowerCase();
    return query ? apps.filter(app => app.phases.some(group =>
      group.scripts.some(script => script.path.toLowerCase().includes(query)))) : apps;
  }, [apps, search]);
  const app = matches.find(item => item.path === appPath) ?? matches[0];
  const selected = mode === "scripts" || (scriptPath && toolAppPath(scriptPath) === app?.path) ? scriptPath : null;
  const searchLabel = mode === "scripts" ? t(($) => $.search) : t(($) => $.search_apps);
  const latest = useMemo(() => {
    const result = new Map<string, ToolRun>();
    for (const run of runs.data ?? []) if (!result.has(run.path)) result.set(run.path, run);
    return result;
  }, [runs.data]);
  const selectedRun = selected ? latest.get(selected) : undefined;
  const output = useQuery(toolOutputOptions(bridge, selectedRun?.id ?? ""));
  const run = useMutation({
    mutationFn: async (path: string) => parseToolRun(await bridge.run(path)),
    onSuccess: (result) => {
      client.setQueryData(toolsKeys.output(result.id), result);
      client.setQueryData<ToolRun[]>(toolsKeys.runs, (prev = []) => [result, ...prev.filter(r => r.id !== result.id)]);
      void client.invalidateQueries({ queryKey: toolsKeys.runs });
    },
  });
  const stop = useMutation({
    mutationFn: async (id: string) => parseToolRun(await bridge.stop(id)),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: toolsKeys.runs });
      if (selectedRun) void client.invalidateQueries({ queryKey: toolsKeys.output(selectedRun.id) });
    },
  });
  const error = catalog.error ?? runs.error ?? run.error ?? stop.error ?? output.error;
  const running = selectedRun?.status === "running";
  const exists = catalog.data?.scripts.some((script) => script.path === selected);
  const select = (path: string) => {
    setScriptPath(path);
    setAppPath(toolAppPath(path));
    if (!run.isPending) run.reset();
    if (!stop.isPending) stop.reset();
  };
  const blocked = run.isPending || runs.isError || runs.isLoading;

  return <div className={`flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto py-4 ${PAGE_GUTTER}`}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0">
        <p className="text-label font-medium">{t(($) => $.this_computer)}</p>
        {catalog.data && <code className="break-all text-caption text-muted-foreground">{catalog.data.root}</code>}
      </div>
      <div className="flex items-center gap-3">
        <SegmentedToggle value={mode} onChange={setMode}
          options={[["scripts", t(($) => $.scripts)], ["apps", t(($) => $.apps)]]} />
        <Button size="sm" variant="outline" disabled={catalog.isFetching} onClick={() => { void catalog.refetch(); void runs.refetch(); }}>
          <RefreshCw className="size-4" />{t(($) => $.refresh)}
        </Button>
      </div>
    </div>
    {error && <p role="alert" className="break-all text-body text-destructive">{error.message}</p>}
    {catalog.isLoading ? <p role="status" className="text-body">{t(($) => $.loading)}</p> :
      <div className={`grid min-h-0 flex-1 gap-4 ${tree
        ? "lg:grid-cols-[minmax(16rem,2fr)_minmax(0,3fr)]"
        : "grid-rows-[minmax(9rem,30%)_minmax(0,1fr)] md:grid-cols-[minmax(14rem,1fr)_minmax(0,2fr)] md:grid-rows-1"}`}>
        <section className="flex min-h-0 min-w-0 flex-col gap-3 rounded-lg border p-3" aria-label={tree ? t(($) => $.scripts) : t(($) => $.apps)}>
          <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={searchLabel} aria-label={searchLabel} />
          <div key={mode} className="min-h-0 max-h-[60vh] overflow-auto md:max-h-none">
            {tree && (tree.folders.length || tree.scripts.length) ? <ScriptTree key={search ? "search" : "browse"} folder={tree} selected={selected} select={select} runs={latest} expand={!!search} /> :
              app ? <AppList apps={matches} active={app.path} choose={setAppPath} runs={latest} /> :
              <p className="text-body text-muted-foreground">{t(($) => $.empty)}</p>}
          </div>
        </section>
        <section key={app?.path} className="flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto rounded-lg border p-4" aria-label={t(($) => $.details)}>
          {app && <AppPhases app={app} runs={latest} selected={selected} select={select}
            blocked={blocked} start={(path) => { select(path); run.mutate(path); }} />}
          {app && !selected && <p className="text-caption text-muted-foreground">{t(($) => $.execution_hint)}</p>}
          {selected ? <>
            <h2 className="break-all font-mono text-label font-medium">{selected}</h2>
            <div className="flex flex-wrap items-center gap-3">
              <RunStatus status={selectedRun?.status} />
              {selectedRun?.pid != null && <span className="text-caption text-muted-foreground">{t(($) => $.pid, { pid: selectedRun.pid })}</span>}
              {selectedRun?.exitCode != null && <span className="text-caption text-muted-foreground">{t(($) => $.exit_code, { code: selectedRun.exitCode })}</span>}
              {tree && <Button size="sm" disabled={!exists || running || blocked} aria-busy={run.isPending} onClick={() => run.mutate(selected)}>
                {running || run.isPending ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}
                {running ? t(($) => $.running) : t(($) => $.run)}
              </Button>}
              {running && <Button size="sm" variant="outline" disabled={stop.isPending} onClick={() => selectedRun && stop.mutate(selectedRun.id)}>
                <Square className="size-4" />{t(($) => $.stop)}
              </Button>}
            </div>
            {tree && <p className="text-caption text-muted-foreground">{t(($) => $.execution_hint)}</p>}
            {output.data?.truncated && <p className="text-caption text-muted-foreground">{t(($) => $.truncated)}</p>}
            <pre aria-label={t(($) => $.output)} className="min-h-48 flex-1 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-3 font-mono text-caption">{output.data?.output || t(($) => $.no_output)}</pre>
          </> : tree && <p className="text-body text-muted-foreground">{t(($) => $.select_script)}</p>}
        </section>
      </div>}
  </div>;
}

const AppList = memo(function AppList({ apps, active, choose, runs }: {
  apps: ToolApp[]; active: string; choose: (path: string) => void; runs: Map<string, ToolRun>;
}) {
  const { t } = useT("tools");
  const counts = new Map<string, number>();
  for (const run of runs.values()) {
    if (run.status !== "running") continue;
    const path = toolAppPath(run.path);
    counts.set(path, (counts.get(path) ?? 0) + 1);
  }
  return <ul className="space-y-1">
    {apps.map(app => <li key={app.path}>
      <button type="button" aria-pressed={active === app.path} title={app.path} onClick={() => choose(app.path)}
        className={`flex w-full items-center gap-2 rounded-md px-2 py-2 text-left focus-visible:outline-2 focus-visible:outline-ring ${active === app.path ? "bg-accent text-accent-foreground" : "hover:bg-muted"}`}>
        <AppWindow className="size-4 shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-label font-medium">{app.name || t(($) => $.root_scripts)}</span>{" "}
          {app.path.includes("/") && <span className="block truncate text-caption text-muted-foreground">{app.path}</span>}
        </span>
        {counts.has(app.path) && <span className="text-caption text-brand">{t(($) => $.running_count, { count: counts.get(app.path)! })}</span>}
      </button>
    </li>)}
  </ul>;
});

function AppPhases({ app, runs, selected, blocked, start, select }: {
  app: ToolApp; runs: Map<string, ToolRun>; selected: string | null; blocked: boolean;
  start: (path: string) => void; select: (path: string) => void;
}) {
  const { t } = useT("tools");
  return <div className="shrink-0">
    <h2 className="break-all text-label font-medium">{app.name || t(($) => $.root_scripts)}</h2>
    {app.path && <code className="break-all text-caption text-muted-foreground">{app.path}</code>}
    <div className="mt-2 divide-y border-y">
      {app.phases.map(({ phase, scripts }) => <div key={phase} role="group" aria-label={t(($) => $.phases[phase])}
        className="flex flex-wrap items-center gap-2 py-2.5">
        <h3 className="w-20 shrink-0 text-label font-medium">{t(($) => $.phases[phase])}</h3>
        <div className="flex min-w-0 flex-1 basis-48 flex-wrap gap-2">
          {scripts.map(({ path, name }) => {
            const status = runs.get(path)?.status;
            const running = status === "running";
            const label = app.path ? path.slice(app.path.length + 1) : name;
            return <div className="flex max-w-full flex-wrap items-center gap-1" key={path}>
              <Button size="sm" variant="outline" aria-current={selected === path ? "true" : undefined}
                className="h-auto max-w-full py-1.5 aria-current:border-brand aria-current:bg-accent disabled:opacity-100"
                title={path} disabled={blocked || running}
                aria-label={`${t(($) => $.run)} ${label}`} onClick={() => start(path)}>
                {running ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}
                <span className="whitespace-normal break-all font-mono text-caption">{label}</span>
              </Button>
              {status && <Button variant="ghost" size="xs" aria-label={`${t(($) => $.output)} ${label}`} title={t(($) => $.output)}
                onClick={() => select(path)}><Terminal /><RunStatus status={status} /></Button>}
            </div>;
          })}
        </div>
      </div>)}
    </div>
  </div>;
}

export function RunStatus({ status }: { status?: ToolRun["status"] }) {
  const { t } = useT("tools");
  const label = status === "running" ? t(($) => $.running) : status === "succeeded" ? t(($) => $.succeeded) : status === "failed" ? t(($) => $.failed) : status === "stopped" ? t(($) => $.stopped) : t(($) => $.idle);
  return <span className={`shrink-0 text-caption ${status === "failed" ? "text-destructive" : status === "running" ? "text-brand" : "text-muted-foreground"}`}>{label}</span>;
}

function ScriptTree({ folder, selected, select, runs, expand }: {
  folder: ToolFolder; selected: string | null; select: (path: string) => void;
  runs: Map<string, ToolRun>; expand: boolean;
}) {
  const { t } = useT("tools");
  return <ul className="space-y-1">
    {folder.folders.map((child) => {
      const running = [...runs.values()].filter((run) => run.status === "running" && run.path.startsWith(`${child.path}/`)).length;
      return <li key={child.path}><details open={expand || undefined}>
        <summary className="cursor-pointer rounded-md px-2 py-1 text-label hover:bg-accent">
          <Folder className="mr-2 inline size-4" /><span>{child.name}</span>
          {running > 0 && <span className="ml-2 text-caption text-brand">{t(($) => $.running_count, { count: running })}</span>}
        </summary>
        <div className="ml-3 border-l pl-2"><ScriptTree folder={child} selected={selected} select={select} runs={runs} expand={expand} /></div>
      </details></li>;
    })}
    {folder.scripts.map((script) => <li key={script.path}>
      <button type="button" aria-pressed={selected === script.path} title={script.path} onClick={() => select(script.path)}
        className={`flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-label focus-visible:outline-2 focus-visible:outline-ring ${selected === script.path ? "bg-accent text-accent-foreground hover:bg-accent" : "hover:bg-muted"}`}>
        <FileCode className="size-4 shrink-0" /><span className="min-w-0 flex-1 break-all">{script.name}</span>{" "}
        {runs.has(script.path) && <RunStatus status={runs.get(script.path)?.status} />}
      </button>
    </li>)}
  </ul>;
}
