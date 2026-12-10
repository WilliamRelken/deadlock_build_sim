import { For, Show } from "solid-js";
import { isBrawlItem } from "@/data/types";
import { BAND_LABELS, bracketFor, type Band, type CalibrationCell } from "@/data/calibration";
import type { Build } from "@/data/types";
import { loadItemStats, typicalBuild } from "@/lib/itemStats";
import { runSimulation } from "@/lib/simClient";
import { SCENARIOS, situationOf, type ScenarioStats } from "@/sim/scenarios";
import { fmt, popularBuild, state, type Aim } from "@/state";

const AIMS: { id: Aim; label: string; hint: string }[] = [
  { id: "below", label: "Below", hint: "You aim worse than your rank band" },
  { id: "bracket", label: "Typical", hint: "You aim like the average player in your rank band" },
  { id: "above", label: "Above", hint: "You aim better than your rank band" },
];

function currentBuild(): Build {
  return state.snapshot();
}

/** popular build for comparison, unless the build being simulated *is* it */
async function comparison(): Promise<Build | undefined> {
  const d = state.data();
  if (!d || state.settings.compareWith === "none") return undefined;
  const pop = popularBuild(d, state.build.heroId);
  let base: Build | null = pop;
  if (state.settings.compareWith === "typical") {
    const stats = await loadItemStats();
    base = (stats && typicalBuild(d, stats, state.settings.band, state.build.heroId, pop ?? undefined)) || pop;
  }
  if (!base || (JSON.stringify(base.items) === JSON.stringify(state.build.items) && state.sandbox.mode === "auto")) return undefined;
  return base;
}

export async function run() {
  const d = state.data();
  if (!d || !state.build.heroId) return;
  state.setError(null);
  state.setProgress({ done: 0, total: 1 });
  try {
    const result = await runSimulation(
      d,
      {
        build: currentBuild(),
        souls: state.souls(),
        enemySoulRatio: state.settings.enemySoulRatio,
        iterations: state.settings.iterations,
        seed: state.settings.seed,
        scenarios: [...state.settings.scenarios],
        skill: state.yourSkill(),
        othersSkill: state.bandSkill(),
        compare: await comparison(),
        params: state.calibration()?.sim?.[state.settings.band]?.params,
        mobility: state.calibration()?.sim?.[state.settings.band]?.mobility,
        overrides: state.overrides() ? JSON.parse(JSON.stringify(state.overrides())) : undefined,
      },
      (done, total) => state.setProgress({ done, total }),
    );
    state.setResult(result);
  } catch (err) {
    state.setError(err instanceof Error ? err.message : String(err));
  } finally {
    state.setProgress(null);
  }
}

