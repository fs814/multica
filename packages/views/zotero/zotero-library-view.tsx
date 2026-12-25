"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { filterZoteroAttachments, zoteroAttachmentOptions, type LocalZoteroBridge } from "@multica/core/zotero";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Input } from "@multica/ui/components/ui/input";
import { ExternalLink, Loader2, RefreshCw } from "@multica/ui/icons";
import { useT } from "../i18n";
import { PAGE_GUTTER } from "../layout/page-header";

const PAGE_SIZE = 100;

export function ZoteroLibraryView({ bridge }: { bridge: LocalZoteroBridge }) {
  const { t } = useT("zotero");
  const [query, setQuery] = useState("");
  const [pdfOnly, setPdfOnly] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const library = useQuery(zoteroAttachmentOptions(bridge));
  const matches = useMemo(() => filterZoteroAttachments(library.data ?? [], query, pdfOnly),
    [library.data, query, pdfOnly]);
  const open = useMutation({ mutationFn: (key: string) => bridge.openPdf(key) });

  return <div className={`flex min-h-0 flex-1 flex-col gap-3 py-4 ${PAGE_GUTTER}`}>
    <div className="flex flex-wrap items-center gap-3">
      <Input type="search" className="min-w-0 flex-1 basis-72" value={query}
        placeholder={t($ => $.library_search)} aria-label={t($ => $.library_search)}
        onChange={event => { setQuery(event.target.value); setLimit(PAGE_SIZE); }} />
      <label className="flex items-center gap-2 text-body">
        <Checkbox checked={pdfOnly} onCheckedChange={checked => { setPdfOnly(checked === true); setLimit(PAGE_SIZE); }} />
        {t($ => $.pdf_only)}
      </label>
      <Button size="sm" variant="outline" disabled={library.isFetching}
        onClick={() => { open.reset(); void library.refetch(); }}>
        {library.isFetching ? <Loader2 className="animate-spin" /> : <RefreshCw />}{t($ => $.refresh)}
      </Button>
    </div>
    {library.isLoading && <p role="status" className="text-body">{t($ => $.loading)}</p>}
    {library.error && <p role="alert" className="text-body text-destructive">{library.error.message}</p>}
    {open.error && <p role="alert" className="text-body text-destructive">{open.error.message}</p>}
    {library.data && <p role="status" className="text-caption text-muted-foreground tabular-nums">
      {matches.length ? t($ => $.library_count, { matched: matches.length, total: library.data.length }) : t($ => $.empty)}
    </p>}
    <div className="min-h-0 flex-1 overflow-y-auto" key={JSON.stringify([query, pdfOnly])}>
      <ul className="divide-y">
        {matches.slice(0, limit).map(file => <li key={file.key} className="flex flex-wrap items-center gap-3 py-3">
          <div className="min-w-0 flex-1 basis-72 space-y-1 wrap-anywhere">
            <h2 className="text-label font-medium">{file.filename}</h2>
            {file.title && file.title !== file.filename && <p className="text-body">{file.title}</p>}
            {file.authors && <p className="text-caption text-muted-foreground">{file.authors}</p>}
            {file.collections.length > 0 && <p className="text-caption text-brand">{file.collections.join(" · ")}</p>}
          </div>
          {file.pdf && <Button variant="outline" size="sm" disabled={open.isPending}
            aria-label={t($ => $.open_zathura) + " · " + file.filename} onClick={() => open.mutate(file.key)}>
            {open.isPending && open.variables === file.key ? <Loader2 className="animate-spin" /> : <ExternalLink />}
            {t($ => $.open_zathura)}
          </Button>}
        </li>)}
      </ul>
      {matches.length > limit && <Button variant="outline" size="sm" onClick={() => setLimit(n => n + PAGE_SIZE)}>
        {t($ => $.more_files)}
      </Button>}
    </div>
  </div>;
}
