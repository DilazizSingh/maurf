import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import { Alert02Icon, Folder01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";

type CloneError = { kind: string; message: string };

const TITLES: Record<string, string> = {
  "invalid-url": "Check the URL",
  "not-found": "Repository not found",
  "auth-required": "Sign-in required",
  network: "No connection",
  "destination-exists": "Folder already exists",
  "git-missing": "Git isn't available",
};

/** "Receiving objects:  45% (450/1000)" -> 45 */
export function clonePercent(line: string): number | null {
  const m = line.match(/(\d{1,3})%/);
  return m ? Math.min(100, Number(m[1])) : null;
}

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultParent: string | null;
  onCloned: (path: string) => void;
};

export function CloneDialog({ open: isOpen, onOpenChange, defaultParent, onCloned }: Props) {
  const ids = { url: useId(), dest: useId(), name: useId() };
  const [url, setUrl] = useState("");
  const [parent, setParent] = useState(defaultParent ?? "");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState("");
  const [error, setError] = useState<CloneError | null>(null);

  useEffect(() => {
    if (isOpen && !parent && defaultParent) setParent(defaultParent);
  }, [isOpen, parent, defaultParent]);

  useEffect(() => {
    if (!busy) return;
    const unlisten = listen<{ line: string }>("git-clone-progress", (e) =>
      setLine(e.payload.line),
    );
    return () => void unlisten.then((fn) => fn());
  }, [busy]);

  const chooseParent = async () => {
    const picked = await open({ directory: true, defaultPath: parent || undefined });
    if (typeof picked === "string") setParent(picked);
  };

  const clone = async () => {
    setError(null);
    setLine("");
    setBusy(true);
    try {
      const path = await invoke<string>("git_clone", {
        url: url.trim(),
        parent,
        name: name.trim() || null,
      });
      onOpenChange(false);
      setUrl("");
      setName("");
      onCloned(path);
    } catch (e) {
      const err = e as Partial<CloneError> | string;
      setError(
        typeof err === "string"
          ? { kind: "failed", message: err }
          : { kind: err.kind ?? "failed", message: err.message ?? "Clone failed." },
      );
    } finally {
      setBusy(false);
    }
  };

  const percent = clonePercent(line);
  const canClone = url.trim().length > 0 && parent.length > 0 && !busy;

  return (
    <Dialog open={isOpen} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Clone a repository</DialogTitle>
          <DialogDescription>
            Maurf runs git clone, then opens the folder.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (canClone) void clone();
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor={ids.url}>Repository URL</Label>
            <Input
              id={ids.url}
              autoFocus
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                setError(null);
              }}
              placeholder="https://github.com/owner/repo.git"
              spellCheck={false}
              aria-invalid={error?.kind === "invalid-url" || undefined}
              disabled={busy}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={ids.dest}>Clone into</Label>
            <div className="flex gap-2">
              <Input id={ids.dest} value={parent} readOnly className="font-mono text-xs" />
              <Button type="button" variant="outline" onClick={() => void chooseParent()} disabled={busy}>
                <HugeiconsIcon icon={Folder01Icon} size={14} strokeWidth={1.75} />
                Choose…
              </Button>
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={ids.name}>Folder name (optional)</Label>
            <Input
              id={ids.name}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Same as the repository"
              spellCheck={false}
              disabled={busy}
            />
          </div>

          {busy ? (
            <div className="grid gap-2" aria-live="polite">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Spinner className="size-3" />
                <span className="truncate font-mono">{line || "Starting git…"}</span>
              </div>
              {percent !== null ? <Progress value={percent} /> : null}
            </div>
          ) : null}

          {error ? (
            <div role="alert" className="flex gap-2.5 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm">
              <HugeiconsIcon icon={Alert02Icon} size={16} strokeWidth={1.75} className="mt-0.5 shrink-0 text-destructive" />
              <div>
                <p className="font-medium">{TITLES[error.kind] ?? "Clone failed"}</p>
                <p className="text-muted-foreground">{error.message}</p>
              </div>
            </div>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={!canClone}>
              {busy ? "Cloning…" : error ? "Try again" : "Clone repository"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
