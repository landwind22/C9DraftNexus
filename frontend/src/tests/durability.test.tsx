import { applyDraftAction, type DraftSeriesState } from "@c9/draft-engine";
import { onlineManager, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App.tsx";
import { DEMO_SNAPSHOT } from "../api/demoSnapshot.ts";
import { createQueryClient } from "../api/queryClient.ts";
import { ErrorBoundary } from "../components/ErrorBoundary.tsx";
import { useDraftStore } from "../store/draftStore.ts";

const LIVE_DRAFT_KEY = "c9-dn-live-draft";

/** Re-evaluates the store module, which is what a page reload does. */
async function reloadStore() {
  vi.resetModules();
  return (await import("../store/draftStore.ts")).useDraftStore;
}

function renderApp() {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <App />
    </QueryClientProvider>,
  );
}

const LINKED_ID = "00000000-0000-4000-8000-00000000c901";

function linkedDraftResponse(): Response {
  const state = DEMO_SNAPSHOT.instantDemoState;
  const now = "2026-12-01T00:00:00.000Z";
  const session = {
    id: LINKED_ID,
    title: "Linked draft",
    opponentId: "TL",
    patchWindow: "14.24",
    coachNotes: "",
    gameNumber: 3,
    teamAWins: 1,
    teamBWins: 1,
    fearlessLockoutCount: 20,
    seriesCompleted: false,
    readOnly: true,
    createdAt: now,
    updatedAt: now,
    state,
  };
  return new Response(JSON.stringify(session), { headers: { "content-type": "application/json" } });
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
        return JSON.stringify({ series, opponentId: "TL", patchWindow: "14.24" });
      },
    ],
    [
      "an opponent that is no longer in the catalog",
      () => {
        const text = JSON.stringify(DEMO_SNAPSHOT.instantDemoState).replaceAll('"TL"', '"GONE"');
        return `{"series":${text},"opponentId":"GONE","patchWindow":"14.24"}`;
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

  it.each(["restored an older draft", "never drafted"])(
    "keeps the newest draft for a new tab when an idle tab that %s only updates its status",
    async (idleTab) => {
      if (idleTab === "restored an older draft") {
        (await reloadStore()).getState().applyAction("Rumble");
        window.sessionStorage.clear();
      }
      const idle = await reloadStore();
      window.sessionStorage.clear();
      const active = await reloadStore();
      active.getState().resetSeries("T1");
      active.getState().applyAction("Aurora");

      window.sessionStorage.clear();
      idle.getState().setTelemetry("live", 12);
      idle.getState().setActiveTitle("VALORANT");

      window.sessionStorage.clear();
      expect(currentActions((await reloadStore()).getState().series)).toEqual(["Aurora"]);
    },
  );

  it("keeps a restored draft in its tab after another tab moves on", async () => {
    (await reloadStore()).getState().applyAction("Rumble");
    window.sessionStorage.clear();
    await reloadStore();
    const restoredTab = window.sessionStorage.getItem(LIVE_DRAFT_KEY);
    window.sessionStorage.clear();
    (await reloadStore()).getState().applyAction("Aurora");

    window.sessionStorage.setItem(LIVE_DRAFT_KEY, restoredTab ?? "");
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

  describe("opened from a link", () => {
    beforeEach(() => act(() => useDraftStore.getState().resetSeries("TL")));

    const draftedAfterReload = async () => {
      expect(window.location.search).toBe("");
      return currentActions((await reloadStore()).getState().series);
    };

    it("keeps progress made after a demo link", async () => {
      window.history.replaceState({}, "", "/?demo=1");
      const { unmount } = renderApp();
      expect(screen.getByText(/Step 3 \/ 20/)).toBeInTheDocument();
      act(() => useDraftStore.getState().applyAction("Gnar"));
      unmount();
      expect(await draftedAfterReload()).toEqual(["Sylas", "Lucian", "Gnar"]);
    });

    it("keeps a draft started while the linked draft was still loading", async () => {
      let respond = (_res: Response) => {};
      vi.stubGlobal(
        "fetch",
        vi.fn((url: string) =>
          url.includes(LINKED_ID)
            ? new Promise<Response>((resolve) => {
                respond = resolve;
              })
            : Promise.reject(new Error("offline")),
        ),
      );
      window.history.replaceState({}, "", `/?session=${LINKED_ID}`);
      const { unmount } = renderApp();
      act(() => useDraftStore.getState().applyAction("Rumble"));
      await act(async () => respond(linkedDraftResponse()));
      expect(await screen.findByText(/Load cancelled/)).toBeInTheDocument();
      unmount();
      expect(await draftedAfterReload()).toEqual(["Rumble"]);
    });

    it("retries a link that failed to load, until the coach starts drafting", async () => {
      window.history.replaceState({}, "", `/?session=${LINKED_ID}`);
      const { unmount } = renderApp();
      expect(await screen.findByText(/was not found/)).toBeInTheDocument();
      expect(window.location.search).toContain(LINKED_ID);
      act(() => useDraftStore.getState().applyAction("Rumble"));
      unmount();
      expect(await draftedAfterReload()).toEqual(["Rumble"]);
    });
  });

  it("announces a restored draft to screen readers", async () => {
    act(() => useDraftStore.setState({ demoBanner: "Restored your draft in progress: Game 1 vs TL." }));
    renderApp();
    await waitFor(() =>
      expect(screen.getAllByRole("status").map((el) => el.textContent).join()).toContain("Restored your draft"),
    );
  });
});

describe("browser without a network connection", () => {
  afterEach(() => act(() => onlineManager.setOnline(true)));

  it("still updates recommendations and saves drafts in the browser", async () => {
    window.localStorage.clear();
    window.history.replaceState({}, "", "/");
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))));
    act(() => {
      useDraftStore.getState().resetSeries("TL");
      onlineManager.setOnline(false);
    });
    renderApp();
    const recs = screen.getByRole("region", { name: /Evidence-first recommendations/i });
    await waitFor(() => expect(recs).toHaveTextContent("BLUE · G1"));
    act(() => useDraftStore.getState().applyAction("Rumble"));
    await waitFor(() => expect(recs).toHaveTextContent("RED · G1"));

    fireEvent.change(screen.getByRole("textbox", { name: /title/i }), { target: { value: "Offline prep" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
    await waitFor(() => expect(window.localStorage.getItem("c9-dn-saved-sessions")).toContain("Offline prep"));
  });
});

describe("error recovery screen", () => {
  it("clears the crashing draft but keeps saved drafts and the workspace key", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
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
