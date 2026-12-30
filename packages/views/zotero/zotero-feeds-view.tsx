"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { feedText, zoteroArticleOptions, zoteroFeedsOptions, type LocalZoteroBridge } from "@multica/core/zotero";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Input } from "@multica/ui/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@multica/ui/components/ui/select";
import { ExternalLink, Loader2, RefreshCw } from "@multica/ui/icons";
import { useT } from "../i18n";
import { PAGE_GUTTER } from "../layout/page-header";

const PAGE_SIZE = 80;

export function ZoteroFeedsView({ bridge }: { bridge: LocalZoteroBridge }) {
  const { t } = useT("zotero");
  const catalog = useQuery(zoteroFeedsOptions(bridge));
  const [feed, setFeed] = useState("all");
  const [query, setQuery] = useState("");
  const [unread, setUnread] = useState(false);
  const [selected, setSelected] = useState("");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const feeds = catalog.data?.feeds ?? [];
  const options = [{ value: "all", label: t($ => $.all_feeds) },
    ...feeds.map(f => ({ value: String(f.id), label: f.name }))];
  const index = useMemo(() => {
    const names = new Map(catalog.data?.feeds.map(f => [f.id, f.name]));
    return (catalog.data?.articles ?? []).map(item => {
      const source = names.get(item.feedId) ?? "";
      const title = feedText(item.title) || item.url || source;
      return { ...item, title, source, search: [source, title, item.authors].join(" ").toLowerCase() };
    });
  }, [catalog.data]);
  const matches = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/);
    return index.filter(a => (feed === "all" || String(a.feedId) === feed) &&
      (!unread || a.unread) && words.every(word => a.search.includes(word)));
  }, [index, feed, unread, query]);
  const active = matches.find(a => a.id === selected) ?? matches[0];
  const article = useQuery(zoteroArticleOptions(bridge, active?.id ?? ""));
  const reset = () => { setSelected(""); setLimit(PAGE_SIZE); };

  return <div className={`flex min-h-0 flex-1 flex-col gap-3 py-4 ${PAGE_GUTTER}`}>
    <div className="flex flex-wrap items-center gap-3">
      <Select items={options} value={feed} onValueChange={value => { setFeed(value ?? "all"); reset(); }}>
        <SelectTrigger aria-label={t($ => $.feeds_mode)} className="max-w-full sm:w-56"><SelectValue /></SelectTrigger>
        <SelectContent>{options.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
      </Select>
      <Input type="search" className="min-w-0 flex-1 basis-52" value={query}
        placeholder={t($ => $.feed_search)} aria-label={t($ => $.feed_search)}
        onChange={event => { setQuery(event.target.value); reset(); }} />
      <label className="flex items-center gap-2 text-body">
        <Checkbox checked={unread} onCheckedChange={v => { setUnread(v === true); reset(); }} />
        {t($ => $.feed_unread)}
      </label>
      <Button size="sm" variant="outline" disabled={catalog.isFetching} onClick={async () => {
        const refreshed = await catalog.refetch();
        if (refreshed.data && !refreshed.data.feeds.some(f => String(f.id) === feed)) setFeed("all");
        if (active && refreshed.data?.articles.some(a => a.id === active.id)) void article.refetch();
      }}>
        {catalog.isFetching ? <Loader2 className="animate-spin" /> : <RefreshCw />}{t($ => $.refresh)}
      </Button>
    </div>
    {catalog.error && <p role="alert" className="text-body text-destructive">{catalog.error.message}</p>}
    {catalog.isLoading && <p role="status" className="text-body">{t($ => $.feed_loading)}</p>}
    {catalog.data && <p role="status" className="text-caption text-muted-foreground tabular-nums">
      {!feeds.length ? t($ => $.feed_empty) : !matches.length ? t($ => $.feed_no_matches) :
        t($ => $.feed_count, { matched: matches.length, total: index.length })}
    </p>}
    {active && <div className="grid min-h-0 flex-1 grid-rows-[2fr_3fr] overflow-hidden rounded-lg border md:grid-cols-[minmax(15rem,35%)_1fr] md:grid-rows-1">
      <div key={JSON.stringify([feed, query, unread])} className="min-h-0 overflow-y-auto border-b md:border-r md:border-b-0">
        <ul className="divide-y">
          {matches.slice(0, limit).map(item => <li key={item.id}>
            <button type="button" aria-pressed={item.id === active.id} onClick={() => setSelected(item.id)}
              className="flex w-full flex-col gap-1.5 px-4 py-3 text-left hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-muted">
              <span className="flex w-full items-center gap-2 text-caption text-muted-foreground">
                {item.unread && <span aria-label={t($ => $.feed_unread)} className="size-1.5 shrink-0 rounded-full bg-brand" />}
                <span className="flex-1 truncate">{item.source}</span>
                <time className="shrink-0 tabular-nums">{item.date}</time>
              </span>
              <span className="line-clamp-3 text-label font-medium wrap-anywhere">{item.title}</span>
            </button>
          </li>)}
        </ul>
        {matches.length > limit && <Button size="sm" variant="ghost" className="my-2 w-full"
          onClick={() => setLimit(n => n + PAGE_SIZE)}>{t($ => $.feed_more)}</Button>}
      </div>
      <article key={active.id} className="min-h-0 min-w-0 overflow-y-auto p-5 wrap-anywhere md:p-7">
        <div className="mx-auto max-w-prose space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-caption text-muted-foreground">
            <span>{active.source} · {active.date}</span>
            {active.url && <a className="inline-flex items-center gap-1 text-brand hover:underline"
              href={active.url} target="_blank" rel="noopener noreferrer">
              {t($ => $.feed_original)}<ExternalLink className="size-3.5" />
            </a>}
          </div>
          <h2 className="text-title-lg font-semibold">{active.title}</h2>
          {active.authors && <p className="text-body text-muted-foreground">{active.authors}</p>}
          {article.isLoading && <Loader2 aria-label={t($ => $.feed_loading)} className="size-4 animate-spin" />}
          {article.error && <p role="alert" className="text-body text-destructive">{article.error.message}</p>}
          {article.isSuccess && <p className="text-body leading-relaxed whitespace-pre-wrap">
            {article.data || t($ => $.feed_no_text)}
          </p>}
        </div>
      </article>
    </div>}
  </div>;
}
