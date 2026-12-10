// Build optimizer: suggests item swaps for the current build and generates
// builds from scratch, scoring items by simulated value (paired comparisons:
// every candidate faces exactly the same fights) blended with real per-hero
// item performance (item-stats.json, net-worth-controlled win-rate delta).
import type { Build, GameData, Item } from "@/data/types";
import { isBrawlItem } from "@/data/types";
import type { SimParams, Skill } from "@/sim/engine";
import { MAX_ITEM_SLOTS, ownedItems } from "@/sim/loadout";
import { OBJECTIVES, type ObjectiveId } from "@/sim/objectives";
import type { LineupFighter, RunConfig } from "@/sim/scenarios";
import SimWorker from "@/sim/worker.ts?worker";

// ---------------------------------------------------------------------------
// real item stats

export interface ItemStatsFile {
  meta: { fetchedAt: string; days: number };
  /** band -> hero -> { matches, winRate, items: id -> [matches, winRate, nwAdjustedDelta, avgBuyTimeS] } */
  bands: Record<string, Record<string, { matches: number; winRate: number; items: Record<string, [number, number, number, number]> }>>;
}

export interface RealItem {
  /** share of the hero's matches that bought it */
  pickRate: number;
  matches: number;
  /** win-rate change vs the hero at the same final net worth, shrunk toward 0 for small samples */
  delta: number;
  buyTime: number;
}

/** shrink small samples toward "no effect" */
const SHRINK = 400;

export function realItems(stats: ItemStatsFile | null, band: string, heroId: number): Map<number, RealItem> {
  const h = stats?.bands[band]?.[heroId] ?? stats?.bands.all?.[heroId];
  const out = new Map<number, RealItem>();
  if (!h) return out;
  for (const [id, [m, , d, buy]] of Object.entries(h.items))
    out.set(Number(id), { pickRate: m / h.matches, matches: m, delta: (d * m) / (m + SHRINK), buyTime: buy });
  return out;
}

// ---------------------------------------------------------------------------
// worker pool

export interface Scores {
  values: number[];
  weights: number[];
}

export class Pool {
  private workers: Worker[] = [];
  private idle: Worker[] = [];
  private queue: { msg: object; resolve: (s: Scores) => void; reject: (e: Error) => void }[] = [];
  private sent = new Set<Worker>();
  private nextId = 1;

  constructor(
    private data: GameData,
    size = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1)),
  ) {
    for (let i = 0; i < size; i++) {
      const w = new SimWorker();
      this.workers.push(w);
      this.idle.push(w);
    }
  }
  get size() {
    return this.workers.length;
  }

  scores(config: RunConfig, objective: ObjectiveId): Promise<Scores> {
    return new Promise((resolve, reject) => {
      this.queue.push({ msg: { type: "scores", config: JSON.parse(JSON.stringify(config)), objective }, resolve, reject });
      this.pump();
    });
  }

  private pump() {
    while (this.idle.length && this.queue.length) {
      const w = this.idle.pop()!;
      const job = this.queue.shift()!;
      const id = this.nextId++;
      w.onmessage = (ev) => {
        const m = ev.data;
        if (m.id !== id || m.type === "progress") return;
        this.idle.push(w);
        if (m.type === "result") job.resolve(m.result);
        else job.reject(new Error(m.message));
        this.pump();
      };
      w.postMessage({ ...job.msg, id, data: this.sent.has(w) ? undefined : this.data });
      this.sent.add(w);
    }
  }

  terminate() {
    for (const w of this.workers) w.terminate();
    for (const j of this.queue) j.reject(new Error("cancelled"));
    this.queue = [];
  }
}

// ---------------------------------------------------------------------------
// shared setup

export interface OptimizerInput {
  data: GameData;
  stats: ItemStatsFile | null;
  build: Build;
  souls: number;
  objective: ObjectiveId;
  /** 0 = only real data, 1 = only simulation */
  simWeight: number;
  band: string;
  skill: Skill;
  othersSkill: Skill;
  params?: SimParams;
  mobility?: Record<string, number>;
  /** match review: fixed ability ranks, and real allies/enemies instead of random ones */
  ranks?: Record<number, number>;
  lineup?: { allies: LineupFighter[]; enemies: LineupFighter[] };
  onProgress?: (done: number, total: number, note: string) => void;
}

interface Ctx {
  input: OptimizerInput;
  pool: Pool;
  itemsById: Map<number, Item>;
  real: Map<number, RealItem>;
  fights: number;
}

