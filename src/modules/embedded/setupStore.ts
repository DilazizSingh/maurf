import { create } from "zustand";
import {
  type BoardPlatform,
  CLI_TASK,
  type CliInfo,
  type EmbeddedProgress,
  embedded,
  errorText,
  QUICK_PLATFORMS,
} from "./native";
import { useEmbeddedRun } from "./runStore";

type State = {
  /** undefined until checked; null when not installed. */
  cli: CliInfo | null | undefined;
  /** Installed and available board platforms; null until loaded. */
  platforms: BoardPlatform[] | null;
  /** The running install: CLI_TASK or a platform id. */
  busy: string | null;
  progress: EmbeddedProgress | null;
  /** Arduino CLI is downloaded and fetches its tools and board lists before it is ready. */
  preparing: boolean;
  error: string | null;
  /** Reads what is installed; the board index downloads once if the quick platforms are not in it. */
  check: () => Promise<void>;
  installCli: () => Promise<void>;
  installPlatform: (id: string) => Promise<void>;
  cancel: () => void;
};

let listening = false;
let indexFresh = false;

/**
 * The main window's Arduino CLI and board platform installs, shared by the
 * board selector and the Embedded view. Rust does the work; downloads run in
 * the background and report progress here.
 */
export const useEmbeddedSetup = create<State>((set, get) => {
  const listen = () => {
    if (listening) return;
    listening = true;
    void embedded.onProgress((p) => {
      if (p.task === get().busy) set({ progress: p });
    });
  };

  const loadPlatforms = async (refresh: boolean) => {
    const r = await embedded.cores(refresh);
    if (refresh) indexFresh = true;
    set({ platforms: r.platforms });
    return r.platforms;
  };

  /** A step's work in the job slot, with its progress and error. */
  const job = async (task: string, work: () => Promise<void>) => {
    if (get().busy) return;
    listen();
    set({ busy: task, progress: null, error: null });
    try {
      await work();
    } catch (e) {
      const text = errorText(e);
      if (text !== "Cancelled") set({ error: text });
    } finally {
      set({ busy: null, progress: null, preparing: false });
      useEmbeddedRun.getState().loadBoards();
    }
  };

  return {
    cli: undefined,
    platforms: null,
    busy: null,
    progress: null,
    preparing: false,
    error: null,

    check: async () => {
      listen();
      const cli = await embedded.cliStatus().catch(() => null);
      set({ cli });
      if (!cli) return;
      try {
        const list = await loadPlatforms(false);
        const missing = QUICK_PLATFORMS.some(
          (q) => !list.some((p) => p.id === q.id),
        );
        if (missing && !indexFresh) await loadPlatforms(true);
      } catch (e) {
        set({ error: errorText(e) });
      }
    },

    installCli: () =>
      job(CLI_TASK, async () => {
        const { info } = await embedded.installCli();
        // Its first run downloads its own tools and the board lists; the step stays busy until then.
        set({ preparing: true, progress: null });
        await loadPlatforms(true);
        useEmbeddedRun.setState({ boardsError: null });
        set({ cli: info });
      }),

    installPlatform: (id) =>
      job(id, async () => {
        let p = get().platforms?.find((x) => x.id === id);
        if (!p?.latest)
          p = (await loadPlatforms(true)).find((x) => x.id === id);
        if (!p?.latest)
          throw new Error(
            "This platform is not in the board index. Check the board manager URLs in Settings > Embedded > Board platforms.",
          );
        await embedded.core("install", id, p.latest);
        await loadPlatforms(false);
      }),

    cancel: () => {
      const busy = get().busy;
      if (busy) void embedded.cancel(busy);
    },
  };
});

/** Whether any board platform is installed (unknown counts as no). */
export function hasPlatform(platforms: BoardPlatform[] | null): boolean {
  return !!platforms?.some((p) => p.installed);
}
