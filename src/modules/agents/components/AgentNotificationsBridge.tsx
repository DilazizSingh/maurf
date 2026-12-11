import type { Tab } from "@/modules/tabs";
import {
  findLeafCwd,
  hasLeaf,
  leafIdForPty,
  subscribeAgentSignals,
} from "@/modules/terminal";
import { useEffect, useRef } from "react";
import { displayAgent } from "../lib/format";
import { maybeTriggerManagedReview } from "../lib/review";
import { routeAgentNotification } from "../lib/route";
import type { AgentSession, AgentSignal } from "../lib/types";
import { useWindowFocus } from "../lib/useWindowFocus";
import { useAgentStore } from "../store/agentStore";
import { useManagedAgentsStore } from "../store/managedAgentsStore";

type Activate = (tabId: number, leafId: number) => void;
type Ctx = {
  tabs: Tab[];
  activeId: number;
  focused: boolean;
  onActivate: Activate;
};

function tabInfo(
  tabs: Tab[],
  leafId: number,
): { tabId: number; title: string } | null {
  for (const t of tabs) {
    if (t.kind === "terminal" && hasLeaf(t.paneTree, leafId)) {
      return { tabId: t.id, title: t.title };
    }
  }
  return null;
}

function route(
  session: AgentSession,
  kind: "attention" | "finished",
  ctx: Ctx,
): void {
  const info = tabInfo(ctx.tabs, session.leafId);
  const name = displayAgent(session.agent);
  const heading =
    kind === "attention" ? `${name} needs your input` : `${name} finished`;

  routeAgentNotification({
    source: "terminal",
    agent: session.agent,
    kind,
    title: heading,
    body: info?.title,
    focused: ctx.focused,
    visible: ctx.activeId === session.tabId,
    // Stop fires every turn, so finished only updates the bell; attention toasts.
    allowToast: kind === "attention",
    tabId: session.tabId,
    leafId: session.leafId,
    onActivate: () => ctx.onActivate(session.tabId, session.leafId),
  });
}

/**
 * An agent CLI typed into a plain shell tab moves, live, to the AI panel.
 * Agents the AI drives (it reads their tab), Run, block and private tabs stay.
 * Returns false when it stays in its tab.
 */
async function moveToAiPanel(
  tabs: Tab[],
  leafId: number,
  agent: string,
): Promise<boolean> {
  const tab = tabs.find(
    (t) => t.kind === "terminal" && hasLeaf(t.paneTree, leafId),
  );
  if (
    tab?.kind !== "terminal" ||
    tab.run ||
    tab.blocks ||
    tab.private ||
    useManagedAgentsStore.getState().get(leafId)
  ) {
    return false;
  }
  const { adoptAgentSession } = await import("@/modules/agent-terminal/store");
  return adoptAgentSession(
    leafId,
    agent,
    findLeafCwd(tab.paneTree, leafId) ?? null,
  );
}

function handleSignal(sig: AgentSignal, ctx: Ctx): void {
  const leafId = leafIdForPty(sig.id);
  if (leafId === null) return;
  const store = useAgentStore.getState();

  switch (sig.kind) {
    case "started": {
      const info = tabInfo(ctx.tabs, leafId);
      if (!info) return;
      const agent = sig.agent ?? "agent";
      void moveToAiPanel(ctx.tabs, leafId, agent).then((moved) => {
        if (!moved) useAgentStore.getState().start(leafId, info.tabId, agent);
      });
      return;
    }
    case "working":
      store.setStatus(leafId, "working");
      return;
    case "attention": {
      store.setStatus(leafId, "waiting");
      const session = store.sessions[leafId];
      if (session) route(session, "attention", ctx);
      return;
    }
    case "finished": {
      store.setStatus(leafId, "waiting");
      const session = store.sessions[leafId];
      if (session) route(session, "finished", ctx);
      maybeTriggerManagedReview(leafId);
      return;
    }
    case "exited":
      store.finish(leafId);
      useManagedAgentsStore.getState().remove(leafId);
      return;
  }
}

export function AgentNotificationsBridge({
  tabs,
  activeId,
  onActivate,
}: {
  tabs: Tab[];
  activeId: number;
  onActivate: Activate;
}) {
  const focused = useWindowFocus();
  const ctxRef = useRef<Ctx>({ tabs, activeId, focused, onActivate });
  ctxRef.current = { tabs, activeId, focused, onActivate };

  // Shares the terminal module's single `maurf:agent-signal` listener.
  useEffect(
    () =>
      subscribeAgentSignals((signal) =>
        handleSignal(signal as AgentSignal, ctxRef.current),
      ),
    [],
  );

  return null;
}
