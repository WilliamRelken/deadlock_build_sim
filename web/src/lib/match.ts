// Real matches from deadlock-api.com (CORS-open): player search, match history,
// and per-match metadata turned into what a build review needs - everyone's
// exact loadout at any moment, souls banked, damage taken by type, healing,
// and the situation of every death.
import type { Build, GameData, Item } from "@/data/types";
import { MAX_ITEM_SLOTS, ownedItems } from "@/sim/loadout";

const API = "https://api.deadlock-api.com";

async function get<T>(path: string): Promise<T> {
  const res = await fetch(API + path, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(res.status === 404 ? "not found" : `deadlock-api.com: ${res.status}`);
  return res.json();
}

// ---------------------------------------------------------------------------
// players

export interface SteamPlayer {
  account_id: number;
  personaname: string;
  avatarmedium?: string;
  profileurl?: string;
}

export function searchPlayers(query: string) {
  return get<SteamPlayer[]>(`/v1/players/steam-search?search_query=${encodeURIComponent(query)}`);
}

export async function steamNames(ids: number[]): Promise<Map<number, SteamPlayer>> {
  const ok = ids.filter((id) => id > 0);
  if (!ok.length) return new Map();
  const rows = await get<SteamPlayer[]>(`/v1/players/steam?account_ids=${ok.join(",")}`).catch(() => [] as SteamPlayer[]);
  return new Map(rows.map((r) => [r.account_id, r]));
}

export interface HistoryRow {
  match_id: number;
  hero_id: number;
  start_time: number;
  player_kills: number;
  player_deaths: number;
  player_assists: number;
  net_worth: number;
  match_duration_s: number;
  /** 1 = won */
  match_result: number;
  player_team: number;
  game_mode: number;
}

export async function matchHistory(accountId: number): Promise<HistoryRow[]> {
  const rows = await get<HistoryRow[]>(`/v1/players/${accountId}/match-history`);
  return rows.sort((a, b) => b.start_time - a.start_time);
}

/** a Steam profile URL, SteamID64, or account id -> account id */
export function parseAccount(s: string): number | null {
  const m = s.trim().match(/(\d{5,20})\/?$/);
  if (!m) return null;
  const n = BigInt(m[1]);
  const base = 76561197960265728n;
  return Number(n > base ? n - base : n);
}

// ---------------------------------------------------------------------------
// match metadata (only the fields used here)

interface RawItem {
  game_time_s: number;
  item_id: number;
  sold_time_s: number;
  imbued_ability_id: number;
  upgrade_info: number;
}
interface RawStat {
  time_stamp_s: number;
  net_worth: number;
  gold_death_loss: number;
  player_damage: number;
  player_damage_taken: number;
}
interface RawDeath {
  game_time_s: number;
  time_to_kill_s: number;
  killer_player_slot: number;
}
interface RawPlayer {
  account_id: number;
  player_slot: number;
  team: number;
  hero_id: number;
  kills: number;
  deaths: number;
  assists: number;
  net_worth: number;
  last_hits: number;
  denies: number;
  level: number;
  assigned_lane: number;
  items: RawItem[];
  stats: RawStat[];
  death_details?: RawDeath[];
  player_rank_data?: { initial_display_rank?: number };
}
interface RawPath {
  player_slot: number;
  x_min: number;
  x_max: number;
  y_min: number;
  y_max: number;
  x_pos: number[];
  y_pos: number[];
  health: number[];
}
interface RawMatch {
  match_id: number;
  duration_s: number;
  winning_team: number;
  start_time: number;
  game_mode: number;
  average_badge_team0: number;
  average_badge_team1: number;
  players: RawPlayer[];
  match_paths?: { x_resolution: number; y_resolution: number; paths: RawPath[] };
  damage_matrix?: {
    source_details: { stat_type: number[]; source_name: string[] };
    damage_dealers: { dealer_player_slot: number; damage_sources: { source_details_index: number; damage_to_players: { target_player_slot: number; damage: number[] }[] }[] }[];
  };
}

export interface DamageSplit {
  bullet: number;
  spirit: number;
  melee: number;
}

export interface Death {
  time: number;
  killer?: MatchPlayer;
  timeToKill: number;
  /** enemies / allies (besides you) within 30 m when you died */
  enemiesNear: number;
  alliesNear: number;
  /** souls you were holding unspent */
  unspent: number;
}

export interface MatchPlayer {
  slot: number;
  team: number;
  accountId: number;
  heroId: number;
  kills: number;
  deaths: number;
  assists: number;
  netWorth: number;
  lastHits: number;
  denies: number;
  level: number;
  lane: number;
  raw: RawPlayer;
  /** damage you took from enemy heroes, by type */
  taken: DamageSplit;
  dealt: number;
  /** healing done (to anyone) and enemy healing you prevented */
  healing: number;
  healPrevented: number;
  deathList: Death[];
}

export interface Match {
  id: number;
  duration: number;
  winner: number;
  start: number;
  badge: number | null;
  players: MatchPlayer[];
  hasPaths: boolean;
}

const METERS = 39.37;
const NEAR_M = 30;

/** damage-matrix source name -> damage type (heuristic: guns are bullet, melee is melee, the rest spirit) */
function damageType(name: string): keyof DamageSplit {
  const n = name.toLowerCase();
  if (n === "melee" || n.includes("melee")) return "melee";
  if (n === "bullet" || n.startsWith("citadel_weapon_")) return "bullet";
  return "spirit";
}

export async function loadMatch(id: number, data: GameData): Promise<Match> {
  useGameData(data);
  const json = await get<{ match_info: RawMatch }>(`/v1/matches/${id}/metadata`);
  return parseMatch(json.match_info ?? (json as unknown as RawMatch));
}

export function parseMatch(m: RawMatch): Match {
  const bySlot = new Map<number, MatchPlayer>();
  for (const p of m.players)
    bySlot.set(p.player_slot, {
      slot: p.player_slot,
      team: p.team,
      accountId: p.account_id,
      heroId: p.hero_id,
      kills: p.kills,
      deaths: p.deaths,
      assists: p.assists,
      netWorth: p.net_worth,
      lastHits: p.last_hits,
      denies: p.denies,
      level: p.level,
      lane: p.assigned_lane,
      raw: p,
      taken: { bullet: 0, spirit: 0, melee: 0 },
      dealt: 0,
      healing: 0,
      healPrevented: 0,
      deathList: [],
    });

  // damage, healing and heal prevention from the damage matrix (arrays are cumulative: last = total)
  const dm = m.damage_matrix;
  if (dm?.damage_dealers) {
    const det = dm.source_details;
    for (const d of dm.damage_dealers) {
      const dealer = bySlot.get(d.dealer_player_slot);
      if (!dealer) continue;
      for (const src of d.damage_sources) {
        const type = det.stat_type[src.source_details_index];
        const name = det.source_name[src.source_details_index] ?? "";
        for (const t of src.damage_to_players) {
          const total = t.damage.at(-1) ?? 0;
          const target = bySlot.get(t.target_player_slot);
          if (!total || !target) continue;
          if (type === 0 && target.team !== dealer.team) {
            target.taken[damageType(name)] += total;
            dealer.dealt += total;
          } else if (type === 1) dealer.healing += total;
          else if (type === 2 && target.team !== dealer.team) dealer.healPrevented += total;
        }
      }
    }
  }

  // positions (1 sample per second) for death situations
  const pos = new Map<number, { x: number[]; y: number[]; hp: number[] }>();
  const mp = m.match_paths;
  for (const p of mp?.paths ?? []) {
    const sx = (p.x_max - p.x_min) / mp!.x_resolution;
    const sy = (p.y_max - p.y_min) / mp!.y_resolution;
    pos.set(p.player_slot, { x: p.x_pos.map((v) => (p.x_min + v * sx) / METERS), y: p.y_pos.map((v) => (p.y_min + v * sy) / METERS), hp: p.health });
  }
  const near = (a: number, b: number, t: number) => {
    const pa = pos.get(a);
    const pb = pos.get(b);
    if (!pa || !pb || pa.x[t] === undefined || pb.x[t] === undefined) return false;
    // the victim's last position before dying; the other must be alive
    return (pb.hp[t] ?? 0) > 0 && Math.hypot(pa.x[t] - pb.x[t], pa.y[t] - pb.y[t]) <= NEAR_M;
  };

  const players = [...bySlot.values()];
  for (const p of players)
    p.deathList = (p.raw.death_details ?? []).map((d) => {
      const t = Math.max(0, Math.floor(d.game_time_s) - 1);
      return {
        time: d.game_time_s,
        killer: bySlot.get(d.killer_player_slot),
        timeToKill: d.time_to_kill_s,
        enemiesNear: players.filter((o) => o.team !== p.team && near(p.slot, o.slot, t)).length,
        alliesNear: players.filter((o) => o !== p && o.team === p.team && near(p.slot, o.slot, t)).length,
        unspent: unspentAt(p, d.game_time_s),
      };
    });

  const ranks = m.players.map((p) => p.player_rank_data?.initial_display_rank ?? 0).filter((r) => r > 0);
  const avgBadge = m.average_badge_team0 && m.average_badge_team1 ? (m.average_badge_team0 + m.average_badge_team1) / 2 : ranks.length ? ranks.reduce((s, r) => s + r, 0) / ranks.length : null;
  return {
    id: m.match_id,
    duration: m.duration_s,
    winner: m.winning_team,
    start: m.start_time,
    badge: avgBadge,
    players: players.sort((a, b) => a.team - b.team || a.slot - b.slot),
    hasPaths: pos.size > 0,
  };
}

/** rank band of a badge (same bounds as item-stats.mjs) */
export function bandOf(badge: number | null): "all" | "low" | "mid" | "high" {
  if (badge === null) return "all";
  return badge < 50 ? "low" : badge < 80 ? "mid" : "high";
}

// ---------------------------------------------------------------------------
// state at a moment

/** net worth at time t (linear between the stats snapshots) */
export function netWorthAt(p: MatchPlayer, t: number) {
  let prev = { time_stamp_s: 0, net_worth: 0 };
  for (const s of p.raw.stats) {
    if (s.time_stamp_s >= t) {
      const span = s.time_stamp_s - prev.time_stamp_s || 1;
      return Math.round(prev.net_worth + ((s.net_worth - prev.net_worth) * (t - prev.time_stamp_s)) / span);
    }
    prev = s;
  }
  return Math.max(prev.net_worth, t >= (p.raw.stats.at(-1)?.time_stamp_s ?? 0) ? p.netWorth : 0);
}

let itemIndex: { data: GameData; items: Map<number, Item>; abilities: Set<number> } | null = null;
function index(data: GameData) {
  if (itemIndex?.data !== data) itemIndex = { data, items: new Map(data.items.map((i) => [i.id, i])), abilities: new Set(Object.keys(data.abilities).map(Number)) };
  return itemIndex;
}
let defaultData: GameData | null = null;
/** set once so helpers that only need item costs can be called without passing data around */
export function useGameData(d: GameData) {
  defaultData = d;
}

export interface MomentState {
  time: number;
  souls: number;
  owned: number[];
  items: Item[];
  /** ability id -> rank (0-3), unlocked ones only */
  ranks: Record<number, number>;
  imbues: Record<number, number>;
  unspent: number;
}

export function stateAt(p: MatchPlayer, t: number, data: GameData = defaultData!): MomentState {
  const { items, abilities } = index(data);
  const owned: number[] = [];
  const ranks: Record<number, number> = {};
  const imbues: Record<number, number> = {};
  for (const e of p.raw.items) {
    if (e.game_time_s > t) continue;
    if (abilities.has(e.item_id)) {
      // upgrade_info high bits: 1 = unlocked, 3/7/15 = rank 1/2/3
      const bits = (e.upgrade_info >>> 16) & 0xf;
      const rank = Math.max(0, bits.toString(2).replace(/0/g, "").length - 1);
      ranks[e.item_id] = Math.max(ranks[e.item_id] ?? 0, rank);
      continue;
    }
    if (!items.has(e.item_id)) continue;
    if (e.sold_time_s > 0 && e.sold_time_s <= t) continue;
    if (!owned.includes(e.item_id)) owned.push(e.item_id);
    if (e.imbued_ability_id) imbues[e.item_id] = e.imbued_ability_id;
  }
  const held = ownedItems(owned, items).slice(-MAX_ITEM_SLOTS);
  const souls = netWorthAt(p, t);
  return {
    time: t,
    souls,
    owned: held.map((i) => i.id),
    items: held,
    ranks,
    imbues,
    unspent: Math.max(0, souls - held.reduce((s, i) => s + i.cost, 0)),
  };
}

function unspentAt(p: MatchPlayer, t: number) {
  return defaultData ? stateAt(p, t).unspent : 0;
}

/** what a player had at time t, as a build the simulator can load */
export function buildAt(p: MatchPlayer, s: MomentState, heroName: string): Build {
  return {
    name: `${heroName} at ${fmtTime(s.time)} (match)`,
    heroId: p.heroId,
    items: s.owned,
    categories: [{ name: `Owned at ${fmtTime(s.time)}`, items: s.owned }],
    abilityOrder: [],
    imbues: s.imbues,
  };
}

/** souls banked over the match: average unspent (after laning) and the samples */
export function unspentSeries(p: MatchPlayer, duration: number, step = 30) {
  const pts: { t: number; unspent: number; souls: number }[] = [];
  for (let t = step; t <= duration; t += step) {
    const s = stateAt(p, t);
    pts.push({ t, unspent: s.unspent, souls: s.souls });
  }
  const after = pts.filter((x) => x.t >= 300);
  return { pts, avg: after.length ? after.reduce((s, x) => s + x.unspent, 0) / after.length : 0 };
}

export function fmtTime(s: number) {
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
}
