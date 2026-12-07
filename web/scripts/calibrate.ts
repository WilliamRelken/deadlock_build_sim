// Fit the simulator's behaviour knobs to real fights, per rank band.
//
//   docker compose run --rm match-data                               # 1. real fights -> calibration.json
//   docker compose run --rm web-build sh -c "pnpm calibrate"         # 2. fit -> calibration.json .sim
//
// For each band it searches aim accuracy and the escape parameters (when
// people run, how long getting away takes, how much damage still lands while
// running) so that simulated 1v1 / 1v2 / 1v3 / 2v1 / 2v2 / teamfight outcomes
// match the real ones: death rate, survival after dropping low, team wipes and
// time to death. Headshot rate comes straight from the data and hero
// mobility from each hero's real escape rate.
import { readFileSync, writeFileSync } from "node:fs";
import type { GameData } from "../src/data/types";
import type { Calibration, CalibrationCell, SimCalibration } from "../src/data/calibration";
import { DEFAULT_PARAMS, DEFAULT_SKILL, type SimParams, type Skill } from "../src/sim/engine";
import { Rng } from "../src/sim/rng";
import { SCENARIOS, Simulator, situationOf, type RunConfig, type ScenarioStats } from "../src/sim/scenarios";

const DATA = new URL("../public/data/", import.meta.url);
const game: GameData = JSON.parse(readFileSync(new URL("game.json", DATA), "utf8"));
const cal: Calibration = JSON.parse(readFileSync(new URL("calibration.json", DATA), "utf8"));
const FIGHTS = Number(process.env.FIGHTS ?? 150);
/** random global samples before the local search */
const SAMPLES = Number(process.env.SAMPLES ?? 24);
/** evolution-strategy generations x offspring */
const GENS = Number(process.env.GENS ?? 22);
const LAMBDA = Number(process.env.LAMBDA ?? 6);
const SOULS = 20000;

const sim = new Simulator(game);

interface Point {
  accuracy: number;
  params: SimParams;
}
const BOUNDS = {
  accuracy: [0.15, 0.7],
  fleeHp: [0.05, 0.6],
  fleeChance: [0.2, 1],
  outnumberedFear: [0, 1.5],
  groupPressure: [0, 1.5],
  pursuit: [0, 1.5],
  commitBase: [0.05, 1],
  commitAdv: [0, 2],
  pokeHp: [0.35, 0.9],
  damageScale: [0.8, 2.5],
  hpLogit: [0, 8],
  toolLogit: [0, 3],
} as const;
// not searched: escape success comes from real odds (escapeOdds), so the getaway timer and the
// damage taken while running are fixed; teamRetreat / chase overlap with commitment / escape odds
const FIXED: Partial<SimParams> = { teamRetreat: 0, chase: 0, dotUptime: 0.75, focusLow: 0.8, fleeTime: 3, fleeDamage: 0.5 };
type Key = keyof typeof BOUNDS;
const clamp = (k: Key, v: number) => Math.min(BOUNDS[k][1], Math.max(BOUNDS[k][0], v));

function get(p: Point, k: Key) {
  return k === "accuracy" ? p.accuracy : p.params[k];
}
function set(p: Point, k: Key, v: number): Point {
  return k === "accuracy" ? { ...p, accuracy: clamp(k, v) } : { ...p, params: { ...p.params, [k]: clamp(k, v) } };
}

function heroMobility(band: string): Record<string, number> {
  const heroes = Object.entries(cal.heroes).map(([id, b]) => [id, b[band]?.fights] as const).filter(([, f]) => f && f.escape !== null && f.n * (f.lowRate ?? 0) >= 40);
  const avg = heroes.reduce((s, [, f]) => s + f!.escape!, 0) / Math.max(1, heroes.length);
  return Object.fromEntries(heroes.map(([id, f]) => [id, +Math.min(1.6, Math.max(0.6, f!.escape! / avg)).toFixed(3)]));
}

