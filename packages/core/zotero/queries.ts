import { queryOptions } from "@tanstack/react-query";
import { feedText, parseFeedCatalog, parseZoteroAttachments, parseZoteroCatalog, parseZoteroCollections, parseZoteroStatus, type LocalZoteroBridge } from "./models";

export const zoteroKeys = {
  catalog: ["local-zotero", "catalog"] as const,
  attachments: ["local-zotero", "attachments"] as const,
  feeds: ["local-zotero", "feeds"] as const,
  article: (id: string) => ["local-zotero", "article", id] as const,
  status: ["local-zotero", "status"] as const,
  collections: ["local-zotero", "collections"] as const,
};

export function zoteroFeedsOptions(bridge: LocalZoteroBridge) {
  return queryOptions({
    queryKey: zoteroKeys.feeds, queryFn: async () => parseFeedCatalog(await bridge.feeds()),
    staleTime: 60_000, retry: false, refetchOnWindowFocus: false,
  });
}

export function zoteroArticleOptions(bridge: LocalZoteroBridge, id: string) {
  return queryOptions({
    queryKey: zoteroKeys.article(id), queryFn: async () => feedText(await bridge.article(id)),
    enabled: !!id, retry: false, gcTime: 0, refetchOnWindowFocus: false,
  });
}

export function zoteroAttachmentOptions(bridge: LocalZoteroBridge) {
  return queryOptions({
    queryKey: zoteroKeys.attachments,
    queryFn: async () => parseZoteroAttachments(await bridge.attachments()),
    staleTime: 60_000,
    retry: false,
  });
}

export function zoteroCatalogOptions(bridge: LocalZoteroBridge) {
  return queryOptions({ queryKey: zoteroKeys.catalog, queryFn: async () => parseZoteroCatalog(await bridge.list()), staleTime: 60_000 });
}

export function zoteroStatusOptions(bridge: LocalZoteroBridge) {
  return queryOptions({ queryKey: zoteroKeys.status, queryFn: async () => parseZoteroStatus(await bridge.status()), staleTime: 10_000 });
}

export function zoteroCollectionsOptions(bridge: LocalZoteroBridge, enabled: boolean) {
  return queryOptions({
    queryKey: zoteroKeys.collections,
    queryFn: async () => parseZoteroCollections(await bridge.collections()),
    enabled,
    staleTime: 30_000,
  });
}
