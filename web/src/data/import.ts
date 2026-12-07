// Import a community build published in-game (Deadlock build browser) via
// deadlock-api.com, which mirrors them. Accepts a build id or any URL/text
// containing one.
import type { AbilityOrderStep, Build, BuildCategory, GameData } from "./types";

const API = "https://api.deadlock-api.com";

export function parseBuildId(text: string): number | null {
  const m = text.trim().match(/(\d{3,9})(?!.*\d{3,})/);
  return m ? Number(m[1]) : null;
}

interface ApiHeroBuild {
  hero_id: number;
  hero_build_id: number;
  name: string;
  details?: {
    mod_categories?: { name: string; mods?: { ability_id: number; imbue_target_ability_id?: number | null }[] }[];
    ability_order?: { currency_changes?: { ability_id: number; currency_type: number; delta: number }[] };
  };
}

export async function fetchCommunityBuild(id: number, data: GameData): Promise<Build> {
  const res = await fetch(`${API}/v1/builds?build_id=${id}&only_latest=true`);
  if (!res.ok) throw new Error(`deadlock-api: ${res.status}`);
  const rows = (await res.json()) as { hero_build: ApiHeroBuild }[];
  if (!rows.length) throw new Error(`No build with id ${id}`);
  const hb = rows.sort((a, b) => (b.hero_build as unknown as { version: number }).version - (a.hero_build as unknown as { version: number }).version)[0].hero_build;
  if (!data.heroes.some((h) => h.id === hb.hero_id)) throw new Error("That build is for a hero that isn't playable right now");
  const known = new Set(data.items.map((i) => i.id));
  const items: number[] = [];
  const categories: BuildCategory[] = [];
  const imbues: Record<number, number> = {};
  for (const cat of hb.details?.mod_categories ?? []) {
    const catItems: number[] = [];
    for (const m of cat.mods ?? [])
      if (known.has(m.ability_id) && !items.includes(m.ability_id)) {
        if (m.imbue_target_ability_id) imbues[m.ability_id] = m.imbue_target_ability_id;
        items.push(m.ability_id);
        catItems.push(m.ability_id);
      }
    if (catItems.length) categories.push({ name: cat.name?.slice(0, 40) || "Items", items: catItems });
  }
  const abilityOrder: AbilityOrderStep[] = (hb.details?.ability_order?.currency_changes ?? []).map((c) => ({
    id: c.ability_id,
    kind: c.currency_type,
    delta: c.delta,
  }));
  return { name: hb.name, heroId: hb.hero_id, items, categories, abilityOrder, imbues, sourceBuildId: hb.hero_build_id };
}

/** Compact share string for the URL hash (works without PocketBase). */
export function encodeBuild(b: Build, souls: number): string {
  const json = JSON.stringify({
    n: b.name,
    h: b.heroId,
    i: b.items,
    c: b.categories?.map((c) => [c.name, c.items]),
    s: souls,
    src: b.sourceBuildId,
    o: b.abilityOrder?.map((x) => [x.id, x.kind, x.delta]),
    m: b.imbues && Object.keys(b.imbues).length ? b.imbues : undefined,
  });
  return btoa(unescape(encodeURIComponent(json))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeBuild(s: string): { build: Build; souls: number } | null {
  try {
    const json = decodeURIComponent(escape(atob(s.replace(/-/g, "+").replace(/_/g, "/"))));
    const o = JSON.parse(json);
    return {
      build: {
        name: o.n ?? "Shared build",
        heroId: o.h,
        items: o.i ?? [],
        categories: o.c?.map(([name, items]: [string, number[]]) => ({ name, items })),
        sourceBuildId: o.src,
        abilityOrder: (o.o ?? []).map(([id, kind, delta]: number[]) => ({ id, kind, delta })),
        imbues: o.m ?? {},
      },
      souls: o.s ?? 20000,
    };
  } catch {
    return null;
  }
}
