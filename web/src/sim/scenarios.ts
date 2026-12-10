// Scenario definitions and the Monte Carlo runner that aggregates many fights.
import { isBrawlItem, type Build, type GameData, type Item } from "@/data/types";
import { makeKit, type Kit } from "./effects";
import { DEFAULT_PARAMS, DEFAULT_SKILL, simulateFight, type FighterSpec, type FightResult, type SimParams, type Skill } from "./engine";
import { makeLoadout, type LoadoutOverrides } from "./loadout";
import type { Objective } from "./objectives";
import { Rng } from "./rng";

export interface Scenario {
  id: string;
  name: string;
  blurb: string;
  /** teammates besides you */
  allies: number;
  enemies: number;
  maxTime: number;
  distance: [number, number];
  aoeSpread: number;
}

export const SCENARIOS: Scenario[] = [
  { id: "duel", name: "1v1 Duel", blurb: "You against one random enemy hero on its popular build.", allies: 0, enemies: 1, maxTime: 60, distance: [8, 30], aoeSpread: 0 },
  { id: "1v2", name: "1v2 Outnumbered", blurb: "Caught by two. Can you trade a kill, or at least stall?", allies: 0, enemies: 2, maxTime: 60, distance: [8, 25], aoeSpread: 0.4 },
  { id: "1v3", name: "1v3 Gank", blurb: "Three-man gank. Mostly a test of how long you stay alive.", allies: 0, enemies: 3, maxTime: 60, distance: [8, 22], aoeSpread: 0.4 },
  { id: "2v1", name: "2v1 Advantage", blurb: "You and a random ally collapse on one enemy.", allies: 1, enemies: 1, maxTime: 60, distance: [8, 25], aoeSpread: 0.4 },
  { id: "2v2", name: "2v2 Skirmish", blurb: "Lane-style skirmish with a random ally.", allies: 1, enemies: 2, maxTime: 60, distance: [10, 28], aoeSpread: 0.35 },
  { id: "6v6", name: "6v6 Teamfight", blurb: "Full teamfight with five random allies against six enemies.", allies: 5, enemies: 6, maxTime: 75, distance: [10, 30], aoeSpread: 0.3 },
];

/** real-data situation key ("1v2", "6v6"...) for a scenario */
export function situationOf(scenarioId: string) {
  return scenarioId === "duel" ? "1v1" : scenarioId;
}

export interface RunConfig {
  build: Build;
  souls: number;
  /** enemy net worth relative to yours (1 = even) */
  enemySoulRatio: number;
  iterations: number;
  seed: number;
  scenarios: string[];
  skill: Skill;
  othersSkill: Skill;
  /** also run the same fights with this build (e.g. the hero's popular build) */
  compare?: Build;
  /** behaviour knobs fitted to real matches for the chosen rank band */
  params?: SimParams;
  /** hero id -> mobility (1 = average) from real escape rates */
  mobility?: Record<string, number>;
  /** calibration only: "you" is a random hero/build every fight */
  randomYou?: boolean;
  /** "Custom" mode: your exact items / ability ranks instead of buying the build in order */
  overrides?: LoadoutOverrides;
  /**
   * Match review: allies and enemies come from a real match (their exact loadouts at that moment)
   * instead of random heroes on community builds. Each fight samples as many as the scenario needs.
   */
  lineup?: { allies: LineupFighter[]; enemies: LineupFighter[] };
}

export interface LineupFighter {
  /** unique per player + moment, for the kit cache */
  key: string;
  build: Build;
  souls: number;
  overrides?: LoadoutOverrides;
}

export interface Matchup {
  heroId: number;
  fights: number;
  wins: number;
}

export interface ScenarioStats {
  scenario: string;
  fights: number;
  /** enemy team wiped */
  win: number;
  /** your team wiped */
  loss: number;
  /** nobody wiped: someone got away, or time ran out */
  draw: number;
  /** of those, fights where your team had more HP left */
  drawAhead: number;
  /** you survived (stayed alive or got away) */
  survive: number;
  /** you got away by running */
  escaped: number;
  /** you dropped below 35% HP */
  wentLow: number;
  /** ...and lived (the real-data "escape" metric) */
  lowSurvived: number;
  kills: number;
  assists: number;
  deaths: number;
  bulletDamage: number;
  spiritDamage: number;
  damageTaken: number;
  healing: number;
  /** seconds alive, averaged over fights you died in (how long you stalled) */
  timeToDeath: number | null;
  avgDuration: number;
  /** fraction of your team's damage that you dealt */
  damageShare: number;
  /** death-time histogram, 2s buckets up to maxTime */
  deathHist: number[];
  matchups: Matchup[];
}

