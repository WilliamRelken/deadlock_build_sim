// Turns ability / item property bags into things the combat engine can do.
//
// Deadlock abilities are bespoke code in the real game; the API only exposes
// their tooltip properties. So this is a heuristic reading of those numbers
// (damage, DPS x duration, stun/silence durations, heals, barriers, self
// buffs, debuffs), plus hand-written handlers for the shop items that matter
// most. Everything it derives is shown in the UI so users can see what the
// simulation assumes.
import type { Item, Prop, Props } from "@/data/types";
import type { Loadout, OwnedAbility, Stats } from "./loadout";

export interface Debuff {
  bulletResist: number; // negative = shred (fraction)
  spiritResist: number;
  fireRateSlow: number; // fraction
  healReduction: number; // fraction
  outgoingDamage: number; // negative fraction
  slow: number; // movement slow fraction: makes running away (and chasing) slower
  duration: number;
}

export interface Buff {
  fireRate: number;
  weaponDamage: number;
  bulletResist: number;
  spiritResist: number;
  spiritPower: number;
  evasion: number;
  bulletLifesteal: number;
  spiritLifesteal: number;
  /** spirit damage added to every bullet hit */
  spiritPerBullet: number;
  /** cannot die / take damage */
  immune: boolean;
  /** fraction of bullet damage taken reflected back as spirit damage */
  reflect: number;
  duration: number;
}

export interface Action {
  key: string;
  name: string;
  image: string | null;
  kind: "ability" | "item";
  ult: boolean;
  /** item class name, for behaviour the engine special-cases (Refresher) */
  special?: string;
  /** Echo Shard: key of the imbued ability whose cooldown it resets */
  imbueTarget?: string;
  /** offensive: used on enemies when ready; defensive: when hurt; buff: when fighting;
   *  escape: only used to get away */
  trigger: "offensive" | "defensive" | "buff" | "escape";
  /** getting-away value: fraction of the running time it covers (dash, teleport, invisibility, flight) */
  escape?: number;
  cooldown: number;
  charges: number;
  castDelay: number;
  /** seconds the caster can't shoot (channels) */
  channel: number;
  aoe: boolean;
  /** skillshot? (hit chance applies). Point-and-click / aura effects always land */
  skillshot: boolean;
  damage: number;
  /** extra damage per point of spirit power */
  spiritScale: number;
  dot: { dps: number; duration: number } | null;
  /** % of target max HP per second */
  pctDot: { pct: number; duration: number } | null;
  stun: number;
  silence: number;
  disarm: number;
  debuff: Debuff | null;
  heal: number;
  hot: { hps: number; duration: number } | null;
  barrier: { amount: number; duration: number } | null;
  buff: Buff | null;
  /** no cooldown and nothing castable: a passive (handled via procs, if at all) */
  passive: boolean;
  /** passive whose effect the engine models through procs */
  passiveModelled?: boolean;
  /** has a cooldown (castable in-game), even if the fight model ignores it */
  hasCooldown: boolean;
  /** for the UI: which properties this was derived from */
  notes: string[];
}

const ZERO_DEBUFF: Debuff = { bulletResist: 0, spiritResist: 0, fireRateSlow: 0, healReduction: 0, outgoingDamage: 0, slow: 0, duration: 0 };
const ZERO_BUFF: Buff = {
  fireRate: 0, weaponDamage: 0, bulletResist: 0, spiritResist: 0, spiritPower: 0, evasion: 0,
  bulletLifesteal: 0, spiritLifesteal: 0, spiritPerBullet: 0, immune: false, reflect: 0, duration: 0,
};

/** value of a property for a caster with `sp` spirit power */
export function val(p: Prop | undefined, sp: number): number {
  if (!p) return 0;
  const scalesWithSpirit = p.s && (!p.st || p.st === "ETechPower");
  return p.v + (scalesWithSpirit ? p.s! * sp : 0);
}

function first(props: Props, keys: string[]): [string, Prop] | undefined {
  for (const k of keys) if (props[k] && props[k].v > 0) return [k, props[k]];
  return undefined;
}

const INSTANT_DAMAGE = [
  "Damage", "ImpactDamage", "ExplosionDamage", "ExplodeDamage", "StompDamage", "SwapDamage", "InitialDamage",
  "WreckingBallDamage", "ScrapDamage", "AwakeDamage", "DelayedDamage", "PetrifyDamage", "MeleeSpiritDamage",
];
const MAX_DAMAGE = ["MaxDamage", "FullChargeDamage", "BarrageMaxDamage"];
const DPS = ["DPS", "DamagePerSecond", "PulseDPS", "TurretDPS", "LifeDrainPerSecond", "MaxHealthPercentAsDPS"];
const DOT_DURATION = ["DotDuration", "BurnDuration", "AbilityChannelTime", "AbilityDuration", "DebuffDuration", "GroundFlameDuration"];
const AOE = ["Radius", "ExplosionRadius", "AuraRadius", "ConeAngle", "TargetingConeAngle", "ImpactRadius", "SlashRadius", "EndRadius", "DashRadius", "CaptureRadius"];

interface Ctx {
  sp: number;
  durationBonus: number;
  cdr: number;
}

function duration(p: Prop | undefined, ctx: Ctx) {
  if (!p) return 0;
  const d = val(p, ctx.sp);
  return p.st === "ETechDuration" ? d * (1 + ctx.durationBonus) : d;
}

