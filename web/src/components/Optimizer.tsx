// "Improve / Generate" panel: item swap suggestions for the current build, or
// a whole build generated for the hero, ranked by simulated value blended with
// real per-hero item performance.
import { createSignal, For, onCleanup, Show } from "solid-js";
import { BAND_LABELS } from "@/data/calibration";
import type { Item } from "@/data/types";
import { loadItemStats } from "@/lib/itemStats";
import { generate, improve, PHASES, type GenerateResult, type ImproveResult, type OptimizerInput } from "@/lib/optimizer";
import { OBJECTIVES, type ObjectiveId } from "@/sim/objectives";
import { fmt, popularBuild, state } from "@/state";
import { tipHandlers } from "./ItemTooltip";
import { ItemIcon } from "./Shop";

const loadStats = loadItemStats;

const signed = (x: number, digits = 2) => `${x > 0 ? "+" : x < 0 ? "−" : "±"}${Math.abs(x).toFixed(digits)}`;
const pp = (x: number) => `${x > 0 ? "+" : x < 0 ? "−" : "±"}${Math.abs(x * 100).toFixed(1)} pp`;

function Chip(props: { item: Item }) {
  return (
    <span class="inline-flex items-center gap-1.5 align-middle" {...tipHandlers(() => props.item)}>
      <ItemIcon item={props.item} size="h-6 w-6" />
      <span class="font-medium">{props.item.name}</span>
    </span>
  );
}

