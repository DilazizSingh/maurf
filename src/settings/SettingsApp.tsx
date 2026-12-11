import { Toaster } from "@/components/ui/sonner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { WindowControls } from "@/components/WindowControls";
import { IS_MAC, USE_CUSTOM_WINDOW_CONTROLS } from "@/lib/platform";
import {
  openAiSettingsInMain,
  type SettingsTab,
} from "@/modules/settings/openSettingsWindow";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { WindowActivityBridge } from "@/modules/theme";
import {
  ChipIcon,
  InformationCircleIcon,
  KeyboardIcon,
  PaintBoardIcon,
  PlayIcon,
  Settings01Icon,
  SourceCodeIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { type JSX, useEffect, useState } from "react";
import { AboutSection } from "./sections/AboutSection";
import { EmbeddedSection } from "./sections/EmbeddedSection";
import { EditorSection } from "./sections/EditorSection";
import { GeneralSection } from "./sections/GeneralSection";
import { RunSection } from "./sections/RunSection";
import { ShortcutsSection } from "./sections/ShortcutsSection";
import { ThemesSection } from "./sections/ThemesSection";

const TABS: {
  id: SettingsTab;
  label: string;
  icon: typeof Settings01Icon;
  component: () => JSX.Element;
}[] = [
  {
    id: "general",
    label: "General",
    icon: Settings01Icon,
    component: GeneralSection,
  },
  {
    id: "editor",
    label: "Editor",
    icon: SourceCodeIcon,
    component: EditorSection,
  },
  {
    id: "themes",
    label: "Themes",
    icon: PaintBoardIcon,
    component: ThemesSection,
  },
  {
    id: "run",
    label: "Run",
    icon: PlayIcon,
    component: RunSection,
  },
  {
    id: "embedded",
    label: "Embedded",
    icon: ChipIcon,
    component: EmbeddedSection,
  },
  {
    id: "shortcuts",
    label: "Shortcuts",
    icon: KeyboardIcon,
    component: ShortcutsSection,
  },
  {
    id: "about",
    label: "About",
    icon: InformationCircleIcon,
    component: AboutSection,
  },
];

const VALID_TABS: SettingsTab[] = [
  "general",
  "editor",
  "themes",
  "run",
  "embedded",
  "shortcuts",
  "about",
];

/** Models, API keys and agents live in the main window's AI panel now. */
const AI_TABS = new Set(["models", "agents", "ai", "connections"]);

/** A section to scroll to, from `tab#section` (see openSettingsWindow). */
let pendingSection: string | null =
  typeof window === "undefined" ? null : window.location.hash.slice(1) || null;

/** Scrolls to the pending section once its tab has rendered it. */
function revealSection() {
  const id = pendingSection;
  if (!id) return;
  let tries = 0;
  const step = () => {
    const el = document.getElementById(`settings-${id}`);
    if (el) {
      pendingSection = null;
      el.scrollIntoView({ block: "start" });
    } else if (++tries < 30) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function readInitialTab(): SettingsTab {
  if (typeof window === "undefined") return "general";
  const url = new URL(window.location.href);
  const t = url.searchParams.get("tab");
  if (t && AI_TABS.has(t)) {
    void openAiSettingsInMain();
    return "general";
  }
  if (t && (VALID_TABS as string[]).includes(t)) return t as SettingsTab;
  return "general";
}

export function SettingsApp() {
  const [active, setActive] = useState<SettingsTab>(readInitialTab);
  const init = usePreferencesStore((s) => s.init);
  const ActiveSection = TABS.find((t) => t.id === active)?.component;

  useEffect(() => {
    void init();
    revealSection();
  }, [init]);

  useEffect(() => {
    const apply = (payload: string) => {
      const [detail, section] = payload.split("#");
      if (AI_TABS.has(detail)) {
        void openAiSettingsInMain();
        return;
      }
      if ((VALID_TABS as string[]).includes(detail)) {
        setActive(detail as SettingsTab);
        pendingSection = section || null;
        revealSection();
      }
    };
    const unlistenPromise = getCurrentWebviewWindow().listen<string>(
      "maurf:settings-tab",
      (e) => apply(e.payload),
    );
    return () => {
      void unlistenPromise.then((un) => un());
    };
  }, []);

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background text-foreground select-none">
      <header
        data-tauri-drag-region
        className={`flex h-11 shrink-0 items-center border-b border-border/60 bg-card/60 ${
          IS_MAC ? "pr-3 pl-22" : "pr-0 pl-3"
        }`}
      >
        <Tabs
          value={active}
          onValueChange={(v) => setActive(v as SettingsTab)}
          orientation="horizontal"
          className="flex-1 items-center"
          data-tauri-drag-region
        >
          <TabsList className="mx-auto h-7 bg-muted/40 px-2">
            {TABS.map((t) => (
              <TabsTrigger
                key={t.id}
                value={t.id}
                className="h-6 gap-1.5 px-2.5 text-[11.5px]"
              >
                <HugeiconsIcon icon={t.icon} size={12} strokeWidth={1.75} />
                <span>{t.label}</span>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {USE_CUSTOM_WINDOW_CONTROLS && <WindowControls closeOnly />}
      </header>
      <WindowActivityBridge />
      <Toaster position="bottom-right" />

      <main className="min-h-0 flex-1 overflow-y-auto px-8 pt-6 pb-7 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <div className="mx-auto w-full max-w-160">
          {ActiveSection && <ActiveSection />}
        </div>
      </main>
    </div>
  );
}
