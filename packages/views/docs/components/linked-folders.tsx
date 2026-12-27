"use client";

import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { getCurrentWsId } from "@multica/core/platform";
import { browserDocFolders, useDocSidebarStore } from "@multica/core/docs";
import { docFile, docSegment, gitFolder, type DocFolderBridge, type LinkedDocFolder } from "@multica/core/docs/linked-folders";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { ChevronRight, FileText, Folder, Plus, RefreshCw } from "@multica/ui/icons";
import { useT } from "../../i18n";
import { openExternal } from "../../platform/open-external";
import { rendersAsPlainText } from "../../rich-content/markdown-limit";
import "../../editor/styles/index.css";

type Props = {
  workspace: string;
  bridge?: DocFolderBridge;
  view: string;
  initialFile?: string | null;
  organizer?: (folder: LinkedDocFolder, current?: { path: string; text: string }) => ReactNode;
  navigate: (view: string) => void;
};

// Resolve document links against the current folder without leaving the linked tree.
function relativeDocument(parts: string[], href: string) {
  if (!href || href.startsWith("/") || href.startsWith("#")) return null;
  const target = parts.slice(0, -1);
  for (const segment of href.split(/[?#]/, 1)[0]!.split("/")) {
    let name: string;
    try { name = decodeURIComponent(segment); } catch { return null; }
    if (name === ".") continue;
    if (name === "..") {
      if (!target.pop()) return null;
    } else if (docSegment(name)) target.push(name);
    else return null;
  }
  return docFile(target.at(-1) ?? "") ? target : null;
}

export function LinkedFolders({ workspace, bridge, view, navigate, organizer, initialFile }: Props) {
  const { t } = useT("docs");
  const client = useQueryClient();
  const store = bridge ?? browserDocFolders;
  const key = ["linked-folders", workspace] as const;
  const folders = useQuery({ queryKey: key, queryFn: () => store.list(workspace), retry: false });
  const open = (folder: LinkedDocFolder) => {
    if (getCurrentWsId() === workspace) useDocSidebarStore.getState().setDocsSource(folder);
    navigate(folder.id);
  };
  const selected = folders.data?.find(folder => folder.id === view);
  const [local, setLocal] = useState("");
  const [git, setGit] = useState("");
  const [needsRemote, setNeedsRemote] = useState(false);
  const add = useMutation({
    mutationFn: ({ path, url }: { path: string; url: string }) => {
      if (url) {
        try { gitFolder(url); }
        catch { throw new Error(t($ => $.linked.invalid)); }
      }
      return store.add(workspace, path, url);
    },
    onSuccess: (folder, request) => {
      if (!folder) {
        if (!request.url) setNeedsRemote(true);
        return;
      }
      client.setQueryData<LinkedDocFolder[]>(key, saved => [
        ...(saved ?? []).filter(item => item.id !== folder.id), folder,
      ]);
      setNeedsRemote(false);
      setLocal("");
      setGit("");
      open(folder);
      void client.invalidateQueries({ queryKey: key });
    },
  });
  const pick = useMutation({ mutationFn: () => store.pick() });
  const browse = () => pick.mutate(undefined, {
    onSuccess: path => {
      if (!path) return;
      setLocal(path);
      setNeedsRemote(false);
      add.reset();
      if (!git.trim()) add.mutate({ path, url: "" });
    },
  });
  const busy = add.isPending || pick.isPending;
  const canLink = !busy && (!!git.trim() || (!!bridge && !!local.trim() && !needsRemote));
  const remove = useMutation({
    mutationFn: (id: string) => store.remove(workspace, id),
    onSuccess: (_, id) => {
      const prefs = useDocSidebarStore.getState();
      if (workspace === getCurrentWsId() && prefs.docsSource?.id === id) prefs.setDocsSource(null);
      return client.invalidateQueries({ queryKey: key });
    },
  });
  const error = folders.error ?? remove.error ?? pick.error ?? add.error;

  if (selected) return <FolderReader key={selected.id + ":" + (initialFile ?? "")} initialFile={initialFile} workspace={workspace} store={store} folder={selected} organizer={organizer} back={() => navigate("list")} />;
  const showForm = view === "add" || folders.data?.length === 0;
  return <div className="min-h-0 flex-1 overflow-auto p-4">
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 basis-64 text-body text-muted-foreground">
          {bridge ? t($ => $.linked.hint) : t($ => $.linked.browser)}
        </p>
        {!showForm && <Button size="sm" onClick={() => navigate("add")}><Plus />{t($ => $.linked.add)}</Button>}
      </div>
      {showForm && <form className="space-y-3 rounded-lg border p-4" onSubmit={e => {
        e.preventDefault();
        if (canLink) add.mutate({ path: local.trim(), url: git.trim() });
      }}>
        {bridge && <div className="flex items-end gap-2">
          <label className="min-w-0 flex-1 space-y-1 text-label">{t($ => $.linked.local)}
            <Input placeholder={t($ => $.linked.path_example)} value={local} disabled={busy}
              onChange={e => { setLocal(e.target.value); setNeedsRemote(false); }} />
          </label>
          <Button type="button" variant="outline" disabled={busy} onClick={browse}>
            <Folder />{t($ => $.linked.browse)}
          </Button>
        </div>}
        <label className="block space-y-1 text-label">{t($ => $.linked.remote)}
          <Input type="url" required={!bridge || !local.trim() || needsRemote} disabled={busy} placeholder="https://github.com/owner/repo/tree/main/docs"
            value={git} onChange={e => setGit(e.target.value)} />
        </label>
        {needsRemote && !git.trim() && <p role="status" className="text-body text-muted-foreground">{t($ => $.linked.manual)}</p>}
        <div className="flex gap-2">
          <Button type="submit" size="sm" disabled={!canLink}>{t($ => $.linked.add)}</Button>
          {!!folders.data?.length && <Button type="button" size="sm" variant="ghost" disabled={busy}
            onClick={() => { navigate("list"); add.reset(); pick.reset(); }}>{t($ => $.actions.cancel)}</Button>}
        </div>
      </form>}
      {error && <p role="alert" className="text-body wrap-anywhere text-destructive">{error.message}</p>}
      <ul className="divide-y">
        {folders.data?.map(folder => <li key={folder.id} className="flex items-center gap-2 py-2">
          <button className="flex min-w-0 flex-1 items-center gap-2 rounded-md p-2 text-left hover:bg-surface-hover"
            onClick={() => open(folder)}>
            <Folder className="size-4 shrink-0" />
            <span className="min-w-0 text-body wrap-anywhere">
              {folder.local && <span className="block font-medium">{folder.local}</span>}
              <span className="text-muted-foreground">{folder.git}</span>
            </span>
          </button>
          <Button size="sm" variant="ghost" disabled={remove.isPending} onClick={() => remove.mutate(folder.id)}>
            {t($ => $.linked.unlink)}
          </Button>
        </li>)}
      </ul>
    </div>
  </div>;
}

function FolderReader({ workspace, folder, store, back, organizer, initialFile }: {
  initialFile?: string | null;
  organizer?: Props["organizer"];
  workspace: string; folder: LinkedDocFolder; store: DocFolderBridge; back: () => void;
}) {
  const { t } = useT("docs");
  const [parts, setParts] = useState<string[]>(() => {
    const path = initialFile?.split("/") ?? [];
    return path.every(docSegment) && docFile(path.at(-1) ?? "") ? path : [];
  });
  const page = useQuery({
    queryKey: ["linked-folder-page", workspace, folder.id, parts],
    queryFn: () => store.read(workspace, folder.id, parts),
    gcTime: 0, retry: false, refetchOnWindowFocus: false,
  });
  const data = page.data;
  const root = data?.source === "local" ? folder.local : folder.git;
  return <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="outline" onClick={back}>{t($ => $.linked.title)}</Button>
      <span className="min-w-0 flex-1 truncate text-body text-muted-foreground" title={root}>
        {data?.source === "local" && t($ => $.linked.active)} {root}
        {data?.source === "local" && <span className="block truncate text-caption" title={folder.git}>{folder.git}</span>}
      </span>
      <Button variant="outline" size="sm" disabled={page.isFetching} onClick={() => void page.refetch()}>
        <RefreshCw />{t($ => $.linked.refresh)}
      </Button>
    </div>
    {organizer?.(folder, data && "text" in data && !page.error ? { path: parts.join("/"), text: data.text } : undefined)}
    <nav className="flex flex-wrap items-center gap-1 text-body" aria-label={t($ => $.linked.title)}>
      <Button size="sm" variant="ghost" onClick={() => setParts([])}><Folder />{t($ => $.linked.root)}</Button>
      {parts.map((name, i) => <span className="flex min-w-0 items-center gap-1" key={i}>
        <ChevronRight className="size-3 shrink-0" />
        {i === parts.length - 1 ? <span className="font-medium wrap-anywhere">{name}</span> :
          <button className="text-brand wrap-anywhere hover:underline" onClick={() => setParts(parts.slice(0, i + 1))}>{name}</button>}
      </span>)}
    </nav>
    <div key={JSON.stringify(parts)} className="min-h-0 flex-1 overflow-auto">
      {page.isPending && <p role="status" className="text-body">{t($ => $.history.loading)}</p>}
      {page.error && <p role="alert" className="text-body wrap-anywhere text-destructive">{page.error.message}</p>}
      {data && !page.error && ("entries" in data
        ? data.entries.length ? <ul>
          {[...data.entries].sort((a,b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name))
            .map(entry => <li key={entry.name}>
              <button className="flex w-full items-center gap-2 rounded-md p-2 text-left text-body wrap-anywhere hover:bg-surface-hover"
                onClick={() => setParts([...parts, entry.name])}>
                {entry.directory ? <Folder className="size-4 shrink-0" /> : <FileText className="size-4 shrink-0" />}
                {entry.name}
              </button>
            </li>)}
        </ul> : <p className="text-body text-muted-foreground">{t($ => $.linked.empty)}</p>
        : /\.(md|markdown|mdx)$/i.test(parts.at(-1) ?? "") && !rendersAsPlainText(data.text)
          ? <article className="rich-text-editor readonly mx-auto max-w-3xl text-body wrap-anywhere" data-rich-content="" data-density="document">
            <Markdown skipHtml remarkPlugins={[remarkGfm]} components={{
              img: ({ alt }) => <span>{alt}</span>,
              a: ({ href = "", children }) => {
                const external = /^https?:\/\//i.test(href);
                const target = external ? null : relativeDocument(parts, href);
                if (!external && !target) return <span>{children}</span>;
                return <button type="button" className="text-brand hover:underline"
                  onClick={() => target ? setParts(target) : openExternal(href)}>{children}</button>;
              },
            }}>{data.text}</Markdown>
          </article>
          : <pre className="text-body whitespace-pre-wrap wrap-anywhere">{data.text}</pre>)}
    </div>
  </div>;
}
