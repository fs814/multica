import { useEffect, useLayoutEffect, useRef } from "react";
import { RouterProvider } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useActiveTabIdentity, useTabStore } from "@/stores/tab-store";
import {
  getAppRouter,
  initTabCoordinator,
  registerActiveHostElement,
  registerCoordinatorQueryClient,
} from "@/platform/tab-coordinator";
import { initIssueViewTabs } from "@/platform/issue-view-tabs";

// The router and workspace layout live for the workspace. The matched outlet
// owns the tab key and its scroll adapter so they change with the location.
export function TabContent() {
  const { slug, tabId } = useActiveTabIdentity();
  const generation = useTabStore((s) => s.mountGeneration);
  const qc = useQueryClient();

  // Ensure the current Coordinator is connected before rendering its router.
  // Fast Refresh preserves hook state while replacing the Coordinator module,
  // so a useState initializer would leave the replacement unsubscribed.
  // Both calls are idempotent and do no work once connected.
  initTabCoordinator();
  initIssueViewTabs();

  useEffect(() => {
    registerCoordinatorQueryClient(qc);
  }, [qc]);

  if (!slug || !tabId) return null;
  return <ActiveTabHost key={`${slug}:${generation}`} />;
}

function ActiveTabHost() {
  const hostRef = useRef<HTMLDivElement>(null);
  const router = getAppRouter();

  // The Coordinator captures the outgoing memento from this element while
  // the store notification is still synchronous (pre-unmount).
  useLayoutEffect(() => {
    registerActiveHostElement(hostRef.current);
    return () => registerActiveHostElement(null);
  }, []);

  // `display: contents` keeps the wrapper transparent to the surrounding
  // flex layout.
  return (
    <div ref={hostRef} style={{ display: "contents" }}>
      <RouterProvider router={router} unstable_useTransitions={false} />
    </div>
  );
}
