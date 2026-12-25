import localContainers from "./fr/containers.json";
import localWorkflows from "./fr/workflows.json";
import localZotero from "./fr/zotero.json";
import localWebLinks from "./fr/web-links.json";
import localTools from "./fr/tools.json";
import localClis from "./fr/clis.json";
import localApps from "./fr/apps.json";
import type { LocaleResources } from "@multica/core/i18n";
import frDocs from "./fr/docs.json";
import frCommon from "./fr/common.json";
import frAuth from "./fr/auth.json";
import frSettings from "./fr/settings.json";
import frIssues from "./fr/issues.json";
import frAgents from "./fr/agents.json";
import frEditor from "./fr/editor.json";
import frOnboarding from "./fr/onboarding.json";
import frInvite from "./fr/invite.json";
import frLabels from "./fr/labels.json";
import frMembers from "./fr/members.json";
import frMyIssues from "./fr/my-issues.json";
import frSearch from "./fr/search.json";
import frInbox from "./fr/inbox.json";
import frWorkspace from "./fr/workspace.json";
import frProjects from "./fr/projects.json";
import frAutopilots from "./fr/autopilots.json";
import frSkills from "./fr/skills.json";
import frChat from "./fr/chat.json";
import frModals from "./fr/modals.json";
import frRuntimes from "./fr/runtimes.json";
import frLayout from "./fr/layout.json";
import frUsage from "./fr/usage.json";
import frUi from "./fr/ui.json";
import frSquads from "./fr/squads.json";
import frBilling from "./fr/billing.json";

const resources: LocaleResources = {
  "containers": localContainers,
  "workflows": localWorkflows,
  "zotero": localZotero,
  "web-links": localWebLinks,
  "tools": localTools,
  "clis": localClis,
  "apps": localApps,
  docs: frDocs,
  common: frCommon,
  auth: frAuth,
  settings: frSettings,
  issues: frIssues,
  agents: frAgents,
  editor: frEditor,
  onboarding: frOnboarding,
  invite: frInvite,
  labels: frLabels,
  members: frMembers,
  "my-issues": frMyIssues,
  search: frSearch,
  inbox: frInbox,
  workspace: frWorkspace,
  projects: frProjects,
  autopilots: frAutopilots,
  skills: frSkills,
  chat: frChat,
  modals: frModals,
  runtimes: frRuntimes,
  layout: frLayout,
  usage: frUsage,
  ui: frUi,
  squads: frSquads,
  billing: frBilling,
};

export default resources;