export interface RunResult {
  config: RunConfig;
  results: ScenarioStats[];
  compare?: ScenarioStats[];
  elapsedMs: number;
}

export class Simulator {
  private kits = new Map<string, Kit>();
  private itemsById: Map<number, Item>;
  private rosters: Build[];

  constructor(private data: GameData) {
    this.itemsById = new Map(data.items.map((i) => [i.id, i]));
    // opponents and allies play normal matches: never give them Street Brawl-only items
    const brawl = new Set(data.items.filter(isBrawlItem).map((i) => i.id));
    this.rosters = data.heroes.flatMap((h) =>
      (data.communityBuilds[h.id] || []).map((b) => ({ name: b.name, heroId: h.id, items: b.items.filter((id) => !brawl.has(id)), abilityOrder: b.abilityOrder, imbues: b.imbues, sourceBuildId: b.id })),
    );
  }

  kit(build: Build, souls: number, cacheKey?: string, overrides?: LoadoutOverrides): Kit {
    const key = cacheKey ? `${cacheKey}@${Math.round(souls)}` : undefined;
    if (key && this.kits.has(key)) return this.kits.get(key)!;
    const kit = makeKit(makeLoadout(this.data, this.itemsById, build, souls, overrides));
    if (key) this.kits.set(key, kit);
    return kit;
  }

  /** random hero+build not already on `taken` heroes */
  private randomOpponent(rng: Rng, taken: Set<number>): Build {
    const pool = this.rosters.filter((b) => !taken.has(b.heroId));
    const b = rng.pick(pool.length ? pool : this.rosters);
    taken.add(b.heroId);
    return b;
  }

  runScenario(sc: Scenario, cfg: RunConfig, build: Build, onFight?: () => void, onResult?: (r: FightResult) => void): ScenarioStats {
    const mob = (heroId: number) => cfg.mobility?.[heroId] ?? 1;
    // overrides apply to the build being tested, not to the comparison build
    const userKit = cfg.randomYou ? null : this.kit(build, cfg.souls, undefined, build === cfg.build ? cfg.overrides : undefined);
    const stats: ScenarioStats = {
      scenario: sc.id, fights: 0, win: 0, loss: 0, draw: 0, drawAhead: 0, survive: 0, escaped: 0, wentLow: 0, lowSurvived: 0, kills: 0, assists: 0, deaths: 0,
      bulletDamage: 0, spiritDamage: 0, damageTaken: 0, healing: 0, timeToDeath: null, avgDuration: 0, damageShare: 0,
      deathHist: Array(Math.ceil(sc.maxTime / 2)).fill(0), matchups: [],
    };
    const matchups = new Map<number, Matchup>();
    let deathTimeSum = 0;
    let shareSum = 0;
    for (let i = 0; i < cfg.iterations; i++) {
      // same rng stream per scenario + iteration -> compare runs face identical opponents
      const frng = new Rng(cfg.seed ^ hash(sc.id) ^ Math.imul(i + 1, 2654435761));
      const blueHeroes = new Set<number>();
      const redHeroes = new Set<number>();
      const yourBuild = cfg.randomYou ? this.randomOpponent(frng, blueHeroes) : build;
      blueHeroes.add(yourBuild.heroId);
      const you = userKit ?? this.kit(yourBuild, cfg.souls, `b${yourBuild.sourceBuildId}`);
      const specs: FighterSpec[] = [{ kit: you, team: 0, skill: cfg.skill, label: "you", focus: true, mobility: mob(yourBuild.heroId) }];
      if (cfg.lineup) {
        const add = (f: LineupFighter, team: 0 | 1, label: string) =>
          specs.push({ kit: this.kit(f.build, f.souls, f.key, f.overrides), team, skill: cfg.othersSkill, label, mobility: mob(f.build.heroId) });
        sample(frng, cfg.lineup.allies, sc.allies).forEach((f, a) => add(f, 0, `ally${a}`));
        sample(frng, cfg.lineup.enemies, sc.enemies).forEach((f, e) => add(f, 1, `enemy${e}`));
      } else {
        for (let a = 0; a < sc.allies; a++) {
          const b = this.randomOpponent(frng, blueHeroes);
          specs.push({ kit: this.kit(b, cfg.souls, `b${b.sourceBuildId}`), team: 0, skill: cfg.othersSkill, label: `ally${a}`, mobility: mob(b.heroId) });
        }
        for (let e = 0; e < sc.enemies; e++) {
          const b = this.randomOpponent(frng, redHeroes);
          specs.push({ kit: this.kit(b, cfg.souls * cfg.enemySoulRatio, `b${b.sourceBuildId}`), team: 1, skill: cfg.othersSkill, label: `enemy${e}`, mobility: mob(b.heroId) });
        }
      }
      const r: FightResult = simulateFight(specs, { distance: sc.distance, maxTime: sc.maxTime, aoeSpread: sc.aoeSpread, params: cfg.params ?? DEFAULT_PARAMS }, frng);
      const me = r.fighters[0];
      stats.fights++;
      if (r.wiped === 1) stats.win++;
      else if (r.wiped === 0) stats.loss++;
      else {
        stats.draw++;
        if (r.ahead === 0) stats.drawAhead++;
      }
      if (me.escaped) stats.escaped++;
      if (me.wentLow) {
        stats.wentLow++;
        if (me.alive) stats.lowSurvived++;
      }
      if (me.alive) stats.survive++;
      else {
        stats.deaths++;
        deathTimeSum += me.deathTime!;
        stats.deathHist[Math.min(stats.deathHist.length - 1, Math.floor(me.deathTime! / 2))]++;
      }
      stats.kills += me.kills;
      stats.assists += me.assists;
      stats.bulletDamage += me.bulletDamage;
      stats.spiritDamage += me.spiritDamage;
      stats.damageTaken += me.damageTaken;
      stats.healing += me.healing;
      stats.avgDuration += r.duration;
      const teamDmg = r.fighters.filter((f) => f.team === 0).reduce((s, f) => s + f.bulletDamage + f.spiritDamage, 0);
      shareSum += teamDmg > 0 ? (me.bulletDamage + me.spiritDamage) / teamDmg : 0;
      if (sc.enemies === 1 && sc.allies === 0) {
        const id = r.fighters[1].heroId;
        const m = matchups.get(id) ?? { heroId: id, fights: 0, wins: 0 };
        m.fights++;
        if (r.wiped === 1) m.wins++;
        else if (r.wiped === null && r.ahead === 0) m.wins += 0.5;
        matchups.set(id, m);
      }
      onFight?.();
      onResult?.(r);
    }
    const n = Math.max(1, stats.fights);
    for (const k of ["kills", "assists", "bulletDamage", "spiritDamage", "damageTaken", "healing", "avgDuration"] as const) stats[k] /= n;
    stats.timeToDeath = stats.deaths ? deathTimeSum / stats.deaths : null;
    stats.damageShare = shareSum / n;
    stats.matchups = [...matchups.values()].sort((a, b) => b.wins / b.fights - a.wins / a.fights);
    return stats;
  }

