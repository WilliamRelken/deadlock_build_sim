// Build + soul count -> what a hero actually has in a fight: level, boons,
// owned items, ability ranks and the resulting stat sheet.
import type { Ability, AbilityOrderStep, Build, GameData, Hero, Item, Props } from "@/data/types";

export const MAX_ITEM_SLOTS = 12;

/** Additive and multiplicatively-stacking stats collected from hero + items. */
export interface Stats {
  maxHealth: number;
  healthRegen: number;
  /** resist fractions, already stacked: 1 - prod(1 - r) */
  bulletResist: number;
  spiritResist: number;
  meleeResist: number;
  /** fractions (0.25 = +25%) */
  weaponDamage: number;
  fireRate: number;
  clipSize: number;
  clipSizeFlat: number;
  reloadSpeed: number;
  spiritPower: number;
  cdr: number;
  itemCdr: number;
  ultCdr: number;
  durationBonus: number;
  bulletLifesteal: number;
  spiritLifesteal: number;
  meleeDamage: number;
  statusResist: number;
  healAmp: number;
  bonusCharges: number;
  closeRange: { bonus: number; range: number };
  longRange: { bonus: number; minRange: number };
  /** flat per-bullet base damage after boons */
  bulletDamage: number;
  critDamageReceivedScale: number;
  /** multiplier on all outgoing damage (Glass Cannon etc.) */
  allDamage: number;
}

export interface OwnedAbility {
  ability: Ability;
  unlocked: boolean;
  /** upgrade ranks bought, 0..3 */
  rank: number;
  /** props with purchased upgrades applied */
  props: Props;
  /** bonuses from items imbued into this ability */
  imbued?: ImbueBonus;
}

export interface ImbueBonus {
  items: { id: number; name: string; image: string | null }[];
  /** cooldown reductions (stack like resists) */
  cdr: number[];
  durationBonus: number;
  spiritPower: number;
  /** extra charges for abilities that already have charges / for ones that don't */
  charges: number;
  chargesNonCharge: number;
}

export interface Loadout {
  hero: Hero;
  build: Build;
  souls: number;
  level: number;
  boons: number;
  items: Item[];
  spent: Record<"weapon" | "vitality" | "spirit", number>;
  stats: Stats;
  /** imbue item id -> ability id, for owned imbue items */
  imbues: Record<number, number>;
  abilities: OwnedAbility[];
}

const stack = (rs: number[]) => 1 - rs.reduce((acc, r) => acc * (1 - Math.max(-1, Math.min(0.95, r))), 1);

/** item stat -> how it lands on the stat sheet */
type Acc = { add: Record<string, number>; resist: Record<"bullet" | "spirit" | "melee" | "status" | "cdr", number[]> };
function applyProvided(acc: Acc, p: string, v: number) {
  const add = (k: string, x: number) => (acc.add[k] = (acc.add[k] ?? 0) + x);
  switch (p) {
    case "MODIFIER_VALUE_HEALTH_MAX": return add("maxHealth", v);
    case "MODIFIER_VALUE_HEALTH_REGEN_PER_SECOND": return add("healthRegen", v);
    case "MODIFIER_VALUE_TECH_POWER": return add("spiritPower", v);
    case "MODIFIER_VALUE_WEAPON_DAMAGE_INCREASE": return add("weaponDamage", v / 100);
    case "MODIFIER_VALUE_FIRE_RATE": return add("fireRate", v / 100);
    case "MODIFIER_VALUE_AMMO_CLIP_SIZE_PERCENT": return add("clipSize", v / 100);
    case "MODIFIER_VALUE_AMMO_CLIP_SIZE": return add("clipSizeFlat", v);
    case "MODIFIER_VALUE_RELOAD_SPEED": return add("reloadSpeed", v / 100);
    case "MODIFIER_VALUE_TECH_RESIST": return void acc.resist.spirit.push(v / 100);
    case "MODIFIER_VALUE_BULLET_ARMOR_DAMAGE_RESIST": return void acc.resist.bullet.push(v / 100);
    case "MODIFIER_VALUE_MELEE_RESIST": return void acc.resist.melee.push(v / 100);
    case "MODIFIER_VALUE_STATUS_RESISTANCE": return void acc.resist.status.push(v / 100);
    case "MODIFIER_VALUE_COOLDOWN_REDUCTION_PERCENTAGE": return void acc.resist.cdr.push(v / 100);
    case "MODIFIER_VALUE_ITEM_COOLDOWN_REDUCTION_PERCENTAGE": return add("itemCdr", v / 100);
    case "MODIFIER_VALUE_ULTIMATE_COOLDOWN_REDUCTION_PERCENTAGE": return add("ultCdr", v / 100);
    case "MODIFIER_VALUE_BONUS_ABILITY_DURATION_PERCENTAGE": return add("durationBonus", v / 100);
    case "MODIFIER_VALUE_BULLET_LIFESTEAL": return add("bulletLifesteal", v / 100);
    case "MODIFIER_VALUE_TECH_LIFESTEAL": return add("spiritLifesteal", v / 100);
    case "MODIFIER_VALUE_MELEE_DAMAGE_INCREASE": return add("meleeDamage", v / 100);
    case "MODIFIER_VALUE_HEAL_AMP_CAST_PERCENT": return add("healAmp", v / 200); // cast + regen amps: average
    case "MODIFIER_VALUE_HEAL_AMP_REGEN_PERCENT": return add("healAmp", v / 200);
    case "MODIFIER_VALUE_BONUS_ABILITY_CHARGES": return add("bonusCharges", v);
    case "MODIFIER_VALUE_CLOSE_RANGE_WEAPON_DAMAGE_INCREASE": return add("closeRangeBonus", v / 100);
    case "MODIFIER_VALUE_LONG_RANGE_BULLET_DAMAGE_INCREASE": return add("longRangeBonus", v / 100);
    default: return;
  }
}

