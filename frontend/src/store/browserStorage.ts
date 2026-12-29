import type { StateStorage } from "zustand/middleware";

export const THEME_STORAGE_KEY = "c9-dn-theme";
export const DENSITY_STORAGE_KEY = "c9-dn-density";
export const LIVE_DRAFT_STORAGE_KEY = "c9-dn-live-draft";

export function readStorage(key: string, area: "localStorage" | "sessionStorage" = "localStorage"): string | null {
  try {
    return window[area].getItem(key);
  } catch (err) {
    console.warn(`Unable to read ${key} from ${area}:`, err);
    return null;
  }
}

export function writeStorage(
  key: string,
  value: string,
  area: "localStorage" | "sessionStorage" = "localStorage",
): void {
  try {
    window[area].setItem(key, value);
  } catch (err) {
    console.warn(`Unable to persist ${key} to ${area}:`, err);
  }
}

function removeStorage(key: string): void {
  try {
    window.sessionStorage.removeItem(key);
    window.localStorage.removeItem(key);
  } catch (err) {
    console.warn(`Unable to clear ${key}:`, err);
  }
}

/**
 * Reloading a tab restores that tab's own draft, so two tabs scouting different opponents do not
 * overwrite each other. A new tab or a reopened browser starts from the most recent draft.
 */
export const liveDraftStorage: StateStorage = {
  getItem: (key) => readStorage(key, "sessionStorage") ?? readStorage(key),
  setItem: (key, value) => {
    writeStorage(key, value, "sessionStorage");
    writeStorage(key, value);
  },
  removeItem: removeStorage,
};

/** Saved drafts and the workspace key that unlocks them on the server are deliberately kept. */
export function clearDraftAndPreferences(): void {
  for (const key of [THEME_STORAGE_KEY, DENSITY_STORAGE_KEY, LIVE_DRAFT_STORAGE_KEY]) {
    removeStorage(key);
  }
}
