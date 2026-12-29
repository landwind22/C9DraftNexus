import { applyDraftAction, type DraftSeriesState } from "@c9/draft-engine";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_SNAPSHOT } from "../api/demoSnapshot.ts";

const LIVE_DRAFT_KEY = "c9-dn-live-draft";

/** Re-evaluates the store module, which is what a page reload does. */
async function reloadStore() {
  vi.resetModules();
  const { useDraftStore } = await import("../store/draftStore.ts");
  return useDraftStore;
}

function currentActions(series: DraftSeriesState): string[] {
  return series.games[series.currentGameIndex]?.actions.map((a) => a.championId) ?? [];
}

describe("live draft survives a page reload", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState({}, "", "/");
    vi.restoreAllMocks();
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("offline"))));
  });

  it("restores the draft, opponent and patch after a reload", async () => {
    const before = await reloadStore();
    before.getState().setOpponent("T1");
    before.getState().setPatchWindow("14.23");
    before.getState().applyAction("Rumble");
    before.getState().applyAction("Aurora");

    const after = (await reloadStore()).getState();
    expect(currentActions(after.series)).toEqual(["Rumble", "Aurora"]);
    expect(after.opponentId).toBe("T1");
    expect(after.patchWindow).toBe("14.23");
    expect(after.demoBanner).toMatch(/restored/i);
  });

  it("starts fresh without a restore notice when nothing was drafted", async () => {
    (await reloadStore()).getState().announce("hello");
    expect((await reloadStore()).getState().demoBanner).toBeNull();
  });

  it.each([
    ["corrupt JSON", () => "{not json"],
    [
      "a state that breaks Fearless rules",
      () => {
        const demo = DEMO_SNAPSHOT.instantDemoState;
        const series = { ...demo, fearlessLockouts: demo.fearlessLockouts.slice(1) };
        return JSON.stringify({ state: { series, opponentId: "TL", patchWindow: "14.24" }, version: 1 });
      },
    ],
    [
      "an opponent that is no longer in the catalog",
      () => {
        const text = JSON.stringify(DEMO_SNAPSHOT.instantDemoState).replaceAll('"TL"', '"GONE"');
        return `{"state":{"series":${text},"opponentId":"GONE","patchWindow":"14.24"},"version":1}`;
      },
    ],
  ])("ignores %s in storage and starts a playable draft", async (_name, stored) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    window.localStorage.setItem(LIVE_DRAFT_KEY, stored());
    const store = await reloadStore();
    expect(store.getState().series.currentGameIndex).toBe(0);
    store.getState().applyAction("Rumble");
    expect(currentActions(store.getState().series)).toEqual(["Rumble"]);
  });

  it("restores this tab's draft even after another tab drafted something else", async () => {
    (await reloadStore()).getState().applyAction("Rumble");
    const thisTab = window.sessionStorage.getItem(LIVE_DRAFT_KEY);
    window.sessionStorage.clear();
    const otherTab = await reloadStore();
    otherTab.getState().resetSeries("T1");
    otherTab.getState().applyAction("Aurora");

    window.sessionStorage.setItem(LIVE_DRAFT_KEY, thisTab ?? "");
    expect(currentActions((await reloadStore()).getState().series)).toEqual(["Rumble"]);
  });

  it("keeps drafting when browser storage rejects writes", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    const store = await reloadStore();
    store.getState().applyAction("Rumble");
    expect(currentActions(store.getState().series)).toEqual(["Rumble"]);
  });

  it("undoes a mis-clicked game winner", async () => {
    const store = await reloadStore();
    let series = store.getState().series;
    for (const id of series.championPool.slice(0, 20)) {
      const next = applyDraftAction(series, id);
      if (!next.ok) throw new Error(next.error.message);
      series = next.value;
    }
    store.getState().applySeriesBatch(series, "Auto-Fill Game");
    store.getState().completeGame("TL");
    expect(store.getState().series.teamBWins).toBe(1);

    expect(store.getState().recoverySnapshot?.label).toBe("Game 1 result");
    store.getState().restoreRecoverySnapshot();
    expect(store.getState().series).toMatchObject({ teamAWins: 0, teamBWins: 0, currentGameIndex: 0 });
    expect(currentActions(store.getState().series)).toHaveLength(20);
  });

  it("keeps progress made after opening a demo link when the page reloads", async () => {
    window.history.replaceState({}, "", "/?demo=1");
    vi.resetModules();
    const { App } = await import("../App.tsx");
    const { useDraftStore } = await import("../store/draftStore.ts");
    const { unmount } = render(
      <QueryClientProvider client={new QueryClient()}>
        <App />
      </QueryClientProvider>,
    );
    expect(screen.getByText(/Step 3 \/ 20/)).toBeInTheDocument();
    act(() => useDraftStore.getState().applyAction("Garen"));
    unmount();

    expect(window.location.search).toBe("");
    expect((await reloadStore()).getState().series.games[2]?.actions).toHaveLength(
      useDraftStore.getState().series.games[2]?.actions.length ?? -1,
    );
  });
});

describe("error recovery screen", () => {
  it("clears the crashing draft but keeps saved drafts and the workspace key", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { ErrorBoundary } = await import("../components/ErrorBoundary.tsx");
    const kept = { "c9-dn-saved-sessions": "[1]", "c9-dn-workspace-id": "workspace-alpha-01" };
    const cleared = { "c9-dn-theme": "light", [LIVE_DRAFT_KEY]: "{}" };
    for (const [k, v] of Object.entries({ ...kept, ...cleared })) window.localStorage.setItem(k, v);
    function Boom(): never {
      throw new Error("render failed");
    }
    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    );
    fireEvent.click(screen.getByRole("button", { name: /clear/i }));
    for (const [k, v] of Object.entries(kept)) expect(window.localStorage.getItem(k)).toBe(v);
    for (const k of Object.keys(cleared)) expect(window.localStorage.getItem(k)).toBeNull();
  });
});