function evaluate(p: Point, skill: Skill, mobility: Record<string, number>, real: Record<string, CalibrationCell>, seed: number) {
  const ids = SCENARIOS.map((s) => s.id).filter((id) => real[situationOf(id)] && real[situationOf(id)].n >= 50);
  const cfg: RunConfig = {
    build: { name: "", heroId: game.heroes[0].id, items: [] },
    souls: SOULS,
    enemySoulRatio: 1,
    iterations: FIGHTS,
    seed,
    scenarios: ids,
    skill: { ...skill, accuracy: p.accuracy },
    othersSkill: { ...skill, accuracy: p.accuracy },
    params: p.params,
    mobility,
    randomYou: true,
  };
  const res = sim.run(cfg);
  let loss = 0;
  let wsum = 0;
  const fit: SimCalibration["fit"] = {};
  for (const s of res.results) {
    const r = real[situationOf(s.scenario)];
    const m = simMetrics(s);
    // every situation counts the same: big samples (teamfights) shouldn't drown out 1v2 / 1v3
    const w = 1;
    wsum += w;
    let l = (m.death - r.death!) ** 2 + 0.5 * (m.wipe - r.wipe!) ** 2;
    // how often anyone gets low at all (most real fights are pokes that end before that)
    if (r.lowRate !== null) l += (m.lowRate - r.lowRate) ** 2;
    // a metric the simulation can't produce (nobody ever got low / died) counts as a big miss
    if (r.escape !== null) l += m.escape !== null ? (m.escape - r.escape) ** 2 : 0.25;
    // real time-to-death is measured from the start of the whole (often merged) engagement, so only
    // compare it for small fights where that's close to the simulated fight start
    const small = SCENARIOS.find((x) => x.id === s.scenario)!.enemies + SCENARIOS.find((x) => x.id === s.scenario)!.allies <= 3;
    // fights that drag on far longer than real ones mean the fit is exploiting long, harmless chases
    if (small && r.duration) l += 0.3 * Math.max(0, (s.avgDuration - r.duration) / r.duration) ** 2;
    if (small && r.timeToDeath !== null) l += m.timeToDeath !== null ? 0.5 * ((m.timeToDeath - r.timeToDeath) / 8) ** 2 : 0.5;
    loss += w * l;
    fit[s.scenario] = {
      real: { death: r.death!, escape: r.escape, wipe: r.wipe!, timeToDeath: r.timeToDeath, duration: r.duration, lowRate: r.lowRate, n: r.n },
      sim: { ...m, duration: s.avgDuration },
    };
  }
  return { loss: loss / wsum, fit };
}

function simMetrics(s: ScenarioStats) {
  return {
    death: s.deaths / s.fights,
    escape: s.wentLow ? s.lowSurvived / s.wentLow : null,
    lowRate: s.wentLow / s.fights,
    wipe: s.win / s.fights,
    timeToDeath: s.timeToDeath,
  };
}

