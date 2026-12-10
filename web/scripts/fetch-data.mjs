// Snapshot the game data the simulator needs from deadlock-api.com into
// public/data/game.json (heroes, their weapon + abilities, shop items, and a
// few popular community builds per hero to use as opponents).
//
//   docker compose run --rm web-data
//
// The raw API payloads are ~8 MB; the normalized snapshot keeps only numeric
// properties and the fields src/sim reads.
import { writeFile, mkdir } from "node:fs/promises";

const API = "https://api.deadlock-api.com";
const OUT = new URL("../public/data/game.json", import.meta.url);
const BUILDS_PER_HERO = 3;

async function get(path) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(API + path, { headers: { accept: "application/json" } });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      return await res.json();
    } catch (err) {
      if (attempt >= 4) throw new Error(`GET ${path}: ${err.message}`);
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
}

/** "1.3m" / "25" / 4.5 -> number, otherwise undefined */
function num(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v !== "string") return undefined;
  const m = v.trim().match(/^(-?\d+(?:\.\d+)?)(m|s|%)?$/);
  return m ? parseFloat(m[1]) : undefined;
}

/**
 * Keep numeric, non-zero properties as { v, s?, st?, p?, c? }:
 *  v  base value
 *  s  stat_scale (scales with `st`, usually ETechPower = spirit power)
 *  st specific_stat_scale_type (ETechPower, ETechCooldown, ETechDuration, ...)
 *  p  provided_property_type (item stat it grants, e.g. MODIFIER_VALUE_HEALTH_MAX)
 *  c  1 when the stat only applies conditionally (active, proc, on-hit, ...)
 */
function props(raw) {
  const out = {};
  for (const [name, p] of Object.entries(raw || {})) {
    const v = num(p?.value);
    if (v === undefined || v === 0) continue;
    const o = { v };
    const sf = p.scale_function;
    if (sf?.specific_stat_scale_type) o.st = sf.specific_stat_scale_type;
    const s = num(sf?.stat_scale);
    if (s) o.s = s;
    if (p.provided_property_type && p.provided_property_type !== "MODIFIER_VALUE_INVALID") o.p = p.provided_property_type;
    if ((p.usage_flags || []).includes("ConditionallyApplied")) o.c = 1;
    out[name] = o;
  }
  return out;
}

function weapon(w) {
  const i = w?.weapon_info;
  if (!i) return null;
  return {
    bulletDamage: i.bullet_damage,
    bullets: i.bullets ?? 1,
    cycleTime: i.cycle_time,
    burstCount: i.burst_shot_count ?? 1,
    intraBurstCycleTime: i.intra_burst_cycle_time ?? 0,
    clipSize: i.clip_size,
    reloadDuration: i.reload_duration,
    reloadSingle: !!i.reload_single,
    critStart: i.crit_bonus_start ?? 1.65,
    critEnd: i.crit_bonus_end ?? 1.65,
    // engine units -> meters
    falloffStart: (i.damage_falloff_start_range ?? 1e6) / 39.37,
    falloffEnd: (i.damage_falloff_end_range ?? 1e6) / 39.37,
    falloffEndScale: i.damage_falloff_end_scale ?? 1,
    range: (i.range ?? 7000) / 39.37,
  };
}

const [heroesRaw, itemsRaw] = await Promise.all([get("/v1/assets/heroes"), get("/v1/assets/items")]);
const byClass = new Map(itemsRaw.map((i) => [i.class_name, i]));