export function Optimizer() {
  const [tab, setTab] = createSignal<"improve" | "generate">("improve");
  const [objective, setObjective] = createSignal<ObjectiveId>("balanced");
  const [simWeight, setSimWeight] = createSignal(0.5);
  const [busy, setBusy] = createSignal(false);
  const [progress, setProgress] = createSignal<{ done: number; total: number; note: string } | null>(null);
  const [improved, setImproved] = createSignal<ImproveResult | null>(null);
  const [generated, setGenerated] = createSignal<GenerateResult | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [hasStats, setHasStats] = createSignal<boolean | null>(null);
  let cancelled = false;
  onCleanup(() => (cancelled = true));

  async function input(): Promise<OptimizerInput> {
    const stats = await loadStats();
    setHasStats(!!stats);
    const band = state.settings.band;
    const cal = state.calibration()?.sim?.[band];
    return {
      data: state.data()!,
      stats,
      build: state.snapshot(),
      souls: state.souls(),
      objective: objective(),
      simWeight: stats ? simWeight() : 1,
      band,
      skill: state.yourSkill(),
      othersSkill: state.bandSkill(),
      params: cal?.params,
      mobility: cal?.mobility,
      onProgress: (done, total, note) => !cancelled && setProgress({ done, total, note }),
    };
  }

  async function runImprove() {
    const k = state.kit();
    if (!k) return;
    setBusy(true);
    setError(null);
    try {
      setImproved(await improve(await input(), k.loadout.items.map((i) => i.id)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  async function runGenerate() {
    const d = state.data();
    if (!d) return;
    setBusy(true);
    setError(null);
    try {
      const inp = await input();
      // ability order from the hero's popular build (items are what we generate)
      inp.build = popularBuild(d, state.build.heroId) ?? inp.build;
      setGenerated(await generate(inp));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  const real = () => hasStats() !== false;

  return (
    <section class="panel space-y-3 p-4">
      <div class="flex flex-wrap items-center gap-3">
        <div class="flex overflow-hidden rounded-md border border-line text-sm" role="tablist">
          <button class="px-3 py-1.5" classList={{ "bg-accent/25 text-accent": tab() === "improve", "text-muted hover:text-ink": tab() !== "improve" }} onClick={() => setTab("improve")}>
            Improve this build
          </button>
          <button class="px-3 py-1.5" classList={{ "bg-accent/25 text-accent": tab() === "generate", "text-muted hover:text-ink": tab() !== "generate" }} onClick={() => setTab("generate")}>
            Generate a build
          </button>
        </div>
        <label class="flex items-center gap-2 text-sm">
          <span class="label">Goal</span>
          <select class="input py-1 text-xs" value={objective()} onChange={(e) => setObjective(e.currentTarget.value as ObjectiveId)} title={OBJECTIVES[objective()].blurb}>
            <For each={Object.values(OBJECTIVES)}>{(o) => <option value={o.id}>{o.label}</option>}</For>
          </select>
        </label>
        <label class="flex items-center gap-2 text-sm" title="How much the ranking trusts the simulation vs real per-hero item results (win rate at the same net worth). The simulation misses melee and some abilities; real item stats are biased by who buys what.">
          <span class="label">Real data</span>
          <input type="range" min="0" max="1" step="0.1" value={1 - simWeight()} onInput={(e) => setSimWeight(1 - +e.currentTarget.value)} class="w-24 accent-[var(--color-accent)]" />
          <span class="w-20 text-xs text-muted">{Math.round((1 - simWeight()) * 100)}% real</span>
        </label>
        <button class="btn btn-primary ml-auto px-4 py-1.5 font-semibold" disabled={busy() || !state.build.heroId} onClick={() => (tab() === "improve" ? runImprove() : runGenerate())}>
          {busy() ? "Working…" : tab() === "improve" ? "Find improvements" : "Generate"}
        </button>
      </div>
      <p class="text-xs text-muted">
        {OBJECTIVES[objective()].blurb} {BAND_LABELS[state.settings.band]} calibration.{" "}
        <Show when={tab() === "improve"} fallback={<>Builds {state.hero()?.name} up through {PHASES.map((p) => `${p.name.toLowerCase()} (${fmt.souls(p.souls)})`).join(", ")}, buying the best value-per-soul item at each step.</>}>
          Tries every item in and out of your loadout at {fmt.souls(state.souls())} souls; the best swaps are re-checked with 3× more fights.
        </Show>
      </p>
      <Show when={hasStats() === false}>
        <p class="text-xs text-loss">Real item stats aren't available (item-stats.json missing): ranking by simulation only.</p>
      </Show>
      <Show when={progress()}>
        {(p) => (
          <div>
            <div class="h-1.5 overflow-hidden rounded bg-panel-2" role="progressbar" aria-valuenow={p().done} aria-valuemax={p().total}>
              <div class="h-full bg-accent transition-[width]" style={{ width: `${Math.min(100, (p().done / p().total) * 100)}%` }} />
            </div>
            <p class="mt-1 truncate text-xs text-muted">{p().note}</p>
          </div>
        )}
      </Show>
      <Show when={error()}>
        <p class="text-sm text-loss">{error()}</p>
      </Show>

      <Show when={tab() === "improve" && improved()}>
        {(r) => (
          <div class="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
            <div>
              <h3 class="label mb-2">
                Suggested changes at {fmt.souls(r().souls)} souls · now {r().base.toFixed(2)} {r().unit}
                {r().leftover > 0 ? ` · ${r().leftover.toLocaleString()} souls unspent` : ""}
              </h3>
              <Show when={r().suggestions.length} fallback={<p class="text-sm text-muted">No change beats the current items on both the simulation and real data.</p>}>
                <table class="w-full text-sm">
                  <thead class="text-xs text-muted">
                    <tr>
                      <th class="text-left font-normal">Change</th>
                      <th class="text-right font-normal" title={`Simulated change in ${r().unit}, ±2 standard errors`}>
                        Simulated
                      </th>
                      <Show when={real()}>
                        <th class="text-right font-normal" title="Real win-rate change on this hero at the same net worth (shrunk for small samples)">
                          Real
                        </th>
                        <th class="text-right font-normal" title="How often players on this hero buy the new item">
                          Picked
                        </th>
                      </Show>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    <For each={r().suggestions}>
                      {(s) => (
                        <tr class="border-t border-line/60">
                          <td class="py-1.5 pr-2">
                            <Show when={s.remove} fallback={<span class="mr-1 text-xs text-muted">add</span>}>
                              {(rm) => (
                                <>
                                  <Chip item={rm()} />
                                  <span class="mx-1.5 text-muted">→</span>
                                </>
                              )}
                            </Show>
                            <Chip item={s.add} />
                          </td>
                          <td class="text-right whitespace-nowrap tabular-nums" classList={{ "text-muted": Math.abs(s.sim) < 2 * s.simSe }}>
                            {signed(s.sim)} <span class="text-xs text-muted">±{(2 * s.simSe).toFixed(2)}</span>
                          </td>
                          <Show when={real()}>
                            <td class="text-right tabular-nums" classList={{ "text-muted": !s.realKnown }}>
                              {s.realKnown ? pp(s.real) : "–"}
                            </td>
                            <td class="text-right text-xs text-muted tabular-nums">{fmt.pct(s.pickRate)}</td>
                          </Show>
                          <td class="pl-2 text-right">
                            <button class="btn px-2 py-0.5 text-xs" onClick={() => state.replaceItem(s.remove?.id, s.add.id)}>
                              Apply
                            </button>
                          </td>
                        </tr>
                      )}
                    </For>
                  </tbody>
                </table>
              </Show>
              <p class="mt-2 text-xs text-muted">
                Grey simulated values are within noise. Real values compare players on {state.hero()?.name} who bought the item with those who didn't, at the same final net worth.
              </p>
            </div>
            <div class="space-y-3">
              <div>
                <h3 class="label mb-1">Your items, weakest first</h3>
                <For each={r().values}>
                  {(v) => (
                    <div class="flex items-center justify-between gap-2 py-0.5 text-sm">
                      <Chip item={v.item} />
                      <span class="text-xs whitespace-nowrap text-muted tabular-nums" title={`Simulated value (objective lost without it) · real win-rate effect · pick rate`}>
                        {signed(v.sim)}
                        <Show when={real()}>
                          {" "}
                          · {pp(v.real)} · {fmt.pct(v.pickRate)}
                        </Show>
                      </span>
                    </div>
                  )}
                </For>
              </div>
              <div>
                <h3 class="label mb-1">Best next buys</h3>
                <For each={r().next}>
                  {(n) => (
                    <div class="flex items-center justify-between gap-2 py-0.5 text-sm">
                      <Chip item={n.item} />
                      <span class="text-xs whitespace-nowrap text-muted tabular-nums">
                        {signed(n.sim)}
                        <Show when={real()}> · {pp(n.real)}</Show> · {n.price.toLocaleString()}
                      </span>
                    </div>
                  )}
                </For>
              </div>
              <p class="text-xs text-muted">
                {r().workers} workers · {(r().ms / 1000).toFixed(0)}s
              </p>
            </div>
          </div>
        )}
      </Show>

      <Show when={tab() === "generate" && generated()}>
        {(g) => (
          <div class="space-y-2">
            <div class="flex flex-wrap items-center gap-2">
              <h3 class="font-semibold">{g().build.name}</h3>
              <button class="btn btn-primary ml-auto px-3 py-1 text-sm" onClick={() => state.loadBuild(g().build)}>
                Load into editor
              </button>
            </div>
            <div class="grid gap-2 md:grid-cols-2 xl:grid-cols-5">
              <For each={g().build.categories}>
                {(cat) => (
                  <div class="rounded-md border border-line p-2">
                    <div class="label mb-1 text-[10px]">{cat.name}</div>
                    <For each={cat.items}>
                      {(id) => {
                        const pick = g().picks.find((p) => p.item.id === id);
                        return (
                          <Show when={pick}>
                            {(p) => (
                              <div class="flex items-center justify-between gap-2 py-0.5 text-sm" classList={{ "opacity-50": g().sold.some((x) => x.item.id === id) }}>
                                <Chip item={p().item} />
                                <span class="text-[11px] whitespace-nowrap text-muted tabular-nums" title="simulated gain when bought · real win-rate effect · pick rate on this hero">
                                  {signed(p().sim)}
                                  <Show when={real()}> · {fmt.pct(p().pickRate)}</Show>
                                </span>
                              </div>
                            )}
                          </Show>
                        );
                      }}
                    </For>
                  </div>
                )}
              </For>
            </div>
            <p class="text-xs text-muted">
              <Show when={g().sold.length}>
                Faded items are sold later to make room ({g().sold.map((x) => `${x.item.name} in ${x.phase.toLowerCase()}`).join(", ")}).{" "}
              </Show>
              Ability order from {state.hero()?.name}'s most popular build. Load it, then Simulate (compared with the typical real loadout) to see how it stacks up. {g().workers} workers ·{" "}
              {(g().ms / 1000).toFixed(0)}s
            </p>
          </div>
        )}
      </Show>
    </section>
  );
}