/** Generic property reading shared by hero abilities and active items. */
function readAction(base: Pick<Action, "key" | "name" | "image" | "kind" | "ult" | "special">, props: Props, ctx: Ctx, cdMult: number): Action {
  const notes: string[] = [];
  const P = (k: string) => props[k];
  const has = (k: string) => !!props[k] && props[k].v !== 0;

  // ---- damage ----
  let damage = 0;
  let spiritScale = 0;
  const scaleOf = (p: Prop) => (p.s && (!p.st || p.st === "ETechPower") ? p.s : 0);
  for (const k of INSTANT_DAMAGE)
    if (has(k)) {
      const d = val(P(k), ctx.sp);
      if (d > 0) {
        damage += d;
        spiritScale += scaleOf(P(k)!);
        notes.push(`${k} ${d.toFixed(0)}`);
      }
    }
  const max = first(props, MAX_DAMAGE);
  if (max) {
    const d = val(max[1], ctx.sp);
    if (d > damage) {
      notes.push(`${max[0]} ${d.toFixed(0)}`);
      damage = d;
      spiritScale = scaleOf(max[1]);
    }
  }
  if (has("PulseDamage")) {
    const interval = val(P("PulseInterval"), 0) || 1;
    const pulses = Math.max(1, Math.round((duration(P("AbilityDuration"), ctx) || interval) / interval));
    const d = val(P("PulseDamage"), ctx.sp) * pulses;
    damage += d;
    spiritScale += scaleOf(P("PulseDamage")!) * pulses;
    notes.push(`PulseDamage x${pulses} ${d.toFixed(0)}`);
  }

  const durProp = first(props, DOT_DURATION);
  const dotDur = Math.min(10, durProp ? duration(durProp[1], ctx) : 3) || 3;
  let dot: Action["dot"] = null;
  const dps = first(props, DPS.filter((k) => k !== "MaxHealthPercentAsDPS"));
  if (dps) {
    const v = val(dps[1], ctx.sp);
    dot = { dps: v, duration: dotDur };
    notes.push(`${dps[0]} ${v.toFixed(0)}/s for ${dotDur.toFixed(1)}s`);
  }
  let pctDot: Action["pctDot"] = null;
  const pctKey = first(props, ["MaxHealthPercentAsDPS", "DotHealthPercent"]);
  if (pctKey) {
    const v = val(pctKey[1], ctx.sp) / 100;
    pctDot = { pct: v, duration: dotDur };
    notes.push(`${pctKey[0]} ${(v * 100).toFixed(1)}%/s for ${dotDur.toFixed(1)}s`);
  }

  // ---- crowd control ----
  const cc = (keys: string[], scale = 1) => {
    const f = first(props, keys);
    if (!f) return 0;
    const d = duration(f[1], ctx) * scale;
    notes.push(`${f[0]} ${d.toFixed(2)}s`);
    return d;
  };
  // sleep breaks on damage: count roughly half of it as a hard disable
  const stun = cc(["StunDuration", "FreezeDuration", "PetrifyDuration"]) || cc(["SleepDuration"], 0.5);
  const silence = cc(["SilenceDuration"]);
  const disarm = cc(["DisarmDuration"]);

  // ---- debuffs on the target ----
  const neg = (k: string) => (has(k) ? Math.min(0, val(P(k), ctx.sp)) / 100 : 0);
  const debuff: Debuff = {
    ...ZERO_DEBUFF,
    bulletResist: neg("BulletResistReduction") + neg("BulletArmorReduction"),
    spiritResist: neg("TechArmorDamageReduction") + neg("MagicResistReduction"),
    fireRateSlow: has("FireRateSlow") ? val(P("FireRateSlow"), 0) / 100 : 0,
    healReduction: -Math.min(neg("HealAmpReceivePenaltyPercent"), 0),
    outgoingDamage: neg("OutgoingDamagePenaltyPercent") + neg("TechDamageReduction"),
    slow: Math.max(val(P("SlowPercent"), 0), val(P("MovementSpeedSlow"), 0)) / 100,
  };
  debuff.duration =
    duration((first(props, ["BulletResistReductionDuration", "ResistReductionDuration", "DebuffDuration", "SlowDuration", "AbilityDuration"]) ?? [])[1], ctx) || 5;
  const hasDebuff = debuff.bulletResist || debuff.spiritResist || debuff.fireRateSlow || debuff.healReduction || debuff.outgoingDamage || debuff.slow;
  if (hasDebuff) notes.push("debuff " + describeDebuff(debuff));

  // ---- self sustain ----
  let heal = 0;
  let hot: Action["hot"] = null;
  heal = val(P("HealAmount"), ctx.sp) + val(P("HealOnActivate"), ctx.sp);
  if (heal > 0) notes.push(`heal ${heal.toFixed(0)}`);
  const total = first(props, ["TotalHealthRegen"]);
  if (total) {
    const d = val(P("RegenDuration"), 0) || 5;
    hot = { hps: val(total[1], ctx.sp) / d, duration: d };
    notes.push(`heal ${val(total[1], ctx.sp).toFixed(0)} over ${d}s`);
  }
  const hps = first(props, ["HealingPerSecond", "BeamHealPerSecond", "HealRegen"]);
  if (hps && !hot) {
    hot = { hps: val(hps[1], ctx.sp), duration: dotDur };
    notes.push(`heal ${hot.hps.toFixed(0)}/s`);
  }
  let barrier: Action["barrier"] = null;
  const bar = first(props, ["CombatBarrier", "AirDropBulletShield", "GuardianWardCombatBarrier", "VexBarrierCombatBarrier"]);
  if (bar) {
    barrier = { amount: val(bar[1], ctx.sp), duration: val(P("BarrierDuration"), 0) || duration(P("BuffDuration"), ctx) || duration(P("AbilityDuration"), ctx) || 6 };
    notes.push(`barrier ${barrier.amount.toFixed(0)}`);
  }

  // ---- self buffs ----
  const buffDur = duration((first(props, ["BuffDuration", "AbilityDuration", "CasterBuffDuration"]) ?? [])[1], ctx);
  const pct = (k: string) => (has(k) ? val(P(k), ctx.sp) / 100 : 0);
  const buff: Buff = {
    ...ZERO_BUFF,
    fireRate: pct("BonusFireRate") + pct("ActiveBonusFireRate") + pct("ActivatedFireRate"),
    weaponDamage: pct("WeaponDamageBonus") + pct("BonusDamagePercent"),
    bulletResist: pct("BuffBulletResist") + (buffDur && P("BulletResist")?.c ? pct("BulletResist") : 0),
    spiritResist: pct("BuffTechResist") + (buffDur && P("TechResist")?.c ? pct("TechResist") : 0),
    spiritPower: (has("BonusSpirit") && P("BonusSpirit")!.c ? val(P("BonusSpirit"), 0) : 0) + (P("SpiritPower")?.c ? val(P("SpiritPower"), 0) : 0),
    evasion: Math.max(pct("EvasionPercent"), pct("WhirlwindEvasionChance")),
    bulletLifesteal: pct("ActiveBonusLifesteal"),
    spiritLifesteal: P("AbilityLifestealPercentHero")?.c ? pct("AbilityLifestealPercentHero") : 0,
    spiritPerBullet: has("MagicDamagePerBullet") ? val(P("MagicDamagePerBullet"), ctx.sp) : 0,
    duration: buffDur || 5,
  };
  const hasBuff = buff.fireRate || buff.weaponDamage || buff.bulletResist || buff.spiritResist || buff.spiritPower || buff.evasion || buff.bulletLifesteal || buff.spiritPerBullet;
  if (hasBuff) notes.push("buff " + describeBuff(buff));

  const noEffect = !(damage > 0 || dot || pctDot || stun || silence || disarm || hasDebuff || heal || hot || barrier || hasBuff);
  const passive = !P("AbilityCooldown") || noEffect;
  const offensive = damage > 0 || dot || pctDot || stun || silence || disarm || hasDebuff;
  const trigger: Action["trigger"] = offensive ? "offensive" : heal || hot || barrier ? "defensive" : "buff";
  const cdProp = P("AbilityCooldown");
  const cooldown = Math.max(0.5, (cdProp ? cdProp.v : 10) * cdMult);
  const charges = Math.max(1, P("AbilityCharges")?.v ?? 1);
  const channel = Math.min(4, val(P("AbilityChannelTime"), 0));
  const aoe = AOE.some(has);
  const castRange = val(P("AbilityCastRange"), 0);

  return {
    ...base,
    trigger,
    cooldown,
    charges,
    castDelay: val(P("AbilityCastDelay"), 0),
    channel,
    aoe,
    // targeted (cast range, no radius) abilities are point-and-click in Deadlock more often than not
    skillshot: !(castRange > 0 && !aoe),
    damage,
    spiritScale,
    dot,
    pctDot,
    stun,
    silence,
    disarm,
    debuff: hasDebuff ? debuff : null,
    heal,
    hot,
    barrier,
    buff: hasBuff ? buff : null,
    passive,
    hasCooldown: !!P("AbilityCooldown"),
    notes,
  };
}

