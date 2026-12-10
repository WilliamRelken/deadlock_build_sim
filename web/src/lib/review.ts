// Match review: how well did each player build, and what would have helped?
//
// For every player at a few moments (10/20/30 min, end) their exact loadout is
// simulated against *this match's* enemy team (everyone's real items and
// ability ranks at that moment) and compared - same fights, same souls, same
// ability ranks - with the typical loadout real players buy on that hero.
// Alongside: real item win-rate deltas, souls left unspent, damage taken by
// type vs resists bought, and anti-heal.
import type { Build, GameData, Item } from "@/data/types";
import type { SimParams, Skill } from "@/sim/engine";
import { buyItems, itemStats } from "@/sim/loadout";
import { OBJECTIVES, type ObjectiveId } from "@/sim/objectives";
import type { LineupFighter, RunConfig } from "@/sim/scenarios";
import { typicalBuild } from "./itemStats";
import { buildAt, fmtTime, stateAt, unspentSeries, type Match, type MatchPlayer, type MomentState } from "./match";
import { paired, Pool, realItems, type ItemStatsFile, type RealItem } from "./optimizer";

export interface ReviewInput {
  data: GameData;
  stats: ItemStatsFile | null;
  match: Match;
  band: string;
  skill: Skill;
  othersSkill: Skill;
  params?: SimParams;
  mobility?: Record<string, number>;
  objective?: ObjectiveId;
  /** fights per scenario per comparison */
  fights?: number;
  /** players to review first (e.g. your team) */
  first?: number[];
  onPlayer?: (r: PlayerReview) => void;
  onProgress?: (done: number, total: number) => void;
}

export interface Checkpoint {
  time: number;
  label: string;
  state: MomentState;
  typical: Item[];
  /** objective (net kills/fight by default) of their loadout minus the typical one, same fights */
  sim: number;
  simSe: number;
  /** average real win-rate delta per owned item minus the typical loadout's */
  real: number;
}

export type Severity = "high" | "medium" | "low" | "good";

export interface Insight {
  severity: Severity;
  title: string;
  detail: string;
  items?: Item[];
}

export interface PlayerReview {
  player: MatchPlayer;
  heroName: string;
  checkpoints: Checkpoint[];
  sim: number;
  simSe: number;
  real: number;
  avgUnspent: number;
  unspent: { t: number; unspent: number; souls: number }[];
  /** 0-100 relative to the lobby (set once everyone is reviewed) */
  score?: number;
  insights: Insight[];
}

export interface TeamNotes {
  team: number;
  insights: Insight[];
}

export function checkpointTimes(duration: number) {
  const ts = [600, 1200, 1800].filter((t) => t < duration - 120);
  ts.push(Math.max(60, duration - 5));
  return ts;
}

export function lineupAt(match: Match, me: MatchPlayer, t: number, data: GameData, heroName: (id: number) => string) {
  const fighter = (p: MatchPlayer): LineupFighter => {
    const s = stateAt(p, t, data);
    return { key: `m${match.id}s${p.slot}t${t}`, build: buildAt(p, s, heroName(p.heroId)), souls: s.souls, overrides: { owned: s.owned, ranks: s.ranks } };
  };
  const known = (p: MatchPlayer) => data.heroes.some((h) => h.id === p.heroId);
  return {
    allies: match.players.filter((p) => p.team === me.team && p !== me && known(p)).map(fighter),
    enemies: match.players.filter((p) => p.team !== me.team && known(p)).map(fighter),
  };
}

const SEED = 4242;

function cfg(input: ReviewInput, build: Build, souls: number, overrides: RunConfig["overrides"], lineup: RunConfig["lineup"]): RunConfig {
  const objective = input.objective ?? "balanced";
  return {
    build,
    souls,
    enemySoulRatio: 1,
    iterations: input.fights ?? 60,
    seed: SEED,
    scenarios: Object.keys(OBJECTIVES[objective].scenarios),
    skill: input.skill,
    othersSkill: input.othersSkill,
    params: input.params,
    mobility: input.mobility,
    overrides,
    lineup,
  };
}

