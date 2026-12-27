"use client";

import { useMemo, useState } from "react";
import type { IssueTableQuerySpec } from "@multica/core/types";
import { useIssueFlatList } from "../../issues/surface/use-issue-flat-list";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { cn } from "@multica/ui/lib/utils";
import { useDebouncedValue } from "../../common/use-debounced-value";
import { useLocale, useT } from "../../i18n";

/** Issue discussions use the workspace's normal issue permissions and timeline. */
export function IssueChatList({
  wsId,
  selectedId,
  onSelect,
}: {
  wsId: string;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const { t } = useT("issues");
  const locale = useLocale();
  const [search, setSearch] = useState("");
  const q = useDebouncedValue(search.trim(), 250);
  // Keep ownership, search and pagination in the server's My issues scope.
  const query = useMemo<IssueTableQuerySpec>(() => ({
    scope: { kind: "my", relation: "any" },
    filters: {},
    search: q || undefined,
    sort: { field: "last_activity", direction: "desc" },
  }), [q]);
  const { issues, pagination, isLoading } = useIssueFlatList({
    wsId,
    query,
    allowedStatuses: null,
    enabled: !!wsId,
  });
  const searchLabel = t(($) => $.table.search_placeholder);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1 px-2 py-1">
      <Input
        type="search"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        aria-label={searchLabel}
        placeholder={searchLabel}
      />
      <div key={q} className="min-h-0 flex-1 overflow-y-auto" aria-busy={pagination.isFetching}>
        {issues.map((issue) => (
          <button
            key={issue.id}
            type="button"
            aria-pressed={selectedId === issue.id}
            onClick={() => onSelect(issue.id)}
            className={cn(
              "flex w-full flex-col gap-1 rounded-md px-2 py-2 text-left focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
              selectedId === issue.id ? "bg-accent" : "hover:bg-accent/50",
            )}
          >
            <span className="flex w-full justify-between gap-2 text-caption text-muted-foreground">
              <span>{issue.identifier}</span>
              <span>{new Date(issue.last_activity_at ?? issue.updated_at).toLocaleDateString(locale)}</span>
            </span>
            <span className="line-clamp-2 text-body font-medium">{issue.title}</span>
          </button>
        ))}
        {pagination.isError ? (
          <div role="alert" className="p-2 text-caption text-muted-foreground">
            {issues.length === 0 && <p>{t(($) => $.table.load_failed)}</p>}
            <Button
              variant="ghost"
              size="sm"
              onClick={pagination.retry}
            >
              {issues.length > 0
                ? t(($) => $.table.load_more_failed_retry)
                : t(($) => $.table.load_failed_retry)}
            </Button>
          </div>
        ) : pagination.hasMore ? (
          <Button variant="ghost" size="sm" disabled={pagination.isFetching} onClick={pagination.loadMore}>
            {t(($) => $.table.load_more)}
          </Button>
        ) : issues.length === 0 ? (
          <p className="p-2 text-caption text-muted-foreground">
            {isLoading ? t(($) => $.table.loading_branch) : t(($) => $.table.empty)}
          </p>
        ) : null}
      </div>
    </div>
  );
}