export function describeDebuff(d: Debuff) {
  const parts: string[] = [];
  if (d.bulletResist) parts.push(`${(d.bulletResist * 100).toFixed(0)}% bullet res`);
  if (d.spiritResist) parts.push(`${(d.spiritResist * 100).toFixed(0)}% spirit res`);
  if (d.fireRateSlow) parts.push(`-${(d.fireRateSlow * 100).toFixed(0)}% fire rate`);
  if (d.healReduction) parts.push(`-${(d.healReduction * 100).toFixed(0)}% healing`);
  if (d.outgoingDamage) parts.push(`${(d.outgoingDamage * 100).toFixed(0)}% damage`);
  if (d.slow) parts.push(`${(d.slow * 100).toFixed(0)}% slow`);
  return parts.join(", ") + ` (${d.duration.toFixed(1)}s)`;
}

export function describeBuff(b: Buff) {
  const parts: string[] = [];
  if (b.fireRate) parts.push(`+${(b.fireRate * 100).toFixed(0)}% fire rate`);
  if (b.weaponDamage) parts.push(`+${(b.weaponDamage * 100).toFixed(0)}% weapon dmg`);
  if (b.bulletResist) parts.push(`+${(b.bulletResist * 100).toFixed(0)}% bullet res`);
  if (b.spiritResist) parts.push(`+${(b.spiritResist * 100).toFixed(0)}% spirit res`);
  if (b.spiritPower) parts.push(`+${b.spiritPower.toFixed(0)} spirit`);
  if (b.evasion) parts.push(`${(b.evasion * 100).toFixed(0)}% evasion`);
  if (b.bulletLifesteal) parts.push(`+${(b.bulletLifesteal * 100).toFixed(0)}% lifesteal`);
  if (b.spiritPerBullet) parts.push(`+${b.spiritPerBullet.toFixed(0)} spirit dmg/bullet`);
  if (b.immune) parts.push("immune");
  if (b.reflect) parts.push(`reflect ${(b.reflect * 100).toFixed(0)}%`);
  return parts.join(", ") + ` (${b.duration.toFixed(1)}s)`;
}