/** resist from items alone (what the player chose to buy) */
function itemResist(items: Item[]) {
  const st = (rs: number[]) => 1 - rs.reduce((a, r) => a * (1 - r), 1);
  const { acc } = itemStats(items);
  return { bullet: st(acc.resist.bullet), spirit: st(acc.resist.spirit) };
}

function resistItems(data: GameData, prop: string, real: Map<number, RealItem>) {
  return data.items
    .filter((i) => i.tier <= 3 && Object.values(i.props).some((p) => p.p === prop && !p.c && !p.i && p.v >= 8))
    .sort((a, b) => (real.get(b.id)?.delta ?? -1) - (real.get(a.id)?.delta ?? -1))
    .slice(0, 3);
}

const ANTI_HEAL = new Set(["upgrade_healbane", "upgrade_toxic_bullets", "upgrade_rupture", "upgrade_spirit_burn", "upgrade_inhibitor", "upgrade_banshee_slugs"]);

export async function reviewMatch(input: ReviewInput): Promise<{ players: PlayerReview[]; teams: TeamNotes[] }> {
  const { data, match } = input;
  const itemsById = new Map(data.items.map((i) => [i.id, i]));
  const heroName = (id: number) => data.heroes.find((h) => h.id === id)?.name ?? `Hero ${id}`;
  const times = checkpointTimes(match.duration);
  // heroes missing from the game data (just released) can't be simulated
  const order = match.players.filter((p) => data.heroes.some((h) => h.id === p.heroId)).sort((a, b) => Number(input.first?.includes(b.slot) ?? 0) - Number(input.first?.includes(a.slot) ?? 0));
  const pool = new Pool(data);
  const total = order.length * times.length * 2;
  let done = 0;
  const tick = () => input.onProgress?.(++done, total);
  const reviews: PlayerReview[] = [];
  try {
    await Promise.all(
      order.map(async (p) => {
        const real = realItems(input.stats, input.band, p.heroId);
        // average real win-rate delta per item (a sum over items would read like a win-rate change, which it isn't)
        const rv = (ids: Item[]) => (ids.length ? ids.reduce((s, i) => s + (real.get(i.id)?.delta ?? 0), 0) / ids.length : 0);
        const typ = (input.stats && typicalBuild(data, input.stats, input.band, p.heroId)) || fallbackBuild(data, p.heroId);
        const checkpoints = await Promise.all(
          times.map(async (t, ti) => {
            const s = stateAt(p, t, data);
            const lineup = lineupAt(match, p, t, data, heroName);
            const typItems = typ ? buyItems(typ, s.souls, itemsById) : [];
            const [mine, theirs] = await Promise.all([
              pool.scores(cfg(input, buildAt(p, s, heroName(p.heroId)), s.souls, { owned: s.owned, ranks: s.ranks }, lineup), input.objective ?? "balanced").finally(tick),
              typ
                ? pool.scores(cfg(input, { ...typ, imbues: {} }, s.souls, { ranks: s.ranks }, lineup), input.objective ?? "balanced").finally(tick)
                : Promise.resolve(null).finally(tick),
            ]);
            const d = theirs ? paired(theirs, mine) : { mean: 0, se: 0 };
            return {
              time: t,
              label: ti === times.length - 1 ? `End (${fmtTime(t)})` : fmtTime(t),
              state: s,
              typical: typItems,
              sim: d.mean,
              simSe: d.se,
              real: rv(s.items) - rv(typItems),
            } satisfies Checkpoint;
          }),
        );
        const series = unspentSeries(p, match.duration);
        const n = checkpoints.length;
        const r: PlayerReview = {
          player: p,
          heroName: heroName(p.heroId),
          checkpoints,
          sim: checkpoints.reduce((s, c) => s + c.sim, 0) / n,
          simSe: Math.sqrt(checkpoints.reduce((s, c) => s + c.simSe ** 2, 0)) / n,
          real: checkpoints.reduce((s, c) => s + c.real, 0) / n,
          avgUnspent: series.avg,
          unspent: series.pts,
          insights: [],
        };
        r.insights = playerInsights(input, r, real);
        reviews.push(r);
        input.onPlayer?.(r);
      }),
    );
  } finally {
    pool.terminate();
  }
  scoreLobby(reviews);
  for (const r of reviews) r.insights = playerInsights(input, r, realItems(input.stats, input.band, r.player.heroId), reviews);
  return { players: reviews, teams: [0, 1].map((team) => ({ team, insights: teamInsights(input, team, reviews) })) };
}