  /**
   * Weighted per-fight scores of an objective for "you". The same seed gives the same opponents
   * and the same random stream, so two builds can be compared fight by fight (paired).
   */
  scores(cfg: RunConfig, objective: Objective): { values: number[]; weights: number[] } {
    const values: number[] = [];
    const weights: number[] = [];
    for (const sc of SCENARIOS) {
      const w = objective.scenarios[sc.id];
      if (!w) continue;
      this.runScenario(sc, cfg, cfg.build, undefined, (r) => {
        values.push(objective.score(r.fighters[0], r));
        weights.push(w);
      });
    }
    return { values, weights };
  }

  run(cfg: RunConfig, onProgress?: (done: number, total: number) => void): RunResult {
    const start = performance.now();
    const scenarios = SCENARIOS.filter((s) => cfg.scenarios.includes(s.id));
    const total = scenarios.length * cfg.iterations * (cfg.compare ? 2 : 1);
    let done = 0;
    const tick = () => {
      done++;
      if (done % 25 === 0 || done === total) onProgress?.(done, total);
    };
    const results = scenarios.map((s) => this.runScenario(s, cfg, cfg.build, tick));
    const compare = cfg.compare ? scenarios.map((s) => this.runScenario(s, cfg, cfg.compare!, tick)) : undefined;
    return { config: cfg, results, compare, elapsedMs: performance.now() - start };
  }
}

/** n distinct random members (all of them if there aren't enough) */
function sample<T>(rng: Rng, xs: T[], n: number): T[] {
  const pool = [...xs];
  const out: T[] = [];
  while (out.length < n && pool.length) out.push(pool.splice(Math.floor(rng.next() * pool.length), 1)[0]);
  return out;
}

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export const DEFAULT_CONFIG: Omit<RunConfig, "build"> = {
  souls: 20000,
  enemySoulRatio: 1,
  iterations: 300,
  seed: 1,
  scenarios: SCENARIOS.map((s) => s.id),
  skill: DEFAULT_SKILL,
  othersSkill: DEFAULT_SKILL,
};