const abilities = {};
const heroes = [];
for (const h of heroesRaw) {
  if (!h.player_selectable || h.disabled || h.in_development) continue;
  const s = h.starting_stats || {};
  const sv = (k, d = 0) => num(s[k]?.value) ?? d;
  const lvl = h.standard_level_up_upgrades || {};
  const levels = Object.entries(h.level_info || {})
    .map(([n, l]) => ({
      level: +n,
      souls: l.required_gold ?? 0,
      boon: !!l.use_standard_upgrade,
      abilityPoints: (l.bonus_currencies || []).filter((c) => c === "EAbilityPoints").length,
      abilityUnlocks: (l.bonus_currencies || []).filter((c) => c === "EAbilityUnlocks").length,
    }))
    .sort((a, b) => a.level - b.level);

  const abilityIds = [];
  for (const slot of ["signature1", "signature2", "signature3", "signature4"]) {
    const a = byClass.get(h.items?.[slot]);
    if (!a) continue;
    abilityIds.push(a.id);
    abilities[a.id] = {
      id: a.id,
      className: a.class_name,
      name: a.name,
      image: a.image_webp || a.image || null,
      ult: slot === "signature4" || a.ability_type === "ultimate",
      props: props(a.properties),
      upgrades: (a.upgrades || []).map((u) =>
        (u.property_upgrades || [])
          .map((p) => ({ name: p.name, bonus: num(p.bonus) ?? 0, type: p.upgrade_type || "EAddToBase", filter: p.scale_stat_filter }))
          .filter((p) => p.bonus !== 0),
      ),
      desc: (a.description?.desc || "").replace(/<[^>]+>/g, "").slice(0, 400),
    };
  }

  heroes.push({
    id: h.id,
    name: h.name,
    image: h.images?.icon_hero_card_webp || h.images?.icon_hero_card || null,
    smallImage: h.images?.icon_image_small_webp || h.images?.icon_image_small || null,
    type: h.hero_type || null,
    base: {
      maxHealth: sv("max_health", 600),
      healthRegen: sv("base_health_regen", 2),
      moveSpeed: sv("max_move_speed", 7),
      sprintSpeed: sv("sprint_speed", 0),
      lightMelee: sv("light_melee_damage", 50),
      heavyMelee: sv("heavy_melee_damage", 116),
      critDamageReceivedScale: sv("crit_damage_received_scale", 1),
      techResist: sv("tech_resist", 0),
      bulletResist: sv("bullet_armor_damage_resist", 0),
    },
    perBoon: {
      bulletDamage: lvl.MODIFIER_VALUE_BASE_BULLET_DAMAGE_FROM_LEVEL ?? 0,
      health: lvl.MODIFIER_VALUE_BASE_HEALTH_FROM_LEVEL ?? 0,
      meleeDamage: lvl.MODIFIER_VALUE_BASE_MELEE_DAMAGE_FROM_LEVEL ?? 0,
      spiritPower: lvl.MODIFIER_VALUE_TECH_POWER ?? 0,
      bulletResist: lvl.MODIFIER_VALUE_BULLET_ARMOR_DAMAGE_RESIST ?? 0,
      techResist: lvl.MODIFIER_VALUE_TECH_RESIST ?? 0,
    },
    weapon: weapon(byClass.get(h.items?.weapon_primary)),
    weaponClass: h.items?.weapon_primary ?? null,
    abilities: abilityIds,
    levels,
    investBonuses: Object.fromEntries(
      Object.entries(h.cost_bonuses || {}).map(([slot, tiers]) => [slot, tiers.map((t) => ({ souls: t.gold_threshold, bonus: t.bonus }))]),
    ),
  });
}
heroes.sort((a, b) => a.name.localeCompare(b.name));


/** Tooltip HTML -> plain text with **bold** for highlights and \n for line breaks (inline svg icons dropped). */
function tipText(html) {
  return (html || "")
    .replace(/<svg[\s\S]*?<\/svg>/g, "")
    .replace(/\s*\n\s*/g, " ")
    .replace(/<br\s*\/?>/g, "\n")
    .replace(/<span class="highlight[^"]*">([\s\S]*?)<\/span>/g, "**$1**")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .trim();
}

/**
 * The in-game item tooltip: sections (innate / passive / active), each with
 * labelled stat lines and its description, plus the section's cooldown.
 */
function itemTip(i) {
  const P = i.properties || {};
  const stat = (name, elevated) => {
    const p = P[name];
    const v = num(p?.value);
    if (!p?.label || v === undefined || v === 0) return null;
    const sign = p.prefix === "{s:sign}" ? (v > 0 ? "+" : "") : p.prefix === "+" || p.prefix === "-" ? p.prefix : "";
    const shown = p.prefix === "-" ? Math.abs(v) : v;
    return { label: p.label, value: `${sign}${+shown.toFixed(2)}${p.postfix || ""}`, ...(elevated ? { big: 1 } : {}) };
  };
  const sections = [];
  for (const sec of i.tooltip_sections || []) {
    const type = sec.section_type || "innate";
    const stats = [];
    const text = [];
    for (const a of sec.section_attributes || []) {
      for (const n of a.elevated_properties || []) stats.push(stat(n, true));
      for (const n of [...(a.important_properties || []), ...(a.properties || [])]) stats.push(stat(n, false));
      if (a.loc_string) text.push(tipText(a.loc_string));
    }
    const cd = num(P.AbilityCooldown?.value);
    const out = { type, stats: stats.filter(Boolean) };
    if (text.length) out.text = text.join("\n\n");
    if (type !== "innate" && cd) out.cooldown = cd;
    if (out.stats.length || out.text) sections.push(out);
  }
  return sections;
}

/**
 * Imbue items (Echo Shard, Compress Cooldown...) attach to one ability. Their
 * "innate" stats are global; everything in their passive / active sections
 * (and anything named Imbue* / *Charged*) only affects the imbued ability:
 * flag those props with i: 1 so the stat sheet leaves them out.
 */
