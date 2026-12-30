import type { LocalToolsBridge, ToolRun } from "./models";

export type GithubAction = "sync" | "clone" | "pull" | "build" | "run" | "upstream"
  | "ours" | "theirs" | "stage" | "finish" | "abort" | "include" | "publish";

export interface GithubReview {
  revision: string;
  staged: string[];
  unstaged: string[];
}

export interface GithubConflictInput {
  version: string;
  hunks: { before: string; local: string; base?: string; original: string; after: string }[];
}

export interface GithubConflictEdit {
  file: string;
  version: string;
  replacements: string[];
}

export interface GithubMerge {
  head: string;
  conflicts: { path: string; local: boolean; original: boolean }[];
  staged: string[];
}

export interface GithubRepository {
  name: string;
  parent: string | null;
  originalBranch: string | null;
  private: boolean;
  archived: boolean;
  defaultBranch: string | null;
  path: string;
  cloned: boolean;
  localBranch: string | null;
  build: string[];
  run: string[];
}

export interface GithubCatalog {
  account: string;
  repositories: GithubRepository[];
}

export interface GithubBridge extends Pick<LocalToolsBridge, "runs" | "output" | "stop"> {
  list(): Promise<GithubCatalog>;
  review(name: string, branch: string): Promise<GithubReview>;
  conflictInput(name: string, branch: string, head: string, file: string): Promise<GithubConflictInput>;
  applyConflict(name: string, branch: string, head: string, edit: GithubConflictEdit): Promise<ToolRun>;
  mergeState(name: string): Promise<GithubMerge | null>;
  branches(name: string, upstream?: boolean): Promise<string[]>;
  start(name: string, action: GithubAction, branch: string, task?: string, revision?: string): Promise<ToolRun>;
}