export function SimControls() {
  const brawlItems = () => state.build.items.map((id) => state.itemsById().get(id)).filter((i): i is NonNullable<typeof i> => !!i && isBrawlItem(i));
  const toggleScenario = (id: string) =>
    state.setSettings("scenarios", (xs) => (xs.includes(id) ? xs.filter((x) => x !== id) : SCENARIOS.map((s) => s.id).filter((s) => s === id || xs.includes(s))));

  return (
    <section class="panel space-y-4 p-4">
      <div class="flex flex-wrap items-end gap-x-6 gap-y-3">
        <div>
          <div class="label mb-1">Scenarios</div>
          <div class="flex flex-wrap gap-1">
            <For each={SCENARIOS}>
              {(s) => (
                <button
                  class="btn px-2.5 py-1 text-xs"
                  classList={{ "border-accent bg-accent/25 text-accent": state.settings.scenarios.includes(s.id), "text-muted": !state.settings.scenarios.includes(s.id) }}
                  onClick={() => toggleScenario(s.id)}
                  title={s.blurb}
                  aria-pressed={state.settings.scenarios.includes(s.id)}
                >
                  {s.name}
                </button>
              )}
            </For>
          </div>
        </div>
        <label class="block">
          <div class="label mb-1">Rank band</div>
          <select class="input py-1 text-xs" value={state.settings.band} onChange={(e) => state.setSettings("band", e.currentTarget.value as Band)}>
            <For each={Object.entries(BAND_LABELS)}>
              {([id, label]) => (
                <option value={id} disabled={!!state.calibration() && !state.calibration()!.sim?.[id]}>
                  {label}
                </option>
              )}
            </For>
          </select>
        </label>
        <div>
          <div class="label mb-1">Your aim</div>
          <div class="flex gap-1">
            <For each={AIMS}>
              {(p) => (
                <button
                  class="btn px-2.5 py-1 text-xs"
                  classList={{ "border-accent bg-accent/25 text-accent": state.settings.aim === p.id }}
                  title={p.hint}
                  onClick={() => state.setSettings("aim", p.id)}
                >
                  {p.label}
                </button>
              )}
            </For>
          </div>
        </div>
        <label class="block">
          <div class="label mb-1">Enemy souls</div>
          <select class="input py-1 text-xs" value={state.settings.enemySoulRatio} onChange={(e) => state.setSettings("enemySoulRatio", +e.currentTarget.value)}>
            <option value="0.75">-25% (you're ahead)</option>
            <option value="0.9">-10%</option>
            <option value="1">Even</option>
            <option value="1.1">+10%</option>
            <option value="1.25">+25% (you're behind)</option>
          </select>
        </label>
        <label class="block">
          <div class="label mb-1">Fights per scenario</div>
          <select class="input py-1 text-xs" value={state.settings.iterations} onChange={(e) => state.setSettings("iterations", +e.currentTarget.value)}>
            <option value="100">100 (fast)</option>
            <option value="300">300</option>
            <option value="1000">1000 (precise)</option>
          </select>
        </label>
        <label class="block">
          <div class="label mb-1">Compare with</div>
          <select
            class="input py-1 text-xs"
            value={state.settings.compareWith}
            onChange={(e) => state.setSettings("compareWith", e.currentTarget.value as "typical" | "popular" | "none")}
          >
            <option value="typical" title="Items most real players on this hero buy, in the order they buy them">
              Typical real loadout
            </option>
            <option value="popular" title="The hero's most favourited community build, bought in listed order">
              Most popular community build
            </option>
            <option value="none">Nothing</option>
          </select>
        </label>
        <button class="btn btn-primary ml-auto px-5 py-2 text-base font-semibold" onClick={run} disabled={!state.build.heroId || !state.settings.scenarios.length}>
          {state.progress() ? "Re-run" : "Simulate"}
        </button>
      </div>
      <Show when={state.progress()}>
        {(p) => (
          <div class="h-1.5 overflow-hidden rounded bg-panel-2" role="progressbar" aria-valuenow={p().done} aria-valuemax={p().total}>
            <div class="h-full bg-accent transition-[width]" style={{ width: `${(p().done / p().total) * 100}%` }} />
          </div>
        )}
      </Show>
      <Show when={brawlItems().length}>
        <p class="text-sm">
          <span class="brawl-badge">Street Brawl only</span>{" "}
          <span class="text-muted">
            This build includes {brawlItems().map((i) => i.name).join(", ")}, which can't be bought in normal matches. The simulation still uses
            {brawlItems().length > 1 ? " them" : " it"}, against opponents on normal builds.
          </span>
        </p>
      </Show>
      <Show when={state.error()}>
        <p class="text-sm text-loss">{state.error()}</p>
      </Show>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Results

/** Win / draw / loss as one stacked bar: blue <-> red poles, neutral gray middle, 2px gaps, labels in text ink. */
function OutcomeBar(props: { s: ScenarioStats }) {
  const parts = () => [
    { key: "Enemy wiped", v: props.s.win / props.s.fights, cls: "bg-win" },
    { key: "Disengaged", v: props.s.draw / props.s.fights, cls: "bg-draw" },
    { key: "Your team wiped", v: props.s.loss / props.s.fights, cls: "bg-loss" },
  ];
  return (
    <div>
      <div class="flex h-3 gap-[2px] overflow-hidden rounded">
        <For each={parts()}>
          {(p) => (
            <Show when={p.v > 0}>
              <div class={`${p.cls} h-full first:rounded-l last:rounded-r`} style={{ width: `${p.v * 100}%` }} title={`${p.key}: ${fmt.pct(p.v)}`} />
            </Show>
          )}
        </For>
      </div>
      <div class="mt-1 flex justify-between text-xs text-muted tabular-nums">
        <For each={parts()}>
          {(p) => (
            <span class="flex items-center gap-1">
              <span class={`${p.cls} inline-block h-2 w-2 rounded-sm`} />
              {p.key} <span class="text-ink">{fmt.pct(p.v)}</span>
            </span>
          )}
        </For>
      </div>
    </div>
  );
}

/** When you die, as a small histogram (2s buckets). */
function DeathHistogram(props: { s: ScenarioStats; maxTime: number }) {
  const max = () => Math.max(1, ...props.s.deathHist);
  const W = 240;
  const H = 44;
  const bw = () => W / props.s.deathHist.length;
  return (
    <div>
      <div class="label mb-1 text-[10px]">When you died (seconds into the fight)</div>
      <svg viewBox={`0 0 ${W} ${H + 12}`} class="w-full" role="img" aria-label="Histogram of death times">
        <line x1="0" x2={W} y1={H} y2={H} stroke="var(--color-line)" stroke-width="1" />
        <For each={props.s.deathHist}>
          {(n, i) => {
            const h = (n / max()) * (H - 2);
            return (
              <g>
                <rect x={i() * bw()} y="0" width={bw()} height={H} fill="transparent">
                  <title>{`${i() * 2}-${i() * 2 + 2}s: ${n} deaths (${fmt.pct(n / props.s.fights)} of fights)`}</title>
                </rect>
                <Show when={n > 0}>
                  <rect x={i() * bw() + 1} y={H - h} width={Math.max(1, bw() - 2)} height={h} rx="2" fill="var(--color-win)" pointer-events="none" />
                </Show>
              </g>
            );
          }}
        </For>
        <text x="0" y={H + 11} font-size="9" fill="var(--color-muted)">
          0s
        </text>
        <text x={W} y={H + 11} font-size="9" fill="var(--color-muted)" text-anchor="end">
          {props.maxTime}s
        </text>
      </svg>
    </div>
  );
}

function Delta(props: { v: number; base?: number; pct?: boolean; invert?: boolean; digits?: number }) {
  return (
    <Show when={props.base !== undefined}>
      {(() => {
        const d = props.v - props.base!;
        const shown = props.pct ? Math.round(d * 100) : +d.toFixed(props.digits ?? 1);
        if (shown === 0) return <span class="text-xs text-muted">±0</span>;
        const better = props.invert ? d < 0 : d > 0;
        return (
          <span class="text-xs text-muted" title="vs the popular build">
            {better ? "▲" : "▼"} {shown > 0 ? "+" : ""}
            {shown}
            {props.pct ? " pts" : ""}
          </span>
        );
      })()}
    </Show>
  );
}

function Tile(props: { label: string; value: string; children?: unknown; hint?: string }) {
  return (
    <div class="rounded-md bg-panel-2 px-2.5 py-2" title={props.hint}>
      <div class="label text-[10px]">{props.label}</div>
      <div class="flex items-baseline gap-1.5">
        <span class="text-lg font-semibold tabular-nums">{props.value}</span>
        {props.children as never}
      </div>
    </div>
  );
}

/** Simulated vs real outcomes for this situation (rank band + soul bracket), and for this hero. */
function RealityCheck(props: { s: ScenarioStats }) {
  const cal = () => state.calibration();
  const ctx = () => {
    const c = cal();
    const res = state.result();
    if (!c || !res) return null;
    const band = state.settings.band;
    const bracket = bracketFor(c, res.config.souls);
    const key = situationOf(props.s.scenario);
    const avg: CalibrationCell | undefined = c.situations[band]?.[bracket]?.[key] ?? c.situations[band]?.all?.[key];
    const h = c.heroes[res.config.build.heroId]?.[band];
    const hero = key === "1v1" ? h?.oneVsOne : key === "1v2" || key === "1v3" ? h?.outnumbered : null;
    return { avg, hero, bracketed: !!c.situations[band]?.[bracket]?.[key] };
  };
  const sim = () => ({
    death: props.s.deaths / props.s.fights,
    escape: props.s.wentLow ? props.s.lowSurvived / props.s.wentLow : null,
    wipe: props.s.win / props.s.fights,
    ttd: props.s.timeToDeath,
  });
  const p = (x: number | null | undefined) => (x == null ? "–" : fmt.pct(x));
  const rows = () => {
    const c = ctx()!;
    return [
      { label: "Died", sim: p(sim().death), avg: p(c.avg?.death), hero: p(c.hero?.death) },
      { label: "Lived after dropping below 35% HP", sim: p(sim().escape), avg: p(c.avg?.escape), hero: p(c.hero?.escape) },
      { label: "Every enemy died", sim: p(sim().wipe), avg: p(c.avg?.wipe), hero: p(c.hero?.wipe) },
      {
        label: "Time to death",
        sim: sim().ttd == null ? "–" : `${sim().ttd!.toFixed(0)}s`,
        avg: c.avg?.timeToDeath == null ? "–" : `${c.avg.timeToDeath}s`,
        hero: c.hero?.timeToDeath == null ? "–" : `${c.hero.timeToDeath}s`,
      },
    ];
  };
  return (
    <Show when={ctx()?.avg}>
      <div>
        <div class="label mb-1 text-[10px]" title="Real fights from recent matches: players within 30 m of each other where someone lost 20%+ HP. They include pokes and half-committed skirmishes, so real death rates run lower than all-in fights.">
          Simulated vs real matches ({BAND_LABELS[state.settings.band]}
          {ctx()!.bracketed ? `, ${fmt.souls(state.result()!.config.souls)} souls` : ""}) (?)
        </div>
        <table class="w-full text-xs tabular-nums">
          <thead class="text-muted">
            <tr>
              <th class="text-left font-normal" />
              <th class="text-right font-normal">This build</th>
              <th class="text-right font-normal" title={`${ctx()!.avg!.n.toLocaleString()} player-fights`}>
                Real avg
              </th>
              <Show when={ctx()!.hero}>
                <th class="text-right font-normal" title={`${ctx()!.hero!.n.toLocaleString()} player-fights`}>
                  Real {state.heroesById().get(state.result()!.config.build.heroId)?.name}
                </th>
              </Show>
            </tr>
          </thead>
          <tbody>
            <For each={rows()}>
              {(r) => (
                <tr class="border-t border-line/60">
                  <td class="py-0.5 pr-2 text-muted">{r.label}</td>
                  <td class="text-right">{r.sim}</td>
                  <td class="text-right">{r.avg}</td>
                  <Show when={ctx()!.hero}>
                    <td class="text-right">{r.hero}</td>
                  </Show>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </div>
    </Show>
  );
}

function ScenarioCard(props: { s: ScenarioStats; base?: ScenarioStats }) {
  const sc = () => SCENARIOS.find((x) => x.id === props.s.scenario)!;
  const r = (s: ScenarioStats | undefined, f: (s: ScenarioStats) => number) => (s ? f(s) : undefined);
  const heroes = () => state.heroesById();
  return (
    <article class="panel space-y-3 p-4">
      <header>
        <h3 class="font-semibold">{sc().name}</h3>
        <p class="text-xs text-muted">{sc().blurb}</p>
      </header>
      <OutcomeBar s={props.s} />
      <div class="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
        <Tile label="Enemy wiped" value={fmt.pct(props.s.win / props.s.fights)} hint="Every enemy in the fight died">
          <Delta v={props.s.win / props.s.fights} base={r(props.base, (b) => b.win / b.fights)} pct />
        </Tile>
        <Tile label="You survive" value={fmt.pct(props.s.survive / props.s.fights)}>
          <Delta v={props.s.survive / props.s.fights} base={r(props.base, (b) => b.survive / b.fights)} pct />
        </Tile>
        <Tile label="Kills / fight" value={props.s.kills.toFixed(2)} hint={`Assists: ${props.s.assists.toFixed(2)}`}>
          <Delta v={props.s.kills} base={props.base?.kills} digits={2} />
        </Tile>
        <Tile label="Stall time" value={props.s.timeToDeath === null ? "never died" : `${props.s.timeToDeath.toFixed(1)}s`} hint="Average time alive in fights where you died">
          <Show when={props.s.timeToDeath !== null && props.base?.timeToDeath != null}>
            <Delta v={props.s.timeToDeath!} base={props.base!.timeToDeath!} />
          </Show>
        </Tile>
        <Tile label="Damage dealt" value={fmt.num(props.s.bulletDamage + props.s.spiritDamage)} hint={`Bullet ${fmt.num(props.s.bulletDamage)} · Spirit ${fmt.num(props.s.spiritDamage)}`}>
          <Delta v={props.s.bulletDamage + props.s.spiritDamage} base={r(props.base, (b) => b.bulletDamage + b.spiritDamage)} digits={0} />
        </Tile>
        <Tile label="You escaped" value={fmt.pct(props.s.escaped / props.s.fights)} hint="You ran and got away">
          <Delta v={props.s.escaped / props.s.fights} base={r(props.base, (b) => b.escaped / b.fights)} pct />
        </Tile>
        <Tile label={sc().allies ? "Team dmg share" : "Draws ahead"} value={sc().allies ? fmt.pct(props.s.damageShare) : fmt.pct(props.s.draw ? props.s.drawAhead / props.s.draw : 0)} hint={sc().allies ? "Share of your team's damage that you dealt" : "Of the fights that timed out, how many you were winning on HP"} />
      </div>
      <RealityCheck s={props.s} />
      <Show when={props.s.deaths > 0}>
        <DeathHistogram s={props.s} maxTime={sc().maxTime} />
      </Show>
      <Show when={props.s.matchups.length > 3}>
        <div class="grid grid-cols-2 gap-3 text-xs">
          <For each={[{ title: "Best matchups", rows: props.s.matchups.slice(0, 5) }, { title: "Worst matchups", rows: props.s.matchups.slice(-5).reverse() }]}>
            {(col) => (
              <div>
                <div class="label mb-1 text-[10px]">{col.title}</div>
                <For each={col.rows}>
                  {(m) => (
                    <div class="flex items-center gap-1.5 py-0.5" title={`${m.fights} duels`}>
                      <img src={heroes().get(m.heroId)?.smallImage ?? ""} alt="" class="h-5 w-5 rounded object-cover" />
                      <span class="flex-1 truncate">{heroes().get(m.heroId)?.name}</span>
                      <span class="tabular-nums">{fmt.pct(m.wins / m.fights)}</span>
                    </div>
                  )}
                </For>
              </div>
            )}
          </For>
        </div>
      </Show>
    </article>
  );
}

export function Results() {
  return (
    <Show when={state.result()}>
      {(res) => (
        <section class="space-y-3">
          <div class="flex flex-wrap items-baseline justify-between gap-2">
            <h2 class="text-lg font-semibold">Results</h2>
            <p class="text-xs text-muted">
              {res().config.iterations} fights per scenario at {fmt.souls(res().config.souls)} souls · {(res().elapsedMs / 1000).toFixed(1)}s
              <Show when={res().compare}> · ▲▼ compared with "{res().config.compare!.name}"</Show>
            </p>
          </div>
          <div class="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            <For each={res().results}>{(s, i) => <ScenarioCard s={s} base={res().compare?.[i()]} />}</For>
          </div>
        </section>
      )}
    </Show>
  );
}