function imbueScope(i, out) {
  if (!i.imbue) return out;
  const innate = new Set();
  for (const sec of i.tooltip_sections || [])
    if ((sec.section_type || "innate") === "innate")
      for (const a of sec.section_attributes || [])
        for (const n of [...(a.properties || []), ...(a.important_properties || []), ...(a.elevated_properties || [])]) innate.add(n);
  for (const [name, o] of Object.entries(out)) if (!innate.has(name) || /Imbue|Charged/.test(name)) o.i = 1;
  return out;
}

/**
 * Stats that only appear in an item's "active" tooltip section apply while the active is running,
 * even when the API doesn't flag them ConditionallyApplied (Vampiric Burst's 75% lifesteal, Fury
 * Trance's 40% spirit resist...): flag them so the stat sheet doesn't count them as permanent.
 */
function activeScope(i, out) {
  const sections = new Map();
  for (const sec of i.tooltip_sections || [])
    for (const a of sec.section_attributes || [])
      for (const n of [...(a.properties || []), ...(a.important_properties || []), ...(a.elevated_properties || [])]) {
        if (!sections.has(n)) sections.set(n, new Set());
        sections.get(n).add(sec.section_type || "innate");
      }
  for (const [name, o] of Object.entries(out)) {
    const where = sections.get(name);
    if (where && where.size === 1 && where.has("active")) o.c = 1;
  }
  return out;
}

const items = itemsRaw
  .filter((i) => i.type === "upgrade" && i.shopable)
  .map((i) => ({
    id: i.id,
    className: i.class_name,
    name: i.name,
    image: i.shop_image_webp || i.shop_image || i.image_webp || i.image || null,
    slot: i.item_slot_type,
    tier: i.item_tier,
    cost: i.cost,
    active: !!i.is_active_item,
    components: (i.component_items || []).map((c) => byClass.get(c)?.id).filter(Boolean),
    props: imbueScope(i, activeScope(i, props(i.properties))),
    // Street Brawl-only items (the tier-5 set): art lives under /items/brawl/
    ...([i.shop_image, i.image].some((u) => (u || "").includes("/items/brawl/")) ? { brawl: true } : {}),
    ...(i.imbue ? { imbue: i.imbue === "imbue_active_non_ult" ? "non_ult" : "any" } : {}),
    desc: (i.description?.desc || "").replace(/<[^>]+>/g, "").slice(0, 400),
    tip: itemTip(i),
  }))
  .sort((a, b) => a.slot.localeCompare(b.slot) || a.tier - b.tier || a.name.localeCompare(b.name));
const itemIds = new Set(items.map((i) => i.id));

/** Community build -> { id, name, items (ordered, shop items only), abilityOrder } */
function normalizeBuild(hb) {
  const seen = new Set();
  const order = [];
  const categories = [];
  const imbues = {};
  for (const cat of hb.details?.mod_categories || []) {
    const items = [];
    for (const m of cat.mods || [])
      if (itemIds.has(m.ability_id) && !seen.has(m.ability_id)) {
        if (m.imbue_target_ability_id) imbues[m.ability_id] = m.imbue_target_ability_id;
        seen.add(m.ability_id);
        order.push(m.ability_id);
        items.push(m.ability_id);
      }
    if (items.length) categories.push({ name: (cat.name || "").slice(0, 40) || "Items", items });
  }
  return {
    id: hb.hero_build_id,
    name: hb.name,
    heroId: hb.hero_id,
    items: order,
    categories,
    ...(Object.keys(imbues).length ? { imbues } : {}),
    abilityOrder: (hb.details?.ability_order?.currency_changes || []).map((c) => ({ id: c.ability_id, kind: c.currency_type, delta: c.delta })),
  };
}

const communityBuilds = {};
for (const h of heroes) {
  try {
    const res = await get(`/v1/builds?hero_id=${h.id}&sort_by=weekly_favorites&only_latest=true&limit=10`);
    communityBuilds[h.id] = res
      .map((r) => normalizeBuild(r.hero_build))
      .filter((b) => b.items.length >= 8)
      .slice(0, BUILDS_PER_HERO);
  } catch (err) {
    console.warn(`builds for ${h.name}: ${err.message}`);
    communityBuilds[h.id] = [];
  }
}

const out = { meta: { fetchedAt: new Date().toISOString(), source: API }, heroes, abilities, items, communityBuilds };
await mkdir(new URL(".", OUT), { recursive: true });
await writeFile(OUT, JSON.stringify(out));
console.log(`${heroes.length} heroes, ${Object.keys(abilities).length} abilities, ${items.length} items -> ${OUT.pathname}`);
