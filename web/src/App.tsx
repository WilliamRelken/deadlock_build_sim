import { createEffect, createSignal, onCleanup, onMount, Show } from "solid-js";
import { BuildHeader } from "@/components/BuildHeader";
import { BuildPanel } from "@/components/BuildPanel";
import { Loadout } from "@/components/Loadout";
import { MatchReview } from "@/components/MatchReview";
import { ItemTooltip } from "@/components/ItemTooltip";
import { Shop } from "@/components/Shop";
import { Optimizer } from "@/components/Optimizer";
import { Results, run, SimControls } from "@/components/Simulate";
import { decodeBuild } from "@/data/import";
import type { Build, GameData } from "@/data/types";
import { loadShared } from "@/lib/pb";
import { popularBuild, state } from "@/state";

type View = "build" | "review";
const viewFromHash = (): View => (/(^|[#&])(match=|review)/.test(location.hash) ? "review" : "build");

export default function App() {
  const [view, setViewSignal] = createSignal<View>(viewFromHash());
  const setView = (v: View) => {
    setViewSignal(v);
    if (v === "review" && !location.hash.includes("match=")) history.replaceState(null, "", "#review");
    if (v === "build" && viewFromHash() === "review") history.replaceState(null, "", location.pathname + location.search);
    window.scrollTo({ top: 0 });
  };
  const [reviewOpened, setReviewOpened] = createSignal(view() === "review");
  createEffect(() => view() === "review" && setReviewOpened(true));
  const onView = (e: Event) => setView((e as CustomEvent<View>).detail);
  window.addEventListener("dlb-view", onView);
  onCleanup(() => window.removeEventListener("dlb-view", onView));

  onMount(async () => {
    try {
      const res = await fetch("/data/game.json");
      if (!res.ok) throw new Error(`game data: ${res.status}`);
      const data: GameData = await res.json();
      state.setData(data);
      // real-match calibration is optional: without it the simulator uses its defaults
      fetch("/data/calibration.json")
        .then((r) => (r.ok ? r.json() : null))
        .then((c) => c && state.setCalibration(c))
        .catch(() => undefined);

      // where the initial build comes from: ?b=<pocketbase id>, #build=<encoded>, last session, or a default
      let initial: { build: Build; souls: number } | null = null;
      const params = new URLSearchParams(location.search);
      const hash = new URLSearchParams(location.hash.slice(1));
      if (params.get("b")) initial = await loadShared(params.get("b")!).catch(() => null);
      if (!initial && hash.get("build")) initial = decodeBuild(hash.get("build")!);
      initial ??= state.restore();
      if (!initial || !data.heroes.some((h) => h.id === initial!.build.heroId)) {
        const hero = data.heroes.find((h) => h.name === "Haze") ?? data.heroes[0];
        initial = { build: popularBuild(data, hero.id) ?? { name: "", heroId: hero.id, items: [] }, souls: 20000 };
      }
      state.loadBuild(initial.build);
      state.setSouls(initial.souls);
      const saved = initial as { sandbox?: { mode: "auto" | "custom"; owned: number[]; ranks: Record<number, number> } };
      if (saved.sandbox?.mode === "custom") state.setSandbox({ ...saved.sandbox });
      // ?run (e.g. on shared links) starts a simulation straight away
      if (params.has("run")) void run();
    } catch (err) {
      state.setError(err instanceof Error ? err.message : String(err));
    }
  });

  return (
    <div class="mx-auto max-w-[1500px] space-y-3 p-3 sm:p-5">
      <header class="flex flex-wrap items-baseline justify-between gap-2">
        <div class="flex flex-wrap items-baseline gap-4">
          <h1 class="text-xl font-bold tracking-tight">
            <span class="text-accent">Deadlock</span> Build Simulator
          </h1>
          <nav class="flex overflow-hidden rounded-md border border-line text-sm">
            <button class="px-3 py-1" classList={{ "bg-accent/25 text-accent": view() === "build", "text-muted hover:text-ink": view() !== "build" }} onClick={() => setView("build")}>
              Build simulator
            </button>
            <button class="px-3 py-1" classList={{ "bg-accent/25 text-accent": view() === "review", "text-muted hover:text-ink": view() !== "review" }} onClick={() => setView("review")}>
              Match review
            </button>
          </nav>
        </div>
        <Show when={state.data()}>
          <p class="text-xs text-muted">
            Game data from deadlock-api.com, {new Date(state.data()!.meta.fetchedAt).toLocaleDateString()} · {state.data()!.heroes.length} heroes ·{" "}
            {state.data()!.items.length} items
            <Show when={state.calibration()}>
              {(c) => (
                <>
                  {" "}
                  · calibrated on {c().meta.fights.toLocaleString()} real fights from {c().meta.matches.toLocaleString()} matches
                </>
              )}
            </Show>
          </p>
        </Show>
      </header>
      <Show when={state.data()} fallback={<p class="text-muted">{state.error() ?? "Loading game data…"}</p>}>
        <ItemTooltip />
        {/* both views stay mounted once opened, so switching back and forth keeps their state */}
        <Show when={reviewOpened()}>
          <div classList={{ hidden: view() !== "review" }}>
            <MatchReview />
          </div>
        </Show>
        <div class="space-y-3" classList={{ hidden: view() !== "build" }}>
          <BuildHeader />
          <div class="grid gap-3 lg:h-[700px] lg:grid-cols-[1fr_1.15fr_0.95fr]">
            <Shop />
            <BuildPanel />
            <Loadout />
          </div>
          <SimControls />
          <Optimizer />
          <Results />
        </div>
        <footer class="pt-4 pb-8 text-xs leading-relaxed text-muted">
          A statistical model, not the game: fights are simulated from item and ability numbers (gun DPS, falloff, resists,
          procs, cooldowns, stuns, slows) without real movement, cover or melee. Whether people commit or just poke, when
          they run, and how often a getaway works are fitted to tens of thousands of real fights per rank band; your build
          changes those odds through escape tools, mobility, stuns, slows and survivability. Hero abilities are read
          generically from their tooltip values (see "what each one does in the simulation"), so individual heroes can be
          over- or underrated: compare against the "Real" columns. Not affiliated with Valve.
        </footer>
      </Show>
    </div>
  );
}