const BANDS = (process.env.BANDS ?? "all,low,mid,high").split(",");
const out: Record<string, SimCalibration> = { ...(cal.sim ?? {}) };
for (const band of BANDS) {
  const real = cal.situations[band]?.all;
  if (!real) continue;
  const skill: Skill = { ...DEFAULT_SKILL, headshot: cal.skill[band]?.headshot ?? DEFAULT_SKILL.headshot };
  const mobility = heroMobility(band);
  const rng = new Rng(1234 + band.length * 7919 + band.charCodeAt(0));
  const t0 = Date.now();

  const keys = Object.keys(BOUNDS) as Key[];
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rng.next())) * Math.cos(2 * Math.PI * rng.next());
  // warm start from this band's previous fit (new parameters take their defaults)
  // WARM=<band>: start from another band's fit (e.g. one that converged well)
  const prev = cal.sim?.[process.env.WARM || band];
  // base escape odds: what really happens to players who get low, per situation, in this band
  const odds: Record<string, number> = Object.fromEntries(
    Object.entries(real).filter(([, c]) => c.escape !== null && c.n >= 50).map(([k, c]) => [k, c.escape!]),
  );
  const all = Object.values(real).filter((c) => c.escape !== null);
  odds.default = all.reduce((s, c) => s + c.escape! * c.n, 0) / Math.max(1, all.reduce((s, c) => s + c.n, 0));
  FIXED.escapeOdds = odds;
  let best: Point = prev
    ? { accuracy: prev.skill.accuracy, params: { ...DEFAULT_PARAMS, ...prev.params, ...FIXED } }
    : { accuracy: DEFAULT_SKILL.accuracy, params: { ...DEFAULT_PARAMS, ...FIXED } };
  for (const k of keys) best = set(best, k, get(best, k)); // clamp into bounds
  let bestEval = evaluate(best, skill, mobility, real, 7);
  // 1) global random samples
  for (let i = 0; i < SAMPLES; i++) {
    let p: Point = best;
    for (const k of keys) p = set(p, k, rng.range(BOUNDS[k][0], BOUNDS[k][1]));
    const e = evaluate(p, skill, mobility, real, 7);
    if (e.loss < bestEval.loss) {
      best = p;
      bestEval = e;
    }
  }
  // 2) (1+lambda) evolution strategy with the 1/5 success rule for the step size
  let sigma = 0.15; // fraction of each parameter's range
  for (let g = 0; g < GENS; g++) {
    let improved = 0;
    for (let j = 0; j < LAMBDA; j++) {
      let p: Point = best;
      for (const k of keys) p = set(p, k, get(best, k) + gauss() * sigma * (BOUNDS[k][1] - BOUNDS[k][0]));
      const e = evaluate(p, skill, mobility, real, 7);
      if (e.loss < bestEval.loss) {
        best = p;
        bestEval = e;
        improved++;
      }
    }
    sigma = Math.min(0.4, Math.max(0.02, sigma * (improved / LAMBDA > 0.2 ? 1.4 : 0.8)));
  }
  // re-check on a different seed so the reported fit isn't overfit to one draw
  const check = evaluate(best, skill, mobility, real, 99);
  out[band] = {
    skill: { ...skill, accuracy: +best.accuracy.toFixed(3) },
    params: Object.fromEntries(Object.entries(best.params).map(([k, v]) => [k, typeof v === "number" ? +v.toFixed(3) : v])) as unknown as SimParams,
    mobility,
    loss: +check.loss.toFixed(5),
    fit: check.fit,
  };
  const { escapeOdds: _odds, ...shown } = out[band].params;
  void _odds;
  console.log(`${band}: loss ${check.loss.toFixed(4)} in ${((Date.now() - t0) / 1000).toFixed(0)}s`, out[band].skill.accuracy, shown);
  for (const [k, f] of Object.entries(check.fit))
    console.log(
      `   ${k.padEnd(4)} dur ${f.real.duration ?? "-"} vs ${f.sim.duration?.toFixed(0)} | low ${f.real.lowRate?.toFixed(2)} vs ${f.sim.lowRate?.toFixed(2)} | death ${f.real.death.toFixed(2)} vs ${f.sim.death.toFixed(2)} | low->alive ${f.real.escape?.toFixed(2)} vs ${f.sim.escape?.toFixed(2)} | wipe ${f.real.wipe.toFixed(2)} vs ${f.sim.wipe.toFixed(2)} | t-death ${f.real.timeToDeath} vs ${f.sim.timeToDeath?.toFixed(1)}`,
    );
}

// parallel runs (one band each) write partial files; the last one merges them
const partial = new URL(`calibration.sim.${BANDS.join("-")}.json`, DATA);
writeFileSync(partial, JSON.stringify(Object.fromEntries(BANDS.filter((b) => out[b]).map((b) => [b, out[b]]))));
if (!process.env.NO_MERGE) {
  const { readdirSync, unlinkSync } = await import("node:fs");
  const fresh: Calibration = JSON.parse(readFileSync(new URL("calibration.json", DATA), "utf8"));
  fresh.sim ??= {};
  for (const f of readdirSync(DATA).filter((f) => f.startsWith("calibration.sim."))) {
    Object.assign(fresh.sim, JSON.parse(readFileSync(new URL(f, DATA), "utf8")));
    unlinkSync(new URL(f, DATA));
  }
  writeFileSync(new URL("calibration.json", DATA), JSON.stringify(fresh));
  console.log("merged into calibration.json .sim:", Object.keys(fresh.sim).join(", "));
}