/**
 * Escape tools, hand-picked: the API has no "this is a dash" flag, and
 * guessing from property names is noisy (GroundDashReductionPercent is a
 * debuff). Value = fraction of the running-away time one cast covers.
 * Keys are ability / item names (lower case).
 */
export const ESCAPE_TOOLS: Record<string, number> = {
  // hero abilities
  "air drop": 0.8, // Ivy: fly off
  "stone form": 0.35, // Ivy: invulnerable, then drop out
  "smoke bomb": 0.7, // Haze: invisible
  "flame dash": 0.5,
  "disengaging sigil": 0.5,
  "flawless advance": 0.35,
  "rising ram": 0.4,
  "leaping slash": 0.4,
  "return to shadows": 0.6,
  "rain of arrows": 0.5,
  grapple: 0.6,
  "sanguine retreat": 0.6,
  traveler: 1,
  "leech therapy": 0.3,
  "slice and dice": 0.4,
  "kingside knight": 0.4,
  flight: 0.6,
  "shoulder charge": 0.35,
  "goo ball": 0.6,
  "project mind": 1,
  "enchanter's satchel": 0.4,
  burrow: 0.5,
  "ice path": 0.6,
  "bounce pad": 0.5,
  slither: 0.5,
  "quantum entanglement": 0.4,
  doorway: 0.5,
  // items
  "warp stone": 0.6,
  "majestic leap": 0.6,
  "magic carpet": 0.5,
  "shadow weave": 0.6,
  fleetfoot: 0.3,
  unstoppable: 0.25,
  "dispel magic": 0.15,
};

/** abilities that make the caster invulnerable for their duration */
const INVULNERABLE = new Set(["stone form", "enchanter's satchel"]);

/** tag an action as an escape tool; pure movement/stealth becomes an "escape"-only action */
function markEscape(a: Action, name: string, props: Props, ctx: Ctx) {
  const key = name.toLowerCase();
  if (INVULNERABLE.has(key)) {
    a.buff = { ...(a.buff ?? ZERO_BUFF), immune: true, duration: duration(props.AbilityDuration, ctx) || 2 };
    a.notes.push(`invulnerable ${a.buff.duration.toFixed(1)}s`);
    a.passive = false;
  }
  const esc = ESCAPE_TOOLS[key];
  if (!esc) return;
  a.escape = esc;
  a.notes.push(`movement: ${Math.round(esc * 100)}% of a getaway, or closes on a runner`);
  if (a.passive || a.trigger === "buff") {
    a.trigger = "escape";
    a.passive = false;
  }
}

export function abilityAction(owned: OwnedAbility, stats: Stats): Action {
  // items imbued into this ability add to its own spirit power, duration and cooldown reduction
  const im = owned.imbued;
  const cdr = 1 - (1 - stats.cdr) * (im?.cdr ?? []).reduce((m, r) => m * (1 - r), 1);
  const ctx: Ctx = { sp: stats.spiritPower + (im?.spiritPower ?? 0), durationBonus: stats.durationBonus + (im?.durationBonus ?? 0), cdr };
  const cdProp = owned.props.AbilityCooldown;
  const cdMult = (cdProp?.st === "ETechCooldown" || !cdProp?.st ? 1 - cdr : 1) * (owned.ability.ult ? 1 - stats.ultCdr : 1);
  const a = readAction(
    { key: `a${owned.ability.id}`, name: owned.ability.name, image: owned.ability.image, kind: "ability", ult: owned.ability.ult },
    owned.props,
    ctx,
    cdMult,
  );
  if (a.charges > 1) a.charges += stats.bonusCharges + (im?.charges ?? 0);
  else if (im?.chargesNonCharge) a.charges += im.chargesNonCharge;
  if (im) a.notes.push(`imbued: ${im.items.map((i) => i.name).join(", ")}`);
  markEscape(a, owned.ability.name, owned.props, ctx);
  return a;
}

// ---------------------------------------------------------------------------
// Items

/** Passive item behaviours the engine checks on hits (see engine.ts). */
export interface Procs {
  /** bonus spirit damage on next ability hit, cooldown */
  mysticBurst?: { damage: number; minDamage: number; cd: number };
  tankbuster?: { damage: number; currentHpPct: number; minDamage: number; cd: number };
  mysticShot?: { damage: number; cd: number };
  mercurial?: { damage: number; cd: number };
  tesla?: { chance: number; damage: number; chains: number };
  toxic?: { pct: number; duration: number; shotsToProc: number; healReduction: number };
  headshot?: { damage: number; cd: number; healPct: number };
  spiritBurn?: { threshold: number; dps: number; duration: number; healReduction: number };
  escalating?: { perStack: number; maxStacks: number };
  tormentPulse?: { damage: number; interval: number };
  luckyShot?: { chance: number; critBonus: number };
  ricochet?: { pct: number; targets: number };
  berserker?: { perStack: number; maxStacks: number; damageToStack: number };
  siphon?: { pct: number; cd: number };
  haunting?: { pct: number; cd: number };
  crippling?: Debuff;
  inhibitor?: { shotsToProc: number; debuff: Debuff };
  silencer?: { shotsToProc: number; silence: number };
  /** below LifeThreshold%: bonus weapon damage (Hollow Point / Opening Rounds read enemy hp) */
  enemyLowBonus?: number;
  selfLowFireRate?: { threshold: number; fireRate: number; weaponDamage: number }; // Battle Vest / Frenzy
  lowHpResist?: { threshold: number; bullet: number; spirit: number };
  cheatDeath?: { duration: number; cd: number };
  spellbreaker?: { threshold: number; reduction: number; cd: number };
  plated?: { reduction: number };
  barrierOnDamage: { threshold: number; amount: number; duration: number; cd: number; buff: Partial<Buff> }[];
  /** passive on-hit debuffs from weapon items (shredders, slowing bullets...) */
  bulletDebuffs: Debuff[];
  /** passive debuffs applied by spirit damage */
  spiritDebuffs: Debuff[];
  /** intensifying mag / burst fire etc: uptime-weighted always-on bonus */
  combatBuff: Buff;
  closeRange: boolean;
  /** per-target stacking flat bullet damage (Haze's Fixation and similar) */
  stackingBullet?: { perStack: number; maxStacks: number; headshotStacks: number; duration: number };
}