export function itemStats(items: Item[]) {
  const acc: Acc = { add: {}, resist: { bullet: [], spirit: [], melee: [], status: [], cdr: [] } };
  let spiritPct = 0;
  let healthPct = 0;
  for (const it of items) {
    for (const pr of Object.values(it.props)) {
      if (pr.c || !pr.p || pr.i) continue;
      if (pr.p === "MODIFIER_VALUE_TECH_POWER_PERCENT") spiritPct += pr.v / 100;
      else if (pr.p === "MODIFIER_VALUE_HEALTH_MAX_PERCENT" || pr.p === "MODIFIER_VALUE_BASE_HEALTH_PERCENT") healthPct += pr.v / 100;
      else applyProvided(acc, pr.p, pr.v);
    }
  }
  return { acc, spiritPct, healthPct };
}

function investBonus(hero: Hero, slot: string, spent: number) {
  let bonus = 0;
  for (const t of hero.investBonuses[slot] || []) if (spent >= t.souls) bonus = t.bonus;
  return bonus;
}

/** Buy the build's items in order with `souls` (stops at the first one it can't afford). */
export function buyItems(build: Build, souls: number, itemsById: Map<number, Item>) {
  const owned: Item[] = [];
  let spentTotal = 0;
  for (const id of build.items) {
    const it = itemsById.get(id);
    if (!it || owned.some((o) => o.id === id)) continue;
    // upgrading a component consumes it and its cost counts toward the upgrade
    const comps = owned.filter((o) => it.components.includes(o.id));
    const price = it.cost - comps.reduce((s, c) => s + c.cost, 0);
    if (spentTotal + price > souls) break;
    for (const c of comps) owned.splice(owned.indexOf(c), 1);
    if (owned.length >= MAX_ITEM_SLOTS) {
      // full: sell the cheapest item (half refund) if the new one is better
      const cheapest = owned.reduce((a, b) => (b.cost < a.cost ? b : a));
      if (cheapest.cost >= it.cost) continue;
      owned.splice(owned.indexOf(cheapest), 1);
      spentTotal -= cheapest.cost / 2;
    }
    owned.push(it);
    spentTotal += price;
  }
  return owned;
}

export function soulsSpent(items: Item[]) {
  const spent = { weapon: 0, vitality: 0, spirit: 0 };
  for (const it of items) spent[it.slot] += it.cost;
  return spent;
}

function applyUpgrades(ab: Ability, rank: number): Props {
  const props: Props = structuredClone(ab.props);
  for (const up of ab.upgrades.slice(0, rank))
    for (const u of up) {
      const p = (props[u.name] ??= { v: 0 });
      if (u.type === "EAddToScale") p.s = (p.s ?? 0) + u.bonus;
      else if (u.type === "EMultiplyScale") p.s = (p.s ?? 0) * u.bonus;
      else p.v += u.bonus;
    }
  return props;
}

const RANK_COST = [1, 2, 5];