/** paired mean difference (b - a) and its standard error */
export function paired(a: Scores, b: Scores) {
  let sw = 0;
  let sd = 0;
  for (let i = 0; i < a.values.length; i++) {
    sw += a.weights[i];
    sd += a.weights[i] * (b.values[i] - a.values[i]);
  }
  const mean = sd / sw;
  let v = 0;
  for (let i = 0; i < a.values.length; i++) v += (a.weights[i] * (b.values[i] - a.values[i] - mean)) ** 2;
  return { mean, se: Math.sqrt(v) / sw };
}

function mean(s: Scores) {
  let sw = 0;
  let sv = 0;
  for (let i = 0; i < s.values.length; i++) {
    sw += s.weights[i];
    sv += s.weights[i] * s.values[i];
  }
  return sv / sw;
}

function config(ctx: Ctx, owned: number[], souls: number, seed: number, fights = ctx.fights): RunConfig {
  const i = ctx.input;
  return {
    build: { ...i.build, items: owned },
    souls,
    enemySoulRatio: 1,
    iterations: fights,
    seed,
    scenarios: Object.keys(OBJECTIVES[i.objective].scenarios),
    skill: i.skill,
    othersSkill: i.othersSkill,
    params: i.params,
    mobility: i.mobility,
    overrides: { owned, ranks: i.ranks },
    lineup: i.lineup,
  };
}

function std(xs: number[]) {
  if (xs.length < 2) return 1;
  const m = xs.reduce((s, x) => s + x, 0) / xs.length;
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1)) || 1;
}

/** real-data value of an item on this hero; items nobody buys on it get a mild penalty */
function realValue(ctx: Ctx, id: number, spread: number) {
  const r = ctx.real.get(id);
  return r ? r.delta : -0.5 * spread;
}

function spent(ctx: Ctx, owned: number[]) {
  return ownedItems(owned, ctx.itemsById).reduce((s, i) => s + i.cost, 0);
}

/** souls needed to add `id` to `owned` (its components there are traded in) */
function price(ctx: Ctx, owned: number[], id: number) {
  const it = ctx.itemsById.get(id)!;
  const have = ownedItems(owned, ctx.itemsById);
  return it.cost - have.filter((o) => it.components.includes(o.id)).reduce((s, o) => s + o.cost, 0);
}

function slotsAfter(ctx: Ctx, owned: number[], add: number) {
  return ownedItems([...owned, add], ctx.itemsById).length;
}

function candidates(ctx: Ctx, owned: number[]) {
  const have = ownedItems(owned, ctx.itemsById);
  const haveIds = new Set(have.map((i) => i.id));
  // components of what you own are downgrades
  const below = new Set(have.flatMap((i) => i.components));
  return ctx.input.data.items.filter((i) => !isBrawlItem(i) && !haveIds.has(i.id) && !below.has(i.id));
}

// ---------------------------------------------------------------------------
// improve

export interface Suggestion {
  kind: "swap" | "add";
  remove?: Item;
  add: Item;
  /** simulated change in the objective (paired, confirmed with extra fights) */
  sim: number;
  simSe: number;
  /** real win-rate change (net-worth-controlled, shrunk) */
  real: number;
  realKnown: boolean;
  pickRate: number;
  score: number;
}

export interface ItemValue {
  item: Item;
  /** objective lost without it */
  sim: number;
  simSe: number;
  real: number;
  pickRate: number;
}

export interface ImproveResult {
  base: number;
  unit: string;
  souls: number;
  leftover: number;
  suggestions: Suggestion[];
  values: ItemValue[];
  /** best additions ignoring budget (what to aim for next) */
  next: { item: Item; sim: number; real: number; pickRate: number; price: number }[];
  workers: number;
  ms: number;
}

