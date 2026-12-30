"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { JENKINS_AGENTS } from "@multica/core/constants/jenkins";
import {
  parseToolRun, serverKeys, toolsCatalogOptions, toolsRunsOptions, toolOutputOptions,
  type LocalToolsBridge, type ServerLink, type ToolRun,
} from "@multica/core/tools";
import { Button } from "@multica/ui/components/ui/button";
import {
  Activity, ArrowUpRight, Bell, BookOpen, Cloud, FileText, HardDrive, KeyRound,
  Laptop, Loader2, Monitor, Newspaper, Plug, RefreshCw, Server, Square, Wrench,
} from "@multica/ui/icons";
import { useT } from "../i18n";
import { PAGE_GUTTER, PageHeader } from "../layout/page-header";
import { RunStatus } from "./tools-page";

type LoadLinks = () => Promise<ServerLink[]>;

interface ServerLinksProps {
  loadLinks?: LoadLinks;
  openZotero?: () => Promise<void>;
  openMiniflux?: () => Promise<void>;
}

export function ServersPage({ bridge, loadLinks, openZotero, openMiniflux }: ServerLinksProps & { bridge?: LocalToolsBridge }) {
  const { t } = useT("tools");
  return <>
    <PageHeader><h1 className="text-label font-medium">{t($ => $.servers.title)}</h1></PageHeader>
    <div className={`flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto py-4 ${PAGE_GUTTER}`}>
      {loadLinks && <ServiceLinks loadLinks={loadLinks} openZotero={openZotero} openMiniflux={openMiniflux} />}
      {bridge ? <JenkinsAgents bridge={bridge} /> :
        <p className="text-body text-muted-foreground">{t($ => $.servers.desktop)}</p>}
    </div>
  </>;
}

const serviceIcons = new Map([
  ["Zotero WebDAV", BookOpen], ["Multica", Cloud], ["Miniflux", Newspaper],
  ["Syncthing", HardDrive], ["Vaultwarden", KeyRound], ["Memos", FileText],
  ["Jenkins", Wrench], ["Uptime Kuma", Activity], ["ntfy", Bell],
]);