/** Spend ability unlocks/points: follow the build's ability order, else a sensible default. */
function rankAbilities(abilities: Ability[], unlocks: number, points: number, order?: AbilityOrderStep[]) {
  const unlocked = new Set<number>();
  const rank = new Map<number, number>(abilities.map((a) => [a.id, 0]));
  const ids = new Set(abilities.map((a) => a.id));
  const steps = order?.filter((s) => ids.has(s.id)) ?? [];
  for (const s of steps) {
    if (s.kind === 2) {
      if (unlocks <= 0 || unlocked.has(s.id)) continue;
      unlocks--;
      unlocked.add(s.id);
    } else if (s.kind === 1) {
      const r = rank.get(s.id)!;
      const cost = RANK_COST[r] ?? Infinity;
      if (!unlocked.has(s.id) || points < cost) continue;
      points -= cost;
      rank.set(s.id, r + 1);
    }
  }
  // default: unlock 1, 2, 3, ult; then buy the cheapest rank available, ult first on ties
  for (const a of [...abilities.filter((a) => !a.ult), ...abilities.filter((a) => a.ult)]) {
    if (unlocks <= 0) break;
    if (!unlocked.has(a.id)) {
      unlocks--;
      unlocked.add(a.id);
    }
  }
  for (;;) {
    const options = abilities
      .filter((a) => unlocked.has(a.id) && rank.get(a.id)! < 3)
      .map((a) => ({ a, cost: RANK_COST[rank.get(a.id)!] }))
      .filter((o) => o.cost <= points)
      .sort((x, y) => x.cost - y.cost || Number(y.a.ult) - Number(x.a.ult));
    if (!options.length) break;
    points -= options[0].cost;
    rank.set(options[0].a.id, rank.get(options[0].a.id)! + 1);
  }
  return abilities.map((a) => ({ ability: a, unlocked: unlocked.has(a.id), rank: rank.get(a.id)!, props: applyUpgrades(a, rank.get(a.id)!) }));
}

/** Hand-picked state (the "Custom" sandbox) instead of buying the build in order. */
export interface LoadoutOverrides {
  /** exactly these items are owned */
  owned?: number[];
  /** ability id -> upgrade rank (0-3); listed abilities count as unlocked */
  ranks?: Record<number, number>;
}

/** Items owned when hand-picking: upgrades replace their components. */
export function ownedItems(ids: number[], itemsById: Map<number, Item>) {
  const items = ids.map((id) => itemsById.get(id)).filter((i): i is Item => !!i);
  const consumed = new Set(items.flatMap((i) => i.components));
  return items.filter((i) => !consumed.has(i.id));
}

