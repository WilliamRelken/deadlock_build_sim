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
const FIGHTS = Number(process.env.FIGHTS ?? 100);
const SAMPLES = Number(process.env.SAMPLES ?? 70);
const REFINE = Number(process.env.REFINE ?? 50);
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
  fleeTime: [0.5, 10],
  fleeDamage: [0.1, 0.9],
  teamRetreat: [0, 0.9],
  outnumberedFear: [0, 1.5],
  groupPressure: [0, 1.5],
  chase: [0, 2],
} as const;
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
    const w = Math.sqrt(r.n);
    wsum += w;
    let l = (m.death - r.death!) ** 2 + 0.5 * (m.wipe - r.wipe!) ** 2;
    // a metric the simulation can't produce (nobody ever got low / died) counts as a big miss
    if (r.escape !== null) l += m.escape !== null ? (m.escape - r.escape) ** 2 : 0.25;
    // real time-to-death is measured from the start of the whole (often merged) engagement, so only
    // compare it for small fights where that's close to the simulated fight start
    const small = SCENARIOS.find((x) => x.id === s.scenario)!.enemies + SCENARIOS.find((x) => x.id === s.scenario)!.allies <= 3;
    if (small && r.timeToDeath !== null) l += m.timeToDeath !== null ? 0.5 * ((m.timeToDeath - r.timeToDeath) / 15) ** 2 : 0.5;
    loss += w * l;
    fit[s.scenario] = { real: { death: r.death!, escape: r.escape, wipe: r.wipe!, timeToDeath: r.timeToDeath, n: r.n }, sim: m };
  }
  return { loss: loss / wsum, fit };
}

function simMetrics(s: ScenarioStats) {
  return {
    death: s.deaths / s.fights,
    escape: s.wentLow ? s.lowSurvived / s.wentLow : null,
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
  const rng = new Rng(1234);
  const t0 = Date.now();

  // random search, then coordinate refinement around the best point
  let best: Point = { accuracy: DEFAULT_SKILL.accuracy, params: { ...DEFAULT_PARAMS } };
  let bestEval = evaluate(best, skill, mobility, real, 7);
  for (let i = 0; i < SAMPLES; i++) {
    let p: Point = best;
    for (const k of Object.keys(BOUNDS) as Key[]) p = set(p, k, rng.range(BOUNDS[k][0], BOUNDS[k][1]));
    const e = evaluate(p, skill, mobility, real, 7);
    if (e.loss < bestEval.loss) {
      best = p;
      bestEval = e;
    }
  }
  let step = 0.25;
  for (let i = 0; i < REFINE; i++) {
    const keys = Object.keys(BOUNDS) as Key[];
    const k = keys[i % keys.length];
    const span = BOUNDS[k][1] - BOUNDS[k][0];
    for (const dir of [1, -1]) {
      const p = set(best, k, get(best, k) + dir * step * span);
      const e = evaluate(p, skill, mobility, real, 7);
      if (e.loss < bestEval.loss) {
        best = p;
        bestEval = e;
        break;
      }
    }
    if (i % keys.length === keys.length - 1) step *= 0.6;
  }
  // re-check on a different seed so the reported fit isn't overfit to one draw
  const check = evaluate(best, skill, mobility, real, 99);
  out[band] = {
    skill: { ...skill, accuracy: +best.accuracy.toFixed(3) },
    params: Object.fromEntries(Object.entries(best.params).map(([k, v]) => [k, +v.toFixed(3)])) as unknown as SimParams,
    mobility,
    loss: +check.loss.toFixed(5),
    fit: check.fit,
  };
  console.log(`${band}: loss ${check.loss.toFixed(4)} in ${((Date.now() - t0) / 1000).toFixed(0)}s`, out[band].skill.accuracy, out[band].params);
  for (const [k, f] of Object.entries(check.fit))
    console.log(
      `   ${k.padEnd(4)} death ${f.real.death.toFixed(2)} vs ${f.sim.death.toFixed(2)} | low->alive ${f.real.escape?.toFixed(2)} vs ${f.sim.escape?.toFixed(2)} | wipe ${f.real.wipe.toFixed(2)} vs ${f.sim.wipe.toFixed(2)} | t-death ${f.real.timeToDeath} vs ${f.sim.timeToDeath?.toFixed(1)}`,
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
