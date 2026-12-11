import {
  openAiSettingsInMain,
  openSettingsWindow,
  type SettingsTab,
} from "./openSettingsWindow";

const TABS: Record<string, SettingsTab> = {
  General: "general",
  Editor: "editor",
  Themes: "themes",
  Run: "run",
  Embedded: "embedded",
  Shortcuts: "shortcuts",
  About: "about",
};
const SECTIONS: Record<string, string> = { "Board platforms": "boards" };

/** The places a message can send the user to, written the way messages name them. */
const PLACE =
  /Settings > (General|Editor|Themes|Run|Embedded|Shortcuts|About)(?: > (Board platforms))?|AI settings/g;

export type Place = {
  label: string;
  tab: SettingsTab | "ai";
  section?: string;
};

/** `text` cut into plain runs and the places it names. */
export function splitPlaces(text: string): (string | Place)[] {
  const out: (string | Place)[] = [];
  let last = 0;
  for (const m of text.matchAll(PLACE)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push({
      label: m[0],
      tab: m[1] ? TABS[m[1]] : "ai",
      ...(m[2] ? { section: SECTIONS[m[2]] } : {}),
    });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function openPlace(place: Place) {
  if (place.tab === "ai") void openAiSettingsInMain();
  else void openSettingsWindow(place.tab, place.section);
}

/** A message whose "Settings > …" and "AI settings" open those places when clicked. */
export function LinkedText({ text }: { text: string }) {
  return (
    <>
      {splitPlaces(text).map((part, i) =>
        typeof part === "string" ? (
          part
        ) : (
          <button
            // biome-ignore lint/suspicious/noArrayIndexKey: parts never reorder.
            key={i}
            type="button"
            onClick={() => openPlace(part)}
            className="cursor-pointer rounded-sm font-medium underline decoration-current/40 underline-offset-2 outline-none hover:decoration-current focus-visible:ring-2 focus-visible:ring-ring"
          >
            {part.label}
          </button>
        ),
      )}
    </>
  );
}