/** Items whose actives are handled as Actions with these overrides. */
const ITEM_ACTION_OVERRIDES: Record<string, (a: Action, it: Item, ctx: Ctx) => void> = {
  upgrade_self_bubble: (a) => ((a.trigger = "defensive"), (a.buff = { ...ZERO_BUFF, immune: true, duration: 3.5 })), // Ethereal Shift
  upgrade_warp_stone: (a) => ((a.trigger = "defensive"), (a.buff = { ...ZERO_BUFF, bulletResist: 0.3, duration: 6 })),
  upgrade_metal_skin: (a, it, ctx) =>
    ((a.trigger = "defensive"), (a.buff = { ...ZERO_BUFF, bulletResist: 0.9, duration: duration(it.props.AbilityDuration, ctx) || 3.5 })),
  upgrade_reduce_debuff_duration: (a) => (a.trigger = "defensive"), // Dispel Magic
  upgrade_unstoppable: (a) => (a.trigger = "defensive"),
  upgrade_rescue_beam: (a) => ((a.trigger = "defensive"), (a.hot = { hps: 0.2 * 600 / 2.5, duration: 2.5 })),
  upgrade_celestial_guidance: (a, it) => ((a.trigger = "defensive"), (a.heal = Math.max(it.props.MinHeal?.v ?? 400, 0))),
  upgrade_fury_trance: (a, it, ctx) =>
    ((a.trigger = "buff"), (a.buff = { ...ZERO_BUFF, fireRate: (it.props.ActiveBonusFireRate?.v ?? 30) / 100, duration: duration(it.props.AbilityDuration, ctx) || 6 })),
  upgrade_surging_power: (a, it, ctx) =>
    ((a.trigger = "buff"),
    (a.buff = { ...ZERO_BUFF, fireRate: (it.props.ActiveBonusFireRate?.v ?? 34) / 100, bulletLifesteal: (it.props.ActiveBonusLifesteal?.v ?? 75) / 100, duration: duration(it.props.AbilityDuration, ctx) || 5 })),
  upgrade_target_stun: (a) => ((a.stun = 0.5), (a.castDelay = 2), (a.skillshot = false)), // Knockdown
  upgrade_greater_withering_whip: (a, it, ctx) => ((a.disarm = duration(it.props.AbilityDuration, ctx) || 4), (a.skillshot = false)), // Disarming Hex
  upgrade_targeted_silence: (a, it, ctx) => (a.silence = duration(it.props.AbilityDuration, ctx) || 3),
  upgrade_focus_lens: (a, it, ctx) => {
    a.damage = 0;
    a.skillshot = false;
    a.debuff = { ...ZERO_DEBUFF, spiritResist: -0.09, duration: 12 };
    a.pctDot = { pct: ((it.props.PercentDamage?.v ?? 35) / 100) * 0.4 / (duration(it.props.AbilityDuration, ctx) || 4.5), duration: duration(it.props.AbilityDuration, ctx) || 4.5 };
  },
  upgrade_ability_refresher: (a) => ((a.trigger = "offensive"), (a.notes = ["resets ability cooldowns"])),
  upgrade_ability_power_shard: (a) => (a.trigger = "offensive"), // Echo Shard: target + cooldown set in makeKit
  upgrade_glitch: (a) => ((a.debuff = { ...ZERO_DEBUFF, outgoingDamage: -0.25, duration: 3.25 }), (a.silence = 3.25), (a.skillshot = false)), // Cursed Relic
  upgrade_mystical_piano: (a) => (a.stun = 2),
  upgrade_unstable_concoction: (a) => ((a.trigger = "buff"), (a.buff = { ...ZERO_BUFF, weaponDamage: 1.5, spiritPower: 150, duration: 4 })),
  upgrade_colossus: (a) => ((a.trigger = "defensive"), (a.buff = { ...ZERO_BUFF, bulletResist: 0.35, spiritResist: 0.35, duration: 7 })),
  upgrade_infuser: (a, it) => ((a.trigger = "buff"), (a.buff = { ...ZERO_BUFF, spiritPower: it.props.BonusSpirit?.v ?? 30, spiritLifesteal: 0.75, duration: 7 })),
  upgrade_return_fire: (a) => ((a.trigger = "defensive"), (a.buff = { ...ZERO_BUFF, reflect: 0.65, duration: 6.5 }), a.notes.push("reflects 65% of bullet damage")),
  upgrade_magic_carpet: (a) => (a.trigger = "buff"),
  upgrade_split_shot: (a) => ((a.trigger = "buff"), (a.buff = { ...ZERO_BUFF, weaponDamage: 0.3, duration: 5 })),
  upgrade_dps_aura: (a) => ((a.trigger = "buff"), (a.buff = { ...ZERO_BUFF, fireRate: 0.26, duration: 7 })), // Heroic Aura
  upgrade_blood_tribute: (a) => ((a.trigger = "buff"), (a.buff = { ...ZERO_BUFF, fireRate: 0.35, duration: 30 })),
  upgrade_capacitor: (a) => ((a.trigger = "offensive"), (a.damage = 100)),
  upgrade_shrink_ray: (a) => ((a.trigger = "offensive"), (a.debuff = { ...ZERO_DEBUFF, outgoingDamage: -0.2, duration: 8 }), (a.skillshot = false)),
  upgrade_goose_egg: (a) => (a.trigger = "buff"),
  upgrade_cloaking_device_active: (a) => (a.trigger = "buff"),
  upgrade_rocket_booster: (a) => (a.trigger = "buff"),
  upgrade_fleetfoot_boots: (a) => (a.trigger = "buff"),
  upgrade_non_player_bonus_sacrifice: (a) => (a.trigger = "buff"),
};

