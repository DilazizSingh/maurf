export {
  AgentRunBridge,
  AiAgentDock,
  AiMiniWindow,
  SelectionAskAi,
} from "./components/lazy";
export { useAiBootstrap } from "./hooks/useAiBootstrap";
export { useModelGuard } from "./hooks/useModelOptions";
export { useModelAccess } from "./hooks/useModelAccess";
export { useModelRegistry } from "./hooks/useModelRegistry";
export { useSelectionAskAi } from "./hooks/useSelectionAskAi";
export { useAiLiveBridge } from "./lib/useAiLiveBridge";
export { LocalAgentNotificationsBridge } from "./components/LocalAgentNotificationsBridge";
export { useChatStore } from "./store/chatStore";
// Heavy chat runtime (@ai-sdk/react + ai SDK) is intentionally NOT re-exported
// here: this barrel is eagerly imported by App, and a static re-export would
// pull the whole SDK into the startup graph. Import from ./store/chatRuntime.