export function makeLoadout(data: GameData, itemsById: Map<number, Item>, build: Build, souls: number, overrides: LoadoutOverrides = {}): Loadout {
  const hero = data.heroes.find((h) => h.id === build.heroId);
  if (!hero) throw new Error(`unknown hero ${build.heroId}`);
  const reached = hero.levels.filter((l) => l.souls <= souls);
  const level = reached.length ? reached[reached.length - 1].level : 1;
  const boons = reached.filter((l) => l.boon).length;
  const unlocks = reached.reduce((s, l) => s + l.abilityUnlocks, 0);
  const points = reached.reduce((s, l) => s + l.abilityPoints, 0);

  const items = overrides.owned ? ownedItems(overrides.owned, itemsById) : buyItems(build, souls, itemsById);
  const spent = soulsSpent(items);
  const { acc, spiritPct, healthPct } = itemStats(items);
  const a = acc.add;

  const vitBonus = investBonus(hero, "vitality", spent.vitality) / 100;
  const baseHealth = hero.base.maxHealth + boons * hero.perBoon.health;
  const spiritPower =
    ((a.spiritPower ?? 0) + boons * hero.perBoon.spiritPower + investBonus(hero, "spirit", spent.spirit)) * (1 + spiritPct);

  const closeBonus = a.closeRangeBonus ?? 0;
  const longBonus = a.longRangeBonus ?? 0;
  const items_ = new Set(items.map((i) => i.className));

  const stats: Stats = {
    maxHealth: baseHealth * (1 + vitBonus + healthPct) + (a.maxHealth ?? 0),
    healthRegen: hero.base.healthRegen + (a.healthRegen ?? 0),
    bulletResist: stack([hero.base.bulletResist / 100, (boons * hero.perBoon.bulletResist) / 100, ...acc.resist.bullet]),
    spiritResist: stack([hero.base.techResist / 100, (boons * hero.perBoon.techResist) / 100, ...acc.resist.spirit]),
    meleeResist: stack(acc.resist.melee),
    weaponDamage: (a.weaponDamage ?? 0) + investBonus(hero, "weapon", spent.weapon) / 100,
    fireRate: a.fireRate ?? 0,
    clipSize: a.clipSize ?? 0,
    clipSizeFlat: a.clipSizeFlat ?? 0,
    reloadSpeed: a.reloadSpeed ?? 0,
    spiritPower,
    cdr: stack(acc.resist.cdr),
    itemCdr: a.itemCdr ?? 0,
    ultCdr: a.ultCdr ?? 0,
    durationBonus: a.durationBonus ?? 0,
    bulletLifesteal: a.bulletLifesteal ?? 0,
    spiritLifesteal: a.spiritLifesteal ?? 0,
    meleeDamage: a.meleeDamage ?? 0,
    statusResist: stack(acc.resist.status),
    healAmp: a.healAmp ?? 0,
    bonusCharges: a.bonusCharges ?? 0,
    closeRange: { bonus: closeBonus, range: 15 },
    longRange: { bonus: longBonus, minRange: 15 },
    bulletDamage: (hero.weapon?.bulletDamage ?? 0) + boons * hero.perBoon.bulletDamage,
    critDamageReceivedScale: hero.base.critDamageReceivedScale,
    allDamage: 1,
  };
  if (items_.has("upgrade_glass_cannon")) stats.maxHealth *= 1 - 0.13;

  const heroAbilities = hero.abilities.map((id) => data.abilities[id]).filter(Boolean);
  let abilities = rankAbilities(heroAbilities, unlocks, points, build.abilityOrder);
  if (overrides.ranks) {
    const r = overrides.ranks;
    abilities = abilities.map((o) =>
      o.ability.id in r ? { ability: o.ability, unlocked: true, rank: r[o.ability.id], props: applyUpgrades(o.ability, r[o.ability.id]) } : o,
    );
  }
  const imbues = resolveImbues(items, heroAbilities, build.imbues);
  abilities = applyImbues(abilities, items, imbues);
  return { hero, build, souls, level, boons, items, spent, stats, abilities, imbues };
}

/** abilities an imbue item can go into */
export function imbueOptions(item: Item, abilities: Ability[]) {
  return abilities.filter((a) => item.imbue === "any" || !a.ult);
}

/**
 * Where each owned imbue item goes: the build's choice when it's allowed,
 * otherwise the non-ultimate ability with the longest base cooldown.
 */
export function resolveImbues(items: Item[], abilities: Ability[], chosen: Record<number, number> = {}) {
  const out: Record<number, number> = {};
  for (const it of items) {
    if (!it.imbue) continue;
    const options = imbueOptions(it, abilities);
    const pick = options.find((a) => a.id === chosen[it.id]) ?? [...options].filter((a) => !a.ult).sort((x, y) => (y.props.AbilityCooldown?.v ?? 0) - (x.props.AbilityCooldown?.v ?? 0))[0];
    if (pick) out[it.id] = pick.id;
  }
  return out;
}

function applyImbues(abilities: OwnedAbility[], items: Item[], imbues: Record<number, number>): OwnedAbility[] {
  return abilities.map((o) => {
    const mine = items.filter((it) => imbues[it.id] === o.ability.id);
    if (!mine.length) return o;
    const b: ImbueBonus = { items: mine.map((i) => ({ id: i.id, name: i.name, image: i.image })), cdr: [], durationBonus: 0, spiritPower: 0, charges: 0, chargesNonCharge: 0 };
    for (const it of mine)
      for (const [name, pr] of Object.entries(it.props)) {
        if (!pr.i || pr.c) continue;
        if (name === "BonusAbilityCharges") b.charges += pr.v;
        else if (name === "BonusAbilityChargesNonCharge") b.chargesNonCharge += pr.v;
        else if (pr.p === "MODIFIER_VALUE_COOLDOWN_REDUCTION_PERCENTAGE") b.cdr.push(pr.v / 100);
        else if (pr.p === "MODIFIER_VALUE_BONUS_ABILITY_DURATION_PERCENTAGE") b.durationBonus += pr.v / 100;
        else if (pr.p === "MODIFIER_VALUE_TECH_POWER") b.spiritPower += pr.v;
      }
    return { ...o, imbued: b };
  });
}
