// Real per-hero item performance from deadlock-api.com -> public/data/item-stats.json
//
// For every hero and rank band: how often each item is bought (pick rate),
// when (average buy time), and how much it moves the hero's win rate. The win
// rate is compared within final-net-worth buckets, because expensive items are
// mostly bought by players who are already ahead: "players who bought X won
// more" is otherwise just "players who were rich won more".
//
//   node scripts/item-stats.mjs          (run by `docker compose run --rm web-data`)
import { writeFile } from "node:fs/promises";

const API = "https://api.deadlock-api.com";
const OUT = new URL("../public/data/item-stats.json", import.meta.url);
const DAYS = Number(process.env.ITEM_STATS_DAYS ?? 21);
// same buckets (final net worth, 10k steps) under different names on the two endpoints
const BUCKET = "final_net_worth_by_10000";
const HERO_BUCKET = "net_worth_by_10000";
const MIN_MATCHES = 30;
const BANDS = { all: [0, 116], low: [0, 49], mid: [50, 79], high: [80, 116] };

async function get(path, attempt = 1) {
  const res = await fetch(API + path, { headers: { accept: "application/json", "user-agent": "dlb-sim-item-stats" } });
  if ((res.status === 429 || res.status >= 500) && attempt < 6) {
    await new Promise((r) => setTimeout(r, (Number(res.headers.get("retry-after")) || 2 ** attempt) * 1000));
    return get(path, attempt + 1);
  }
  if (!res.ok) throw new Error(`${res.status} ${path}`);
  return res.json();
}

const game = JSON.parse(await (await import("node:fs/promises")).readFile(new URL("../public/data/game.json", import.meta.url), "utf8"));
const since = Math.floor(Date.now() / 1000) - DAYS * 86400;
const out = { meta: { fetchedAt: new Date().toISOString(), days: DAYS, bucket: BUCKET, source: API }, bands: {} };

for (const [band, [lo, hi]] of Object.entries(BANDS)) {
  const base = `min_unix_timestamp=${since}&min_average_badge=${lo}&max_average_badge=${hi}&game_mode=normal`;
  // hero win rate per final-net-worth bucket
  const heroRows = await get(`/v1/analytics/hero-stats?${base}&bucket=${HERO_BUCKET}`);
  const heroBucket = new Map(); // hero -> bucket -> {wins, matches}
  const heroTotal = new Map();
  for (const r of heroRows) {
    if (!heroBucket.has(r.hero_id)) heroBucket.set(r.hero_id, new Map());
    heroBucket.get(r.hero_id).set(r.bucket, { wins: r.wins, matches: r.matches });
    const t = heroTotal.get(r.hero_id) ?? { wins: 0, matches: 0 };
    t.wins += r.wins;
    t.matches += r.matches;
    heroTotal.set(r.hero_id, t);
  }
  const heroes = {};
  for (const h of game.heroes) {
    const total = heroTotal.get(h.id);
    if (!total?.matches) continue;
    let rows;
    try {
      rows = await get(`/v1/analytics/item-stats?${base}&hero_id=${h.id}&bucket=${BUCKET}&min_matches=10`);
    } catch (err) {
      console.warn(`${band} ${h.name}: ${err.message}`);
      continue;
    }
    // per item: net-worth-controlled win-rate difference vs the hero, weighted by the item's matches per bucket
    const acc = new Map(); // item -> {matches, diff, buy}
    for (const r of rows) {
      const hb = heroBucket.get(h.id)?.get(r.bucket);
      if (!hb?.matches) continue;
      const a = acc.get(r.item_id) ?? { matches: 0, wins: 0, diffSum: 0, buySum: 0 };
      a.matches += r.matches;
      a.wins += r.wins;
      a.diffSum += r.matches * (r.wins / r.matches - hb.wins / hb.matches);
      a.buySum += r.matches * (r.avg_buy_time_s ?? 0);
      acc.set(r.item_id, a);
    }
    const items = {};
    for (const [id, a] of acc) {
      if (a.matches < MIN_MATCHES) continue;
      // [matches, raw win rate, net-worth-controlled win-rate delta, avg buy time (s)]
      items[id] = [a.matches, +(a.wins / a.matches).toFixed(4), +(a.diffSum / a.matches).toFixed(4), Math.round(a.buySum / a.matches)];
    }
    heroes[h.id] = { matches: total.matches, winRate: +(total.wins / total.matches).toFixed(4), items };
  }
  out.bands[band] = heroes;
  console.log(`${band}: ${Object.keys(heroes).length} heroes`);
}

await writeFile(OUT, JSON.stringify(out));
console.log(`-> ${OUT.pathname}`);
