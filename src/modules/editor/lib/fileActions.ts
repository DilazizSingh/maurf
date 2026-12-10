import { currentWorkspaceEnv } from "@/modules/workspace";
import { invoke } from "@tauri-apps/api/core";
import { toast } from "sonner";

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

/** Rust opens it with the OS default app, or only shows programs in their folder. */
export async function openWithDefaultApp(path: string): Promise<void> {
  try {
    const opened = await invoke<boolean>("fs_open_default", {
      path,
      workspace: currentWorkspaceEnv(),
    });
    if (!opened)
      toast("Shown in its folder", {
        description: "Maurf doesn't run programs or scripts from the editor.",
      });
  } catch (e) {
    toast.error("Couldn't open the file", { description: String(e) });
  }
}
