import { queryOptions } from "@tanstack/react-query";
import { parseToolCatalog, parseToolRun, parseToolRuns, type LocalToolsBridge } from "./models";

const scriptKeys = (scope: "local-tools" | "local-servers" | "local-github") => ({
  catalog: [scope, "catalog"] as const,
  runs: [scope, "runs"] as const,
  output: (id: string) => [scope, "output", id] as const,
});

export const toolsKeys = scriptKeys("local-tools");
export const githubKeys = scriptKeys("local-github");
export const serverKeys = scriptKeys("local-servers");

export function toolsCatalogOptions(bridge: LocalToolsBridge, keys = toolsKeys) {
  return queryOptions({ queryKey: keys.catalog, queryFn: async () => parseToolCatalog(await bridge.catalog()), staleTime: 30_000 });
}

export function toolsRunsOptions(bridge: Pick<LocalToolsBridge, "runs">, keys = toolsKeys) {
  return queryOptions({ queryKey: keys.runs, queryFn: async () => parseToolRuns(await bridge.runs()), refetchInterval: 1000 });
}

export function toolOutputOptions(bridge: Pick<LocalToolsBridge, "output">, id: string, keys = toolsKeys) {
  return queryOptions({
    queryKey: keys.output(id), queryFn: async () => parseToolRun(await bridge.output(id)), enabled: !!id,
    refetchInterval: (query) => query.state.data?.status === "running" ? 1000 : false,
  });
}
