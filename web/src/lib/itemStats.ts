// Real per-hero item stats (public/data/item-stats.json), loaded on first use.
import type { Build, GameData } from "@/data/types";
import { isBrawlItem } from "@/data/types";
import type { ItemStatsFile } from "./optimizer";

let cache: Promise<ItemStatsFile | null> | null = null;
export function loadItemStats() {
  cache ??= fetch("/data/item-stats.json")
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  return cache;
}

/** item is in this share of the hero's matches or more to count as "typical" */
const TYPICAL_PICK = 0.3;

/**
 * What real players on this hero typically buy, in the order they buy it: every item at least 30%
 * of them pick up, sorted by average buy time and grouped by game phase. A fairer baseline than a
 * community build's item list, which mixes core items with optional and situational ones.
 */
export function typicalBuild(data: GameData, stats: ItemStatsFile, band: string, heroId: number, abilityFrom?: Build): Build | null {
  const h = stats.bands[band]?.[heroId] ?? stats.bands.all?.[heroId];
  if (!h) return null;
  const items = new Map(data.items.map((i) => [i.id, i]));
  const picks = Object.entries(h.items)
    .map(([id, [m, , , buy]]) => ({ id: Number(id), pick: m / h.matches, buy }))
    .filter((x) => x.pick >= TYPICAL_PICK && items.has(x.id) && !isBrawlItem(items.get(x.id)!))
    .sort((a, b) => a.buy - b.buy);
  const phases = [
    { name: "Laning (0-10 min)", until: 600 },
    { name: "Early game (10-20 min)", until: 1200 },
    { name: "Mid game (20-30 min)", until: 1800 },
    { name: "Late game (30+ min)", until: Infinity },
  ];
  const categories = phases
    .map((p, i) => ({ name: p.name, items: picks.filter((x) => x.buy < p.until && (i === 0 || x.buy >= phases[i - 1].until)).map((x) => x.id) }))
    .filter((c) => c.items.length);
  const hero = data.heroes.find((x) => x.id === heroId);
  return {
    name: `Typical ${hero?.name ?? ""} loadout (real matches)`,
    heroId,
    items: categories.flatMap((c) => c.items),
    categories,
    abilityOrder: abilityFrom?.abilityOrder ?? [],
    imbues: {},
  };
}
