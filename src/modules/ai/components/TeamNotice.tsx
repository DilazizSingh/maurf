import { useProjectStore } from "../store/projectStore";
import { useChatStore } from "../store/chatStore";
import { LinkButton } from "./PlanDraft";
import { providerLabel, useConnected } from "./ProjectView";

const review = (tab: "instructions" | "models") => {
  useProjectStore.getState().set({ tab });
  useChatStore.getState().setAiView("memory");
};

/** What the open project shares and waits on the user for, above the
 *  composer. Never blocks: chats run on without it. */
export function TeamNotice() {
  const root = useProjectStore((s) => s.root);
  const instructions = useProjectStore((s) => s.instructions);
  const models = useProjectStore((s) => s.models);
  const dismissed = useProjectStore((s) => s.dismissed);
  const connected = useConnected();
  const waiting =
    instructions?.sources.filter(
      (s) => s.status === "new" || s.status === "changed",
    ) ?? [];
  const choose = !!models?.config && models.pending;
  const missing =
    models?.config && models.choice !== "ignore"
      ? [
          ...new Set(
            models.models
              .filter((m) => !connected.includes(m.provider))
              .map((m) => m.provider),
          ),
        ].filter((p) => !dismissed.includes(`${root} ${p}`))
      : [];
  if (!root || (waiting.length === 0 && !choose && missing.length === 0))
    return null;
  return (
    <div
      role="status"
      className="flex flex-col gap-1.5 rounded-md border border-border/60 bg-card/50 px-2.5 py-2 text-[11.5px]"
    >
      {waiting.length ? (
        <div className="flex items-start gap-2">
          <p className="min-w-0 flex-1 leading-snug text-foreground">
            This project brings instructions (
            {waiting.map((s) => s.file).join(", ")})
            {waiting.some((s) => s.status === "changed") ? " that changed" : ""}
            . They apply to every chat once you read and trust them.
          </p>
          <LinkButton strong onClick={() => review("instructions")}>
            Review
          </LinkButton>
        </div>
      ) : null}
      {choose ? (
        <div className="flex items-start gap-2">
          <p className="min-w-0 flex-1 leading-snug text-foreground">
            This project shares recommended models and budgets.
          </p>
          <LinkButton onClick={() => review("models")}>Review</LinkButton>
        </div>
      ) : null}
      {missing.map((p) => (
        <div key={p} className="flex items-start gap-2">
          <p className="min-w-0 flex-1 leading-snug text-muted-foreground">
            This project's config uses {providerLabel(p)}: add a key to use it.
          </p>
          <LinkButton onClick={() => useChatStore.getState().openAiSettings()}>
            Add key
          </LinkButton>
          <LinkButton
            onClick={() =>
              useProjectStore
                .getState()
                .set({ dismissed: [...dismissed, `${root} ${p}`] })
            }
          >
            Dismiss
          </LinkButton>
        </div>
      ))}
    </div>
  );
}