function ServiceLinks({ loadLinks, openZotero, openMiniflux }: ServerLinksProps & { loadLinks: LoadLinks }) {
  const launch = useMutation({ mutationFn: (open: () => Promise<void>) => open(), retry: false });
  const { t } = useT("tools");
  const links = useQuery({ queryKey: ["local-servers", "links"], queryFn: () => loadLinks(), retry: false });
  if (links.isPending) return <p role="status">{t($ => $.servers.loading)}</p>;
  if (links.isError) return <p role="alert" className="text-body text-destructive">{links.error.message}</p>;
  if (!links.data.length) return null;
  return <section aria-label={t($ => $.servers.services)} className="flex flex-col gap-3">
    <h2 className="text-title-sm font-medium">{t($ => $.servers.services)}</h2>
    {launch.error && <p role="alert" className="text-body text-destructive">{launch.error.message}</p>}
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {links.data.map(({ name, description, url }) => {
        const Icon = serviceIcons.get(name) ?? Server;
        const direct = name === "Miniflux" ? openMiniflux : name === "Zotero WebDAV" ? openZotero : undefined;
        const className = "group flex min-w-0 gap-3 rounded-lg border p-3 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring";
        const content = <>
          <Icon className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-label font-medium">{name}</span>
            <span className="text-body text-muted-foreground">{description}</span>
            <span className="break-all font-mono text-caption text-muted-foreground">{url}</span>
          </span>
          {direct && launch.isPending && launch.variables === direct ? <Loader2 className="size-4 animate-spin" /> :
            <ArrowUpRight className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground" />}
        </>;
        if (direct) return <button key={url} type="button" aria-label={name} className={className}
          disabled={launch.isPending} onClick={() => launch.mutate(direct)}>{content}</button>;
        return <a key={url} href={url} target="_blank" rel="noopener noreferrer" aria-label={name}
          className={className}>{content}</a>;
      })}
    </div>
  </section>;
}

function JenkinsAgents({ bridge }: { bridge: LocalToolsBridge }) {
  const { t } = useT("tools");
  const catalog = useQuery(toolsCatalogOptions(bridge, serverKeys));
  const runs = useQuery(toolsRunsOptions(bridge, serverKeys));
  const error = catalog.error ?? runs.error;
  return <>
    <div className="flex items-center justify-between gap-2">
      <h2 className="text-title-sm font-medium">{t($ => $.servers.jenkins)}</h2>
      <Button size="sm" variant="outline" disabled={catalog.isFetching}
        onClick={() => { void catalog.refetch(); void runs.refetch(); }}>
        <RefreshCw className="size-4" />{t($ => $.refresh)}
      </Button>
    </div>
    <p className="text-body text-muted-foreground">{t($ => $.servers.hint)}</p>
    {catalog.data && <code className="break-all text-caption text-muted-foreground">{catalog.data.root}</code>}
    {error && <p role="alert" className="break-all text-body text-destructive">{error.message}</p>}
    {catalog.isPending || runs.isPending ? <p role="status">{t($ => $.loading)}</p> :
      <div className="grid items-start gap-4 lg:grid-cols-2">
        {JENKINS_AGENTS.map(agent => <AgentCard key={agent.script} bridge={bridge} agent={agent}
          available={!error && !!catalog.data?.scripts.some(script => script.path === agent.script)}
          run={runs.data?.find(item => item.path === agent.script)} />)}
      </div>}
  </>;
}

function AgentCard({ agent, bridge, available, run }: {
  agent: (typeof JENKINS_AGENTS)[number]; bridge: LocalToolsBridge; available: boolean; run?: ToolRun;
}) {
  const { t } = useT("tools");
  const client = useQueryClient();
  const output = useQuery(toolOutputOptions(bridge, run?.id ?? "", serverKeys));
  const action = useMutation({
    mutationFn: async (stopId?: string) =>
      parseToolRun(await (stopId ? bridge.stop(stopId) : bridge.run(agent.script))),
    onSuccess: result => {
      client.setQueryData(serverKeys.output(result.id), result);
      void client.invalidateQueries({ queryKey: serverKeys.runs });
    },
  });
  const Icon = agent.name === "MacBook" ? Laptop : Monitor;
  const running = run?.status === "running";
  const error = action.error ?? output.error;
  return <section aria-label={agent.name} className="flex min-w-0 flex-col gap-3 rounded-lg border p-4">
    <div className="flex flex-wrap items-center gap-3">
      <Icon className="size-5 text-muted-foreground" />
      <h3 className="flex-1 text-label font-medium">{agent.name}</h3>
      <Button size="sm" variant={running ? "outline" : "default"} disabled={action.isPending || (!available && !running)}
        onClick={() => action.mutate(running ? run.id : undefined)}>
        {action.isPending ? <Loader2 className="size-4 animate-spin" /> :
          running ? <Square className="size-4" /> : <Plug className="size-4" />}
        {running ? t($ => $.stop) : t($ => $.servers.connect)}
      </Button>
    </div>
    <code className="text-caption text-muted-foreground">{agent.script}</code>
    <div className="flex flex-wrap items-center gap-3 text-caption text-muted-foreground">
      <RunStatus status={run?.status} />
      {run?.pid != null && running && <span>{t($ => $.pid, { pid: run.pid })}</span>}
      {run?.exitCode != null && <span>{t($ => $.exit_code, { code: run.exitCode })}</span>}
    </div>
    {!available && !running && <p className="text-body text-muted-foreground">{t($ => $.servers.missing)}</p>}
    {error && <p role="alert" className="break-all text-body text-destructive">{error.message}</p>}
    {output.data?.truncated && <p className="text-caption text-muted-foreground">{t($ => $.truncated)}</p>}
    {run && <pre aria-label={t($ => $.output)} className="max-h-96 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-3 font-mono text-caption">{output.data?.output || t($ => $.no_output)}</pre>}
  </section>;
}