/** Items with no combat value in this model (mobility, farming...): skipped as actions */
const IGNORED_ACTIVES = new Set(["upgrade_goose_egg", "upgrade_non_player_bonus_sacrifice"]);

export function itemActions(items: Item[], stats: Stats): Action[] {
  const ctx: Ctx = { sp: stats.spiritPower, durationBonus: stats.durationBonus, cdr: 0 };
  const out: Action[] = [];
  for (const it of items) {
    if (!it.active || IGNORED_ACTIVES.has(it.className)) continue;
    const a = readAction({ key: `i${it.id}`, name: it.name, image: it.image, kind: "item", ult: false, special: it.className }, it.props, ctx, 1 - stats.itemCdr);
    // passive stats on actives were already applied by the stat sheet
    a.skillshot = a.skillshot && a.aoe;
    const override = ITEM_ACTION_OVERRIDES[it.className];
    if (override) {
      override(a, it, ctx);
      a.passive = false;
    }
    markEscape(a, it.name, it.props, ctx);
    out.push(a);
  }
  return out;
}

export function itemProcs(items: Item[], stats: Stats): Procs {
  const sp = stats.spiritPower;
  const procs: Procs = {
    barrierOnDamage: [],
    bulletDebuffs: [],
    spiritDebuffs: [],
    combatBuff: { ...ZERO_BUFF, duration: Infinity },
    closeRange: false,
  };
  const V = (it: Item, k: string, d = 0) => (it.props[k] ? val(it.props[k], sp) : d);
  for (const it of items) {
    switch (it.className) {
      case "upgrade_magic_burst":
        procs.mysticBurst = { damage: V(it, "Damage", 40), minDamage: V(it, "MinimumDamage", 80), cd: V(it, "AbilityCooldown", 14) };
        break;
      case "upgrade_magic_shock":
        procs.tankbuster = { damage: V(it, "Damage", 40), currentHpPct: V(it, "CurrentHealthDamage", 7.5) / 100, minDamage: V(it, "MinimumDamage", 165), cd: V(it, "AbilityCooldown", 14) };
        break;
      case "upgrade_crackshot":
        procs.mysticShot = { damage: V(it, "ProcBonusMagicDamage", 40), cd: V(it, "AbilityCooldown", 8) };
        break;
      case "upgrade_quick_silver":
      case "upgrade_ethereal_bullets":
        procs.mercurial = { damage: Math.max(procs.mercurial?.damage ?? 0, V(it, "Damage", 44)), cd: V(it, "AbilityCooldown", 15) };
        if (it.className === "upgrade_ethereal_bullets") procs.combatBuff.spiritPerBullet += V(it, "BulletsBonusMagicDamage", 20) * 0.5;
        break;
      case "upgrade_chain_lightning":
      case "upgrade_capacitor":
        procs.tesla = {
          chance: Math.max(procs.tesla?.chance ?? 0, V(it, "ProcChance", 15) / 100),
          damage: Math.max(procs.tesla?.damage ?? 0, V(it, "DamagePerChain", 33)),
          chains: V(it, "ChainCount", 4),
        };
        break;
      case "upgrade_toxic_bullets":
        procs.toxic = { pct: V(it, "DotHealthPercent", 1.9) / 100, duration: V(it, "DotDuration", 4), shotsToProc: Math.ceil(100 / V(it, "BuildUpPerShot", 1.28)), healReduction: 0.4 };
        break;
      case "upgrade_headshot_booster":
      case "upgrade_headhunter":
        procs.headshot = {
          damage: Math.max(procs.headshot?.damage ?? 0, V(it, "HeadShotBonusDamage", 45)),
          cd: V(it, "AbilityCooldown", 9),
          healPct: Math.max(procs.headshot?.healPct ?? 0, V(it, "HealPercentPerHeadshot", 0) / 100),
        };
        break;
      case "upgrade_spirit_burn":
        procs.spiritBurn = { threshold: V(it, "DamageThreshold", 500), dps: V(it, "DPS", 24), duration: V(it, "DebuffDuration", 7), healReduction: 0.7 };
        break;
      case "upgrade_escalating_exposure":
        procs.escalating = { perStack: V(it, "MagicIncreasePerStack", 4.5) / 100, maxStacks: V(it, "MaxStacks", 12) };
        procs.spiritDebuffs.push({ ...ZERO_DEBUFF, spiritResist: -0.08, duration: 12 });
        break;
      case "upgrade_tech_damage_pulse":
        procs.tormentPulse = { damage: V(it, "DamagePulseAmount", 25), interval: V(it, "AbilityCooldown", 1.4) };
        break;
      case "upgrade_critshot":
        procs.luckyShot = { chance: V(it, "ProcChance", 25) / 100, critBonus: V(it, "CritDamagePercent", 100) / 100 };
        break;
      case "upgrade_ricochet":
        procs.ricochet = { pct: V(it, "RicochetDamagePercent", 65) / 100, targets: V(it, "RicochetTargets", 2) };
        break;
      case "upgrade_berserker":
        procs.berserker = { perStack: V(it, "WeaponPowerPerStack", 7) / 100, maxStacks: V(it, "MaxStacks", 10), damageToStack: V(it, "DamageToStack", 120) };
        break;
      case "upgrade_siphon_bullets":
        procs.siphon = { pct: V(it, "HealthStealPctHero", 2.5) / 100, cd: V(it, "ProcCooldown", 1.2) };
        break;
      case "upgrade_eldritch_shot":
        procs.haunting = { pct: V(it, "HealthPctDamage", 10) / 100, cd: V(it, "AbilityCooldown", 2.5) };
        break;
      case "upgrade_banshee_slugs":
        procs.crippling = { ...ZERO_DEBUFF, bulletResist: -0.16, spiritResist: -0.16, healReduction: 0.4, duration: 12 };
        break;
      case "upgrade_headshot_booster2":
        procs.crippling ??= { ...ZERO_DEBUFF, bulletResist: -0.12, duration: 12 };
        break;
      case "upgrade_inhibitor":
        procs.inhibitor = { shotsToProc: Math.ceil(100 / V(it, "BuildUpPerShot", 0.77)), debuff: { ...ZERO_DEBUFF, outgoingDamage: -0.3, healReduction: 0.4, duration: 5 } };
        break;
      case "upgrade_proc_silence":
        procs.silencer = { shotsToProc: Math.ceil(100 / V(it, "BuildUpPerShot", 1.04)), silence: V(it, "SilenceDuration", 2.5) };
        break;
      case "upgrade_hollow_point_rounds":
        procs.combatBuff.weaponDamage += (V(it, "BaseAttackDamagePercent", 35) / 100) * 0.6; // above 65% hp ~60% of a fight
        procs.bulletDebuffs.push({ ...ZERO_DEBUFF, bulletResist: -0.1, duration: 8 });
        break;
      case "upgrade_pristine_emblem":
        procs.enemyLowBonus = (procs.enemyLowBonus ?? 0) + V(it, "BaseAttackDamagePercentBonus", 25) / 100;
        break;
      case "upgrade_regenerating_bullet_shield":
        procs.selfLowFireRate = { threshold: 0.65, fireRate: 0.07, weaponDamage: 0.22 };
        break;
      case "upgrade_fervor":
        procs.selfLowFireRate = { threshold: 0.5, fireRate: 0.4, weaponDamage: 0 };
        break;
      case "upgrade_improved_bullet_armor":
        procs.lowHpResist = { threshold: 0.5, bullet: 0.15, spirit: procs.lowHpResist?.spirit ?? 0 };
        break;
      case "upgrade_tech_purge":
        procs.lowHpResist = { threshold: 0.5, bullet: procs.lowHpResist?.bullet ?? 0, spirit: 0.15 };
        break;
      case "upgrade_cheat_death":
        procs.cheatDeath = { duration: V(it, "DeathImmunityDuration", 4.5), cd: V(it, "AbilityCooldown", 105) };
        break;
      case "upgrade_spellbreaker":
        procs.spellbreaker = { threshold: V(it, "DamageThreshold", 175), reduction: V(it, "SpiritDamageReductionProc", 65) / 100, cd: V(it, "AbilityCooldown", 9) };
        break;
      case "upgrade_deflecting_armor":
        procs.plated = { reduction: 0.3 * 0.5 };
        break;
      case "upgrade_spirit_bubble":
      case "upgrade_weapon_shielding":
      case "upgrade_vex_barrier":
      case "upgrade_auto_cleanse":
      case "upgrade_cloak_of_opportunity":
      case "upgrade_diviners_kevlar": {
        const barrierProp = it.props.CombatBarrier ?? it.props.VexBarrierCombatBarrier;
        procs.barrierOnDamage.push({
          threshold: V(it, "DamageThreshold", it.className === "upgrade_diviners_kevlar" ? 0 : 200),
          amount: barrierProp ? val(barrierProp, sp) : 300,
          duration: V(it, "BarrierDuration", 0) || V(it, "BuffDuration", 0) || V(it, "AbilityDuration", 8),
          cd: V(it, "AbilityCooldown", 45),
          buff: {
            bulletResist: it.className === "upgrade_weapon_shielding" ? 0.18 : 0,
            spiritResist: it.className === "upgrade_spirit_bubble" ? 0.15 : 0,
            spiritPower: it.className === "upgrade_diviners_kevlar" ? 40 : 0,
          },
        });
        break;
      }
      case "upgrade_intensifying_clip":
        procs.combatBuff.weaponDamage += 0.45 * 0.6;
        break;
      case "upgrade_burst_fire":
        procs.combatBuff.fireRate += 0.32 * 0.4;
        break;
      case "upgrade_kinetic_sash":
        procs.combatBuff.fireRate += 0.25 * 0.5;
        break;
      case "upgrade_active_reload":
        procs.combatBuff.fireRate += 0.25 * 0.5;
        procs.combatBuff.bulletLifesteal += 0.16 * 0.5;
        break;
      case "upgrade_reinforcing_casings":
        procs.combatBuff.bulletResist += 0.2;
        break;
      case "upgrade_arcane_surge":
        procs.combatBuff.spiritPower += 20 * 0.6;
        break;
      case "upgrade_counterspell":
        procs.combatBuff.spiritPower += 20 * 0.3;
        break;
      case "upgrade_bulletshredimbue":
        procs.combatBuff.weaponDamage += 0.2 * 0.5;
        break;
      case "upgrade_magic_storm":
        procs.combatBuff.fireRate += 0.2 * 0.5;
        break;
      case "upgrade_close_quarter_combat":
      case "upgrade_close_range":
        procs.closeRange = true;
        break;
    }
    // generic passive on-hit debuffs (shred, anti-heal, fire-rate and movement slows) from items.
    // Melee items are skipped: melee isn't simulated.
    if (!it.active && !SPECIAL_DEBUFF_ITEMS.has(it.className) && !MELEE_ITEMS.has(it.className)) {
      const d: Debuff = { ...ZERO_DEBUFF, duration: V(it, "DebuffDuration", 0) || V(it, "SlowDuration", 0) || V(it, "AbilityDuration", 0) || V(it, "FireRateSlowDuration", 0) || 5 };
      const neg = (k: string) => (it.props[k] ? Math.min(0, it.props[k].v) / 100 : 0);
      d.bulletResist = neg("BulletArmorReduction") + neg("BulletResistReduction");
      d.spiritResist = neg("TechArmorDamageReduction") + neg("MagicResistReduction");
      d.fireRateSlow = it.props.FireRateSlow ? it.props.FireRateSlow.v / 100 : 0;
      d.healReduction = it.props.HealAmpReceivePenaltyPercent ? -it.props.HealAmpReceivePenaltyPercent.v / 100 : 0;
      d.slow = Math.max(it.props.SlowPercent?.v ?? 0, it.props.MovementSpeedSlow?.v ?? 0) / 100;
      // build-up slows (Slowing Bullets, Weighted Shots) only proc after a stream of hits: about half uptime
      if (it.props.BuildUpPerShot) d.slow *= 0.5;
      if (d.bulletResist || d.spiritResist || d.fireRateSlow || d.healReduction || d.slow) (it.slot === "spirit" ? procs.spiritDebuffs : procs.bulletDebuffs).push(d);
    }
  }
  return procs;
}