function fallbackBuild(data: GameData, heroId: number): Build | null {
  const cb = data.communityBuilds[heroId]?.[0];
  return cb ? { name: cb.name, heroId, items: cb.items, abilityOrder: [], imbues: {} } : null;
}

const zs = (xs: number[]) => {
  const m = xs.reduce((s, x) => s + x, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, xs.length - 1)) || 1;
  return xs.map((x) => (x - m) / sd);
};

/** build score relative to the lobby: simulated value, real item value, souls left unspent */
export function scoreLobby(reviews: PlayerReview[]) {
  if (reviews.length < 2) return;
  const a = zs(reviews.map((r) => r.sim));
  const b = zs(reviews.map((r) => r.real));
  const c = zs(reviews.map((r) => r.avgUnspent));
  reviews.forEach((r, i) => (r.score = Math.round(Math.max(0, Math.min(100, 50 + 15 * (0.5 * a[i] + 0.3 * b[i] - 0.2 * c[i]))))));
}

const k = (x: number) => `${(x / 1000).toFixed(1)}k`;
const pp = (x: number) => `${x > 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(1)} pp`;
const nk = (x: number) => `${x > 0 ? "+" : "−"}${Math.abs(x).toFixed(2)}`;

export function playerInsights(input: ReviewInput, r: PlayerReview, real: Map<number, RealItem>, lobby?: PlayerReview[]): Insight[] {
  const { data, match } = input;
  const p = r.player;
  const out: Insight[] = [];
  const end = r.checkpoints.at(-1)!;
  const itemsById = new Map(data.items.map((i) => [i.id, i]));

  // 1) souls not turned into items (saving up for a big item is normal, so compare with the lobby)
  if (lobby) {
    const sorted = lobby.map((x) => x.avgUnspent).sort((x, y) => x - y);
    const median = sorted[Math.floor(sorted.length / 2)];
    if (r.avgUnspent >= 3000 && r.avgUnspent >= 1.25 * median) {
      const late = r.checkpoints.filter((c) => c.time >= 900);
      const full = late.some((c) => c.state.items.length >= 9);
      const cheap = [...end.state.items].sort((a, b) => a.cost - b.cost).filter((i) => i.cost <= 1600).slice(0, 3);
      out.push({
        severity: r.avgUnspent >= 1.6 * median ? "high" : "medium",
        title: `Banked ${k(r.avgUnspent)} souls on average (lobby median ${k(median)})`,
        detail:
          full && cheap.length
            ? `Your slots were filling up, but you still had cheap items: sell or upgrade ${cheap.map((i) => i.name).join(", ")} into bigger ones instead of sitting on souls.`
            : "Unspent souls do nothing in a fight: buy a component on the way to the next big item.",
        items: full ? cheap : undefined,
      });
    }
  }
  const richDeaths = p.deathList.filter((d) => d.unspent >= 3200);
  if (richDeaths.length >= 2)
    out.push({
      severity: richDeaths.length >= 4 ? "medium" : "low",
      title: `Died ${richDeaths.length}× holding a tier-3 item's worth of souls`,
      detail: `${richDeaths.slice(0, 4).map((d) => `${fmtTime(d.time)} with ~${k(d.unspent)}`).join(", ")}. Spending before a fight puts those souls to work (estimates: net worth is sampled every few minutes).`,
    });

  // 2) items vs the typical loadout, against this enemy team (one note for the whole match)
  const sig = (c: Checkpoint) => Math.abs(c.sim) > 2 * c.simSe && Math.abs(c.sim) >= 0.05;
  const worse = r.checkpoints.filter((c) => sig(c) && c.sim < 0);
  const better = r.checkpoints.filter((c) => sig(c) && c.sim > 0);
  if (worse.length) {
    const worst = worse.reduce((x, y) => (y.sim < x.sim ? y : x));
    const last = worse.at(-1)!;
    const owned = last.state.items;
    // typical items they skipped (not counting components of something they own), most expensive first
    const missing = last.typical
      .filter((i) => !owned.some((o) => o.id === i.id || o.components.includes(i.id)))
      .sort((x, y) => y.cost - x.cost)
      .slice(0, 5);
    out.push({
      severity: worst.sim <= -0.15 || worse.length >= 3 ? "high" : "medium",
      title: `Items weaker than the typical ${r.heroName} loadout at ${worse.map((c) => c.label.replace(/ \(.*\)/, "")).join(", ")}`,
      detail: `Against this enemy team, at the same souls and ability ranks: ${worse.map((c) => `${c.label} ${nk(c.sim)}`).join(", ")} net kills per fight. ${missing.length ? `By ${last.label.toLowerCase()} you were missing these common ${r.heroName} items:` : "The difference is in the mix of items rather than any one missing item."}`,
      items: missing,
    });
  }
  if (better.length)
    out.push({
      severity: "good",
      title: `Items stronger than typical at ${better.map((c) => c.label.replace(/ \(.*\)/, "")).join(", ")}`,
      detail: `${better.map((c) => `${c.label} ${nk(c.sim)}`).join(", ")} net kills per fight compared with the typical ${r.heroName} loadout, against this enemy team.`,
    });

  // 3) damage taken by type vs resist bought
  const tot = p.taken.bullet + p.taken.spirit + p.taken.melee;
  if (tot > 3000) {
    const res = itemResist(end.state.items);
    const spiritShare = p.taken.spirit / tot;
    const bulletShare = (p.taken.bullet + p.taken.melee) / tot;
    if (spiritShare >= 0.55 && res.spirit < 0.12)
      out.push({
        severity: spiritShare >= 0.7 ? "high" : "medium",
        title: `${Math.round(spiritShare * 100)}% of your damage taken was spirit`,
        detail: `Your items gave ${Math.round(res.spirit * 100)}% spirit resist by the end. Spirit resist would have paid off against this team.`,
        items: resistItems(data, "MODIFIER_VALUE_TECH_RESIST", real),
      });
    else if (bulletShare >= 0.6 && res.bullet < 0.12)
      out.push({
        severity: bulletShare >= 0.75 ? "high" : "medium",
        title: `${Math.round(bulletShare * 100)}% of your damage taken was bullet/melee`,
        detail: `Your items gave ${Math.round(res.bullet * 100)}% bullet resist by the end. Bullet resist would have paid off against this team.`,
        items: resistItems(data, "MODIFIER_VALUE_BULLET_ARMOR_DAMAGE_RESIST", real),
      });
  }

  // 4) items that lose on this hero (real data, same net worth)
  const held = new Set(end.state.items.map((i) => i.id));
  const weak = [...held]
    .map((id) => ({ it: itemsById.get(id)!, r: real.get(id) }))
    .filter((x) => x.it && x.r && x.r.delta <= -0.02 && x.r.matches >= 200)
    .sort((a, b) => a.r!.delta - b.r!.delta);
  if (weak.length)
    out.push({
      severity: weak[0].r!.delta <= -0.04 ? "medium" : "low",
      title: `${weak.length === 1 ? weak[0].it.name + " tends" : weak.length + " items tend"} to lose on ${r.heroName}`,
      detail: weak.map((x) => `${x.it.name} ${pp(x.r!.delta)} win rate (${Math.round(x.r!.pickRate * 100)}% buy it)`).join("; ") + ". Compared with players on this hero at the same final net worth.",
      items: weak.map((x) => x.it),
    });

  // 5) anti-heal against a healing-heavy enemy team
  const enemies = match.players.filter((o) => o.team !== p.team);
  const enemyHeal = enemies.reduce((s, o) => s + o.healing, 0);
  const dealtToThem = enemies.reduce((s, o) => s + o.taken.bullet + o.taken.spirit + o.taken.melee, 0);
  const hasAnti = end.state.items.some((i) => ANTI_HEAL.has(i.className));
  if (dealtToThem > 0 && enemyHeal / dealtToThem >= 0.3 && !hasAnti) {
    const teamAnti = match.players.filter((o) => o.team === p.team && stateAt(o, match.duration - 5, data).items.some((i) => ANTI_HEAL.has(i.className))).length;
    out.push({
      severity: teamAnti === 0 ? "medium" : "low",
      title: "No anti-heal against a healing team",
      detail: `The enemy team healed ${k(enemyHeal)}, ${Math.round((enemyHeal / dealtToThem) * 100)}% of the damage your team dealt them. ${teamAnti === 0 ? "Nobody on your team" : `${teamAnti} teammate${teamAnti > 1 ? "s" : ""}`} bought anti-heal.`,
      items: data.items.filter((i) => ANTI_HEAL.has(i.className) && i.tier <= 3).sort((a, b) => (real.get(b.id)?.delta ?? -1) - (real.get(a.id)?.delta ?? -1)),
    });
  }

  // 6) deaths outnumbered: positioning more than build
  const outnumbered = p.deathList.filter((d) => d.enemiesNear >= d.alliesNear + 2);
  if (match.hasPaths && p.deathList.length >= 3 && outnumbered.length / p.deathList.length >= 0.5)
    out.push({
      severity: "low",
      title: `${outnumbered.length} of ${p.deathList.length} deaths were outnumbered`,
      detail: `Two or more extra enemies within 30 m when you died. Items help less here than positioning; an escape item or more health buys time for help to arrive.`,
    });

  const rank: Record<Severity, number> = { high: 0, medium: 1, low: 2, good: 3 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

function teamInsights(input: ReviewInput, team: number, reviews: PlayerReview[]): Insight[] {
  const mine = reviews.filter((r) => r.player.team === team);
  const theirs = reviews.filter((r) => r.player.team !== team);
  if (!mine.length) return [];
  const out: Insight[] = [];
  const avg = (rs: PlayerReview[], f: (r: PlayerReview) => number) => rs.reduce((s, r) => s + f(r), 0) / Math.max(1, rs.length);
  const simGap = avg(mine, (r) => r.sim) - avg(theirs, (r) => r.sim);
  out.push({
    severity: simGap < -0.05 ? "medium" : simGap > 0.05 ? "good" : "low",
    title: `Builds vs typical: ${nk(avg(mine, (r) => r.sim))} (enemy team ${nk(avg(theirs, (r) => r.sim))})`,
    detail: "Average simulated net kills per fight of each player's items compared with the typical loadout for their hero at the same souls.",
  });
  // what the enemy hit you with
  const taken = mine.reduce((s, r) => ({ bullet: s.bullet + r.player.taken.bullet + r.player.taken.melee, spirit: s.spirit + r.player.taken.spirit }), { bullet: 0, spirit: 0 });
  const tot = taken.bullet + taken.spirit;
  if (tot > 0) {
    const sp = taken.spirit / tot;
    const avgRes = avg(mine, (r) => itemResist(r.checkpoints.at(-1)!.state.items)[sp >= 0.5 ? "spirit" : "bullet"]);
    out.push({
      severity: (sp >= 0.6 || sp <= 0.4) && avgRes < 0.1 ? "medium" : "low",
      title: `Enemy damage was ${Math.round(sp * 100)}% spirit, ${Math.round((1 - sp) * 100)}% bullet/melee`,
      detail: `Your team's items averaged ${Math.round(avgRes * 100)}% ${sp >= 0.5 ? "spirit" : "bullet"} resist by the end.`,
    });
  }
  const enemyHeal = theirs.reduce((s, r) => s + r.player.healing, 0);
  const prevented = mine.reduce((s, r) => s + r.player.healPrevented, 0);
  if (enemyHeal > 0)
    out.push({
      severity: prevented < 0.05 * enemyHeal && enemyHeal > 20000 ? "medium" : "low",
      title: `Enemy healing ${k(enemyHeal)}, you prevented ${k(prevented)}`,
      detail: "Healing done by the enemy team and how much of it your team's anti-heal stopped.",
    });
  void input;
  return out;
}