export async function improve(input: OptimizerInput, owned: number[]): Promise<ImproveResult> {
  const t0 = performance.now();
  const pool = new Pool(input.data);
  const ctx: Ctx = { input, pool, itemsById: new Map(input.data.items.map((i) => [i.id, i])), real: realItems(input.stats, input.band, input.build.heroId), fights: 90 };
  try {
    const souls = input.souls;
    const have = ownedItems(owned, ctx.itemsById);
    const pool_ = candidates(ctx, owned);
    const total = 1 + have.length + pool_.length + 10;
    let done = 0;
    const tick = (note: string) => input.onProgress?.(++done, total, note);
    const SEED = 101;

    const base = await pool.scores(config(ctx, owned, souls, SEED), input.objective);
    tick("baseline");
    // what each owned item is worth (objective lost without it)
    const removal = await Promise.all(
      have.map(async (it) => {
        const s = await pool.scores(config(ctx, owned.filter((id) => id !== it.id), souls, SEED), input.objective);
        tick(`without ${it.name}`);
        return { item: it, ...paired(s, base) };
      }),
    );
    // what each candidate adds on top (ignoring budget)
    const gains = await Promise.all(
      pool_.map(async (it) => {
        const s = await pool.scores(config(ctx, [...owned, it.id], souls, SEED), input.objective);
        tick(`with ${it.name}`);
        return { item: it, ...paired(base, s) };
      }),
    );

    const realSpread = std([...ctx.real.values()].map((r) => r.delta));
    const simSpread = std(gains.map((g) => g.mean));
    const blend = (sim: number, real: number) => input.simWeight * (sim / simSpread) + (1 - input.simWeight) * (real / realSpread);
    const rv = (id: number) => realValue(ctx, id, realSpread);
    const leftover = souls - spent(ctx, owned);

    // candidate moves from the screens (assumes item values roughly add up; confirmed below)
    type Move = { remove?: Item; add: Item; est: number };
    const moves: Move[] = [];
    for (const g of gains) {
      const p = price(ctx, owned, g.item.id);
      if (p <= leftover && slotsAfter(ctx, owned, g.item.id) <= MAX_ITEM_SLOTS) moves.push({ add: g.item, est: blend(g.mean, rv(g.item.id)) });
      for (const r of removal) {
        const without = owned.filter((id) => id !== r.item.id);
        if (price(ctx, without, g.item.id) > leftover + r.item.cost) continue;
        moves.push({ remove: r.item, add: g.item, est: blend(g.mean - r.mean, rv(g.item.id) - rv(r.item.id)) });
      }
    }
    moves.sort((a, b) => b.est - a.est);
    // confirm the most promising distinct moves with more fights on fresh seeds
    const picked: Move[] = [];
    for (const m of moves) {
      if (picked.length >= 10) break;
      if (picked.some((p) => p.add.id === m.add.id)) continue;
      picked.push(m);
    }
    const CONFIRM = 3;
    const confirmBase = await pool.scores(config(ctx, owned, souls, SEED + 1, ctx.fights * CONFIRM), input.objective);
    const suggestions = await Promise.all(
      picked.map(async (m) => {
        const next = [...owned.filter((id) => id !== m.remove?.id), m.add.id];
        const s = await pool.scores(config(ctx, next, souls, SEED + 1, ctx.fights * CONFIRM), input.objective);
        tick(`confirm ${m.add.name}`);
        const d = paired(confirmBase, s);
        const real = rv(m.add.id) - (m.remove ? rv(m.remove.id) : 0);
        const r = ctx.real.get(m.add.id);
        return {
          kind: m.remove ? "swap" : "add",
          remove: m.remove,
          add: m.add,
          sim: d.mean,
          simSe: d.se,
          real,
          realKnown: !!r && (!m.remove || ctx.real.has(m.remove.id)),
          pickRate: r?.pickRate ?? 0,
          score: blend(d.mean, real),
        } satisfies Suggestion;
      }),
    );
    suggestions.sort((a, b) => b.score - a.score);

    return {
      base: mean(base),
      unit: OBJECTIVES[input.objective].unit,
      souls,
      leftover,
      suggestions: suggestions.filter((s) => s.score > 0),
      values: removal
        .map((r) => ({ item: r.item, sim: r.mean, simSe: r.se, real: rv(r.item.id), pickRate: ctx.real.get(r.item.id)?.pickRate ?? 0 }))
        .sort((a, b) => blend(a.sim, a.real) - blend(b.sim, b.real)),
      next: gains
        .map((g) => ({ item: g.item, sim: g.mean, real: rv(g.item.id), pickRate: ctx.real.get(g.item.id)?.pickRate ?? 0, price: price(ctx, owned, g.item.id), score: blend(g.mean, rv(g.item.id)) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 8),
      workers: pool.size,
      ms: performance.now() - t0,
    };
  } finally {
    pool.terminate();
  }
}

// ---------------------------------------------------------------------------
// generate

export const PHASES = [
  { name: "Laning", souls: 4000 },
  { name: "Early game", souls: 10000 },
  { name: "Mid game", souls: 18000 },
  { name: "Late game", souls: 30000 },
  { name: "End game", souls: 45000 },
];

export interface GenerateResult {
  build: Build;
  /** why each item was picked */
  picks: { item: Item; phase: string; sim: number; real: number; pickRate: number }[];
  /** items sold later to make room (still listed in their phase section, as in community builds) */
  sold: { item: Item; phase: string }[];
  workers: number;
  ms: number;
}

export async function generate(input: OptimizerInput): Promise<GenerateResult> {
  const t0 = performance.now();
  const pool = new Pool(input.data);
  const ctx: Ctx = { input, pool, itemsById: new Map(input.data.items.map((i) => [i.id, i])), real: realItems(input.stats, input.band, input.build.heroId), fights: 60 };
  try {
    const realSpread = std([...ctx.real.values()].map((r) => r.delta));
    const rv = (id: number) => realValue(ctx, id, realSpread);
    // 1) one broad screen: every item's simulated value on the hero mid-game, used to shortlist
    const all = candidates(ctx, []);
    const SHORT = 14;
    const estSteps = 14;
    const total = all.length + estSteps * SHORT;
    let done = 0;
    const tick = (note: string) => input.onProgress?.(++done, total, note);
    const midSouls = 18000;
    const screenBase = await pool.scores(config(ctx, [], midSouls, 7), input.objective);
    const screen = new Map<number, number>();
    await Promise.all(
      all.map(async (it) => {
        const s = await pool.scores(config(ctx, [it.id], midSouls, 7), input.objective);
        screen.set(it.id, paired(screenBase, s).mean);
        tick(`screening ${it.name}`);
      }),
    );
    const simSpread = std([...screen.values()]);
    const blend = (sim: number, real: number) => input.simWeight * (sim / simSpread) + (1 - input.simWeight) * (real / realSpread);
    // popularity: a small nudge toward items people actually build on this hero (tie-breaker, not a reason)
    const popularity = (id: number) => 0.15 * Math.min(1, (ctx.real.get(id)?.pickRate ?? 0) * 3);
    const prior = (id: number) => blend(screen.get(id) ?? 0, rv(id)) + popularity(id);

    // 2) greedy by phase: buy the best value-per-soul item you can afford, re-simulated at that point
    let owned: number[] = [];
    const picks: GenerateResult["picks"] = [];
    const sold: GenerateResult["sold"] = [];
    const phaseOf = new Map<number, string>();
    for (const phase of PHASES) {
      for (let guard = 0; guard < 12; guard++) {
        const left = phase.souls - spent(ctx, owned);
        const have = ownedItems(owned, ctx.itemsById);
        // slots full: sell the weakest item (half refund, as in game) to make room for a better one
        const full = have.length >= MAX_ITEM_SLOTS;
        const weakest = full ? have.reduce((a, b) => (prior(b.id) < prior(a.id) ? b : a)) : undefined;
        const after = weakest ? owned.filter((id) => id !== weakest.id) : owned;
        const budget = left + (weakest ? weakest.cost / 2 : 0);
        const options = candidates(ctx, owned).filter((it) => {
          const p = price(ctx, after, it.id);
          return p > 0 && p <= budget && slotsAfter(ctx, after, it.id) <= MAX_ITEM_SLOTS && (!weakest || prior(it.id) > prior(weakest.id));
        });
        if (!options.length) break;
        const short = options.sort((a, b) => prior(b.id) - prior(a.id)).slice(0, SHORT);
        const base = await pool.scores(config(ctx, owned, phase.souls, 11 + picks.length), input.objective);
        const scored = await Promise.all(
          short.map(async (it) => {
            const s = await pool.scores(config(ctx, [...after, it.id], phase.souls, 11 + picks.length), input.objective);
            tick(`${phase.name}: ${it.name}`);
            const sim = paired(base, s).mean;
            const value = blend(sim, rv(it.id) - (weakest ? rv(weakest.id) : 0)) + popularity(it.id);
            // value per soul, softened so expensive items aren't always skipped
            return { it, sim, value, eff: value / Math.sqrt(price(ctx, after, it.id)) };
          }),
        );
        const best = scored.filter((x) => x.value > 0 && x.sim > -0.02).sort((a, b) => b.eff - a.eff)[0];
        if (!best) break;
        // sold items stay listed in their own phase (like community builds: bought early, sold later)
        if (weakest) sold.push({ item: weakest, phase: phase.name });
        owned = [...after, best.it.id];
        phaseOf.set(best.it.id, phase.name);
        picks.push({ item: best.it, phase: phase.name, sim: best.sim, real: rv(best.it.id), pickRate: ctx.real.get(best.it.id)?.pickRate ?? 0 });
      }
    }

    // 3) lay it out like a community build: one section per phase, ordered by real buy time
    const buyTime = (id: number) => ctx.real.get(id)?.buyTime ?? Infinity;
    const categories = PHASES.map((p) => ({
      name: p.name,
      items: picks.map((x) => x.item.id).filter((id) => phaseOf.get(id) === p.name).sort((a, b) => buyTime(a) - buyTime(b)),
    })).filter((c) => c.items.length);
    const build: Build = {
      name: `Generated: ${OBJECTIVES[input.objective].label.toLowerCase()} (${input.band} ranks)`,
      heroId: input.build.heroId,
      items: categories.flatMap((c) => c.items),
      categories,
      abilityOrder: input.build.abilityOrder,
      imbues: {},
    };
    return { build, picks, sold, workers: pool.size, ms: performance.now() - t0 };
  } finally {
    pool.terminate();
  }
}