/** items whose on-hit debuffs have their own handlers above */
const SPECIAL_DEBUFF_ITEMS = new Set([
  "upgrade_hollow_point_rounds", "upgrade_banshee_slugs", "upgrade_headshot_booster2", "upgrade_inhibitor", "upgrade_toxic_bullets", "upgrade_escalating_exposure",
]);
const MELEE_ITEMS = new Set(["upgrade_boxing_glove", "upgrade_crushing_fists", "upgrade_lifestrike_gauntlets", "upgrade_melee_charge", "upgrade_acolytes_glove", "upgrade_spirit_snatch", "upgrade_runed_gauntlets", "upgrade_melee_rebuttal"]);

/** Everything the engine needs for one fighter, precomputed once per loadout. */
export interface Kit {
  loadout: Loadout;
  /** what the AI can cast */
  actions: Action[];
  /** every unlocked hero ability as read (incl. passives), for display */
  abilityActions: Action[];
  procs: Procs;
}

export function makeKit(loadout: Loadout): Kit {
  const unlocked = loadout.abilities.filter((a) => a.unlocked);
  const abilityActions = unlocked.map((a) => abilityAction(a, loadout.stats));
  const procs = itemProcs(loadout.items, loadout.stats);
  for (const a of unlocked) {
    const p = a.props;
    if (p.DamageBonusFixedPerStack) {
      procs.stackingBullet = {
        perStack: p.DamageBonusFixedPerStack.v,
        maxStacks: p.MaxStacks?.v ?? 40,
        headshotStacks: p.HeadshotStacks?.v ?? 1,
        duration: p.AbilityDuration?.v ?? 6,
      };
      const shown = abilityActions.find((x) => x.key === `a${a.ability.id}`);
      if (shown) {
        shown.passiveModelled = true;
        shown.notes = [`+${procs.stackingBullet.perStack} bullet damage per stack on the same target, up to ${procs.stackingBullet.maxStacks} stacks`];
      }
    }
  }
  const items = itemActions(loadout.items, loadout.stats);
  // Echo Shard resets its imbued ability; its own cooldown grows by that ability's cooldown
  for (const a of items) {
    if (a.special !== "upgrade_ability_power_shard") continue;
    const id = Number(a.key.slice(1));
    const target = abilityActions.find((x) => x.key === `a${loadout.imbues[id]}`);
    if (!target) continue;
    a.imbueTarget = target.key;
    a.cooldown += target.cooldown * ((loadout.items.find((i) => i.id === id)?.props.ImbuedCooldownMultiplier?.v ?? 100) / 100);
    a.notes = [`resets ${target.name}'s cooldown`];
  }
  const actions = [...abilityActions, ...items].filter((a) => !a.passive);
  return { loadout, actions, abilityActions, procs };
}
