// Fixed-timestep combat simulation between two teams of fighters.
//
// What is modelled: gun DPS (fire rate, magazine, reload, pellets, falloff by
// engagement distance, accuracy, headshots), weapon/spirit/vitality stats,
// resist stacking and shred, lifesteal and anti-heal, ability and active-item
// casts (damage, DoTs, stuns/silences/disarms, heals, barriers, self buffs)
// and the major passive item procs, plus disengaging: hurt fighters try to
// get away and either escape or get caught (tuned against real matches, see
// scripts/calibrate.ts). What isn't: real movement, positioning beyond a
// single engagement distance, cover, melee, parries, minions and objectives.
import type { Action, Buff, Debuff, Kit } from "./effects";
import type { Rng } from "./rng";

export interface Skill {
  /** fraction of bullets that hit at close range */
  accuracy: number;
  /** fraction of hits that are headshots */
  headshot: number;
  /** chance a skillshot ability lands */
  abilityHit: number;
  /** average seconds before using a ready ability */
  reaction: number;
}

export const DEFAULT_SKILL: Skill = { accuracy: 0.55, headshot: 0.15, abilityHit: 0.7, reaction: 0.6 };

/** Behaviour knobs fitted to real match data per rank band (public/data/calibration.json). */
export interface SimParams {
  /** effective-HP fraction below which a fighter thinks about leaving */
  fleeHp: number;
  /** chance they try (checked once per second while low and not about to win) */
  fleeChance: number;
  /** seconds of running needed to get out of range */
  fleeTime: number;
  /** fraction of incoming damage that still lands while running */
  fleeDamage: number;
  /** fraction of damage-over-time ticks that land (people walk out of zones) */
  dotUptime: number;
  /** a team whose total effective HP falls below this fraction of the enemy's starts backing off (0 = never) */
  teamRetreat: number;
  /** outnumbered fighters leave earlier: fleeHp x (enemies / allies) ^ this */
  outnumberedFear: number;
  /** bigger fights are messier (cover, spreading out, switching targets):
   *  damage x 1 / (1 + groupPressure * log2(fighters / 2)) */
  groupPressure: number;
  /** each extra pursuer makes running harder: fleeDamage x (1 + chase * (enemies - 1)) */
  chase: number;
}

export const DEFAULT_PARAMS: SimParams = { fleeHp: 0.35, fleeChance: 0.7, fleeTime: 2.5, fleeDamage: 0.5, dotUptime: 0.75, teamRetreat: 0, outnumberedFear: 0, groupPressure: 0, chase: 0 };

/** escape-related item class names: each makes getting away faster */
const MOBILITY_ITEMS: Record<string, number> = {
  upgrade_fleetfoot_boots: 0.85,
  upgrade_warp_stone: 0.75,
  upgrade_rocket_booster: 0.8, // Majestic Leap
  upgrade_magic_carpet: 0.8,
  upgrade_cloaking_device_active: 0.8, // Shadow Weave
  upgrade_veil_walker: 0.9,
  upgrade_sprint_booster: 0.95,
  upgrade_superior_stamina: 0.9,
  upgrade_improved_stamina: 0.95,
  upgrade_cardio_calibrator: 0.95, // Enduring Speed
  upgrade_unstoppable: 0.85,
  upgrade_reduce_debuff_duration: 0.9, // Dispel Magic
};

export interface FighterSpec {
  kit: Kit;
  team: 0 | 1;
  skill: Skill;
  label: string;
  /** the build being evaluated */
  focus?: boolean;
  /** hero mobility from real escape rates (1 = average) */
  mobility?: number;
}

export interface FightOptions {
  /** engagement distance range in meters */
  distance: [number, number];
  maxTime: number;
  /** chance an AoE also catches each other enemy */
  aoeSpread: number;
  params?: SimParams;
}

export interface FighterResult {
  label: string;
  heroId: number;
  team: 0 | 1;
  focus: boolean;
  alive: boolean;
  deathTime: number | null;
  /** got away (alive, left the fight) */
  escaped: boolean;
  /** dropped below 35% HP at some point */
  wentLow: boolean;
  kills: number;
  assists: number;
  bulletDamage: number;
  spiritDamage: number;
  damageTaken: number;
  healing: number;
  hpLeft: number;
}

export interface FightResult {
  /** team still standing after the other was killed or ran (null on timeout) */
  winner: 0 | 1 | null;
  /** team whose every member died */
  wiped: 0 | 1 | null;
  /** on timeout: team with more total HP left (fraction of max) is "ahead" */
  ahead: 0 | 1 | null;
  duration: number;
  distance: number;
  fighters: FighterResult[];
}

const DT = 0.05;
const ASSIST_WINDOW = 8;

interface Timed<T> {
  v: T;
  until: number;
  src?: Fighter;
}

interface ActionState {
  a: Action;
  /** time each charge becomes ready */
  charges: number[];
}

class Fighter {
  hp: number;
  maxHp: number;
  alive = true;
  deathTime: number | null = null;
  barriers: Timed<number>[] = [];
  buffs: Timed<Buff>[] = [];
  debuffs: Timed<Debuff>[] = [];
  dots: Timed<number>[] = []; // spirit dps
  hots: Timed<number>[] = [];
  stunUntil = 0;
  silenceUntil = 0;
  disarmUntil = 0;
  busyUntil = 0; // casting / channeling: no shooting
  immuneUntil = 0;
  nextShot = 0;
  ammo: number;
  clip: number;
  reloadUntil = 0;
  target: Fighter | null = null;
  retargetAt = 0;
  actions: ActionState[];
  firstActionAt: number;
  procReady = new Map<string, number>();
  buildup = new Map<string, number>();
  recentTaken: { t: number; amount: number }[] = [];
  spiritDealtTo = new Map<Fighter, { t: number; amount: number }[]>();
  exposure = new Map<Fighter, number>(); // escalating exposure stacks this fighter applied
  berserkerDamage = 0;
  fleeing = false;
  fleeProgress = 0;
  /** multiplier on params.fleeTime from hero mobility and items */
  fleeMult: number;
  nextFleeCheck = 0;
  escaped = false;
  damagers = new Map<Fighter, number>(); // who hit me, when
  res: FighterResult;

  constructor(
    public spec: FighterSpec,
    rng: Rng,
  ) {
    const s = spec.kit.loadout.stats;
    this.maxHp = s.maxHealth;
    this.hp = this.maxHp;
    const w = spec.kit.loadout.hero.weapon;
    this.clip = Math.max(1, Math.round((w?.clipSize ?? 10) * (1 + s.clipSize) + s.clipSizeFlat));
    this.ammo = this.clip;
    this.actions = spec.kit.actions.map((a) => ({ a, charges: Array(a.charges).fill(0) }));
    this.firstActionAt = rng.range(0.2, 1.5);
    let mob = spec.mobility ?? 1;
    for (const it of spec.kit.loadout.items) mob /= MOBILITY_ITEMS[it.className] ?? 1;
    this.fleeMult = 1 / Math.max(0.3, mob);
    this.nextShot = rng.range(0, 0.4);
    this.res = {
      label: spec.label,
      heroId: spec.kit.loadout.hero.id,
      team: spec.team,
      focus: !!spec.focus,
      alive: true,
      deathTime: null,
      escaped: false,
      wentLow: false,
      kills: 0,
      assists: 0,
      bulletDamage: 0,
      spiritDamage: 0,
      damageTaken: 0,
      healing: 0,
      hpLeft: 1,
    };
  }

  get stats() {
    return this.spec.kit.loadout.stats;
  }
  get procs() {
    return this.spec.kit.procs;
  }
  buffSum<K extends keyof Buff>(k: K): number {
    let x = (this.procs.combatBuff[k] as number) || 0;
    for (const b of this.buffs) x += (b.v[k] as number) || 0;
    return x;
  }
  debuffSum<K extends keyof Debuff>(k: K): number {
    let x = 0;
    for (const d of this.debuffs) x += d.v[k] as number;
    return x;
  }
  barrier() {
    return this.barriers.reduce((s, b) => s + b.v, 0);
  }
  ehpFrac() {
    return (this.hp + this.barrier()) / this.maxHp;
  }
  bulletResist() {
    let r = 1 - (1 - this.stats.bulletResist) * (1 - Math.min(0.9, this.buffSum("bulletResist")));
    const low = this.procs.lowHpResist;
    if (low && this.hp / this.maxHp < low.threshold) r = 1 - (1 - r) * (1 - low.bullet);
    return Math.max(-1, Math.min(0.95, r + this.debuffSum("bulletResist")));
  }
  spiritResist() {
    let r = 1 - (1 - this.stats.spiritResist) * (1 - Math.min(0.9, this.buffSum("spiritResist")));
    const low = this.procs.lowHpResist;
    if (low && this.hp / this.maxHp < low.threshold) r = 1 - (1 - r) * (1 - low.spirit);
    return Math.max(-1, Math.min(0.95, r + this.debuffSum("spiritResist")));
  }
  healMult() {
    return Math.max(0, 1 + this.stats.healAmp - Math.min(1, this.debuffSum("healReduction")));
  }
  spiritPower() {
    return this.stats.spiritPower + this.buffSum("spiritPower");
  }
  /** still taking part: alive and hasn't escaped */
  get inFight() {
    return this.alive && !this.escaped;
  }
  canAct(t: number) {
    return this.inFight && t >= this.stunUntil;
  }
}

export function simulateFight(specs: FighterSpec[], opts: FightOptions, rng: Rng): FightResult {
  const fighters = specs.map((s) => new Fighter(s, rng));
  const distance = rng.range(opts.distance[0], opts.distance[1]);
  const events: { t: number; fn: () => void }[] = [];
  let t = 0;

  const P = opts.params ?? DEFAULT_PARAMS;
  const groupMult = 1 / (1 + (P.groupPressure ?? 0) * Math.log2(Math.max(2, fighters.length) / 2));
  const enemiesOf = (f: Fighter) => fighters.filter((o) => o.inFight && o.spec.team !== f.spec.team);

  function heal(f: Fighter, amount: number) {
    if (!f.alive || amount <= 0) return;
    const h = Math.min(f.maxHp - f.hp, amount * f.healMult());
    f.hp += h;
    f.res.healing += h;
  }

  function addBarrier(f: Fighter, amount: number, duration: number) {
    f.barriers.push({ v: amount, until: t + duration });
  }

  function kill(victim: Fighter, killer: Fighter) {
    const cd = victim.procs.cheatDeath;
    if (cd && (victim.procReady.get("cheatDeath") ?? 0) <= t) {
      victim.procReady.set("cheatDeath", t + cd.cd);
      victim.hp = 1;
      victim.immuneUntil = t + cd.duration;
      return;
    }
    victim.alive = false;
    victim.hp = 0;
    victim.deathTime = t;
    killer.res.kills++;
    for (const [f, when] of victim.damagers) if (f !== killer && t - when <= ASSIST_WINDOW) f.res.assists++;
  }

  /** core damage application; returns damage dealt after mitigation */
  function damage(src: Fighter, tgt: Fighter, raw: number, type: "bullet" | "spirit", opts: { ability?: boolean; proc?: boolean } = {}): number {
    if (!tgt.inFight || raw <= 0) return 0;
    if (t < tgt.immuneUntil && tgt.hp <= 1) return 0;
    if (tgt.buffs.some((b) => b.v.immune)) return 0;
    let amt = raw * groupMult * src.stats.allDamage * Math.max(0, 1 + src.debuffSum("outgoingDamage"));
    if (type === "bullet") {
      amt *= 1 - tgt.bulletResist();
      if (tgt.procs.plated) amt *= 1 - tgt.procs.plated.reduction;
    } else {
      const stacks = src.exposure.get(tgt) ?? 0;
      amt *= (1 - tgt.spiritResist()) * (1 + stacks * (src.procs.escalating?.perStack ?? 0));
      const sb = tgt.procs.spellbreaker;
      if (sb && raw >= sb.threshold && (tgt.procReady.get("spellbreaker") ?? 0) <= t) {
        tgt.procReady.set("spellbreaker", t + sb.cd);
        amt *= 1 - sb.reduction;
      }
    }
    // running away: pursuers land less (distance, cover, broken line of sight)
    if (tgt.fleeing) amt *= Math.min(1, P.fleeDamage * (1 + (P.chase ?? 0) * Math.max(0, enemiesOf(tgt).length - 1)));
    if (amt <= 0) return 0;

    // barriers soak first
    let left = amt;
    for (const b of tgt.barriers) {
      const soak = Math.min(b.v, left);
      b.v -= soak;
      left -= soak;
      if (left <= 0) break;
    }
    tgt.barriers = tgt.barriers.filter((b) => b.v > 0.5);
    tgt.hp -= left;
    tgt.res.damageTaken += amt;
    tgt.damagers.set(src, t);
    tgt.recentTaken.push({ t, amount: amt });
    if (type === "bullet") src.res.bulletDamage += amt;
    else src.res.spiritDamage += amt;

    // lifesteal
    const ls = type === "bullet" ? src.stats.bulletLifesteal + src.buffSum("bulletLifesteal") : src.stats.spiritLifesteal + src.buffSum("spiritLifesteal");
    if (ls > 0) heal(src, amt * ls * (opts.proc ? 0.5 : 1));

    // reflect (Return Fire)
    const reflect = type === "bullet" && !opts.proc ? tgt.buffSum("reflect") : 0;
    if (reflect > 0) damage(tgt, src, amt * reflect, "spirit", { proc: true });

    // berserker stacks on the victim
    if (tgt.procs.berserker) tgt.berserkerDamage += amt;

    // spirit burn: spirit damage dealt to one target within 5s over a threshold
    if (type === "spirit" && src.procs.spiritBurn) {
      const sbn = src.procs.spiritBurn;
      const log = src.spiritDealtTo.get(tgt) ?? [];
      log.push({ t, amount: amt });
      const recent = log.filter((x) => t - x.t <= 5);
      src.spiritDealtTo.set(tgt, recent);
      if (recent.reduce((s, x) => s + x.amount, 0) >= sbn.threshold && (src.procReady.get(`burn${tgt.spec.label}`) ?? 0) <= t) {
        src.procReady.set(`burn${tgt.spec.label}`, t + sbn.duration);
        tgt.dots.push({ v: sbn.dps, until: t + sbn.duration, src });
        tgt.debuffs.push({ v: { bulletResist: 0, spiritResist: 0, fireRateSlow: 0, healReduction: sbn.healReduction, outgoingDamage: 0, slow: 0, duration: sbn.duration }, until: t + sbn.duration });
      }
    }
    if (type === "spirit" && !opts.proc) {
      for (const d of src.procs.spiritDebuffs) tgt.debuffs.push({ v: d, until: t + d.duration });
      if (src.procs.escalating) src.exposure.set(tgt, Math.min(src.procs.escalating.maxStacks, (src.exposure.get(tgt) ?? 0) + 1));
    }

    // ability procs: Mystic Burst / Tankbuster
    if (opts.ability) {
      const mb = src.procs.mysticBurst;
      if (mb && raw >= mb.minDamage && (src.procReady.get("burst") ?? 0) <= t) {
        src.procReady.set("burst", t + mb.cd);
        damage(src, tgt, mb.damage, "spirit", { proc: true });
      }
      const tb = src.procs.tankbuster;
      if (tb && raw >= tb.minDamage && (src.procReady.get("tank") ?? 0) <= t) {
        src.procReady.set("tank", t + tb.cd);
        damage(src, tgt, tb.damage + tgt.hp * tb.currentHpPct, "spirit", { proc: true });
      }
    }

    // reactive barriers (Spirit Shielding, Weapon Shielding, Reactive Barrier, Diviner's...)
    for (const [i, bod] of tgt.procs.barrierOnDamage.entries()) {
      const key = `bod${i}`;
      if ((tgt.procReady.get(key) ?? 0) > t || !tgt.alive) continue;
      const window = tgt.recentTaken.filter((x) => t - x.t <= 3.5).reduce((s, x) => s + x.amount, 0);
      const trigger = bod.threshold > 0 ? window >= bod.threshold : tgt.hp / tgt.maxHp < 0.4;
      if (trigger) {
        tgt.procReady.set(key, t + bod.cd);
        addBarrier(tgt, bod.amount, bod.duration);
        tgt.buffs.push({ v: { ...emptyBuff(), ...bod.buff, duration: bod.duration } as Buff, until: t + bod.duration });
      }
    }

    if (tgt.hp <= 0) kill(tgt, src);
    return amt;
  }

  function weaponMultiplier(f: Fighter, tgt: Fighter) {
    let m = 1 + f.stats.weaponDamage + f.buffSum("weaponDamage");
    if (distance <= f.stats.closeRange.range) m += f.stats.closeRange.bonus;
    if (distance >= f.stats.longRange.minRange) m += f.stats.longRange.bonus;
    if (f.procs.enemyLowBonus && tgt.hp / tgt.maxHp < 0.5) m += f.procs.enemyLowBonus;
    const low = f.procs.selfLowFireRate;
    if (low && f.hp / f.maxHp < low.threshold) m += low.weaponDamage;
    const bz = f.procs.berserker;
    if (bz) m += Math.min(bz.maxStacks, Math.floor(f.berserkerDamage / bz.damageToStack)) * bz.perStack;
    return m;
  }

  function shoot(f: Fighter, tgt: Fighter) {
    const w = f.spec.kit.loadout.hero.weapon!;
    const sk = f.spec.skill;
    const pellets = w.bullets * w.burstCount;
    // spread: multi-pellet weapons lose pellets at range; everything gets harder to hit far away
    const spread = w.bullets > 1 ? Math.min(1, Math.max(0.2, 14 / distance)) : Math.min(1, Math.max(0.5, 1 - (distance - 20) / 80));
    const evasion = Math.min(0.9, tgt.buffSum("evasion"));
    const hits = rng.binomial(pellets, sk.accuracy * spread * (1 - evasion));
    if (hits === 0) return;
    const crits = rng.binomial(hits, sk.headshot);

    let falloff = 1;
    if (distance > w.falloffStart) {
      const k = Math.min(1, (distance - w.falloffStart) / Math.max(1, w.falloffEnd - w.falloffStart));
      falloff = 1 - k * (1 - w.falloffEndScale);
    }
    let base = f.stats.bulletDamage;
    const fx = f.procs.stackingBullet;
    if (fx) {
      const k = `fix:${tgt.spec.label}`;
      const last = f.procReady.get(k + "t") ?? -Infinity;
      const stacks = t - last > fx.duration ? 0 : f.buildup.get(k) ?? 0;
      base += stacks * fx.perStack;
      f.buildup.set(k, Math.min(fx.maxStacks, stacks + hits + crits * (fx.headshotStacks - 1)));
      f.procReady.set(k + "t", t);
    }
    const per = base * weaponMultiplier(f, tgt) * falloff;
    const critMult = (w.critStart + (w.critEnd - w.critStart) * Math.min(1, distance / 40)) * tgt.stats.critDamageReceivedScale;
    let raw = per * (hits + crits * (critMult - 1));
    const lucky = f.procs.luckyShot;
    if (lucky) raw += per * rng.binomial(hits, lucky.chance) * lucky.critBonus;
    damage(f, tgt, raw, "bullet");

    // on-hit effects
    const spb = f.buffSum("spiritPerBullet");
    if (spb > 0) damage(f, tgt, spb * hits, "spirit", { proc: true });
    for (const d of f.procs.bulletDebuffs) tgt.debuffs.push({ v: d, until: t + d.duration });
    const ready = (k: string) => (f.procReady.get(k) ?? 0) <= t;
    const P = f.procs;
    const cooldownProc = (key: string, cd: number, amount: number) => {
      if (!ready(key)) return;
      f.procReady.set(key, t + cd);
      damage(f, tgt, amount, "spirit", { proc: true });
    };
    if (P.mysticShot) cooldownProc("mshot", P.mysticShot.cd, P.mysticShot.damage);
    if (P.mercurial) cooldownProc("merc", P.mercurial.cd, P.mercurial.damage);
    if (P.haunting) cooldownProc("haunt", P.haunting.cd, tgt.maxHp * P.haunting.pct * 0.35);
    if (P.siphon && ready("siphon")) {
      f.procReady.set("siphon", t + P.siphon.cd);
      const d = damage(f, tgt, tgt.maxHp * P.siphon.pct, "spirit", { proc: true });
      heal(f, d);
    }
    if (crits > 0 && P.headshot && ready("hs")) {
      f.procReady.set("hs", t + P.headshot.cd);
      damage(f, tgt, P.headshot.damage, "bullet", { proc: true });
      if (P.headshot.healPct) heal(f, f.maxHp * P.headshot.healPct);
    }
    if (crits > 0 && P.crippling) tgt.debuffs.push({ v: P.crippling, until: t + P.crippling.duration });
    if (P.tesla) {
      const procs = rng.binomial(Math.min(hits, 3), P.tesla.chance);
      for (let i = 0; i < procs; i++) {
        damage(f, tgt, P.tesla.damage, "spirit", { proc: true });
        for (const o of enemiesOf(f)) if (o !== tgt && rng.chance(opts.aoeSpread)) damage(f, o, P.tesla.damage, "spirit", { proc: true });
      }
    }
    if (P.ricochet) {
      const others = enemiesOf(f).filter((o) => o !== tgt);
      for (const o of others.slice(0, P.ricochet.targets)) if (rng.chance(opts.aoeSpread + 0.2)) damage(f, o, raw * P.ricochet.pct, "bullet", { proc: true });
    }
    const build = (key: string, perProc: number, onProc: () => void) => {
      const k = `${key}:${tgt.spec.label}`;
      const n = (f.buildup.get(k) ?? 0) + hits;
      f.buildup.set(k, n >= perProc ? 0 : n);
      if (n >= perProc) onProc();
    };
    if (P.toxic) {
      const tx = P.toxic;
      build("toxic", tx.shotsToProc, () => {
        tgt.dots.push({ v: tgt.maxHp * tx.pct, until: t + tx.duration, src: f });
        tgt.debuffs.push({ v: { bulletResist: 0, spiritResist: 0, fireRateSlow: 0, healReduction: tx.healReduction, outgoingDamage: 0, slow: 0, duration: tx.duration }, until: t + tx.duration });
      });
    }
    if (P.inhibitor) {
      const ih = P.inhibitor;
      build("inhib", ih.shotsToProc, () => tgt.debuffs.push({ v: ih.debuff, until: t + ih.debuff.duration }));
    }
    if (P.silencer) {
      const sl = P.silencer;
      build("silence", sl.shotsToProc, () => (tgt.silenceUntil = Math.max(tgt.silenceUntil, t + sl.silence * (1 - tgt.stats.statusResist))));
    }
  }

  function cast(f: Fighter, st: ActionState) {
    const a = st.a;
    // use the earliest-ready charge; charges recharge independently
    const i = st.charges.indexOf(Math.min(...st.charges));
    st.charges[i] = t + a.cooldown;
    f.busyUntil = t + a.castDelay + a.channel;
    events.push({
      t: t + a.castDelay,
      fn: () => {
        if (!f.inFight || t < f.stunUntil - DT) return;
        resolve(f, a);
      },
    });
  }

  function resolve(f: Fighter, a: Action) {
    if (a.special === "upgrade_ability_refresher") {
      for (const s of f.actions) if (s.a.kind === "ability") s.charges = s.charges.map(() => t);
      return;
    }
    // self effects
    if (a.heal) heal(f, a.heal);
    if (a.hot) f.hots.push({ v: a.hot.hps, until: t + a.hot.duration });
    if (a.barrier) addBarrier(f, a.barrier.amount, a.barrier.duration);
    if (a.buff) f.buffs.push({ v: a.buff, until: t + a.buff.duration });
    if (a.trigger !== "offensive") return;

    const primary = f.target && f.target.alive ? f.target : enemiesOf(f)[0];
    if (!primary) return;
    const targets = [primary];
    if (a.aoe) for (const o of enemiesOf(f)) if (o !== primary && rng.chance(opts.aoeSpread)) targets.push(o);
    for (const tgt of targets) {
      // a stunned target can't dodge
      const hitChance = a.skillshot && t >= tgt.stunUntil ? f.spec.skill.abilityHit : 1;
      if (!rng.chance(hitChance)) continue;
      const sr = 1 - tgt.stats.statusResist;
      if (a.stun) {
        tgt.stunUntil = Math.max(tgt.stunUntil, t + a.stun * sr);
        tgt.busyUntil = 0; // interrupts channels
      }
      if (a.silence) tgt.silenceUntil = Math.max(tgt.silenceUntil, t + a.silence * sr);
      if (a.disarm) tgt.disarmUntil = Math.max(tgt.disarmUntil, t + a.disarm * sr);
      if (a.debuff) tgt.debuffs.push({ v: a.debuff, until: t + a.debuff.duration });
      // spirit power buffs (Infuser, Diviner's Kevlar...) scale damage at cast time
      const dmg = a.damage + a.spiritScale * (f.spiritPower() - f.stats.spiritPower);
      if (dmg > 0) damage(f, tgt, dmg, "spirit", { ability: a.kind === "ability" });
      // DoTs track the caster's spirit power at cast time, like the game
      if (a.dot) tgt.dots.push({ v: a.dot.dps * P.dotUptime, until: t + a.dot.duration, src: f }); // targets walk out of AoE/DoT zones
      if (a.pctDot) tgt.dots.push({ v: tgt.maxHp * a.pctDot.pct, until: t + a.pctDot.duration, src: f });
    }
  }

  /** decide to run when hurt and not about to win; escape after enough uninterrupted running */
  function updateFlee(f: Fighter) {
    if (f.fleeing) {
      if (t < f.stunUntil) return; // stunned/slept: caught in place
      const slow = Math.min(0.6, f.debuffSum("slow") * 0.7);
      f.fleeProgress += DT * (1 - slow);
      if (f.fleeProgress >= P.fleeTime * f.fleeMult) {
        f.escaped = true;
        f.fleeing = false;
      }
      return;
    }
    if (t < f.nextFleeCheck) return;
    f.nextFleeCheck = t + 1;
    const enemies = enemiesOf(f);
    if (!enemies.length) return;
    const allies = fighters.filter((o) => o.inFight && o.spec.team === f.spec.team);
    // losing = we've lost a much bigger share of our starting HP than they have
    const left = (team: 0 | 1) => {
      const fs = fighters.filter((o) => o.spec.team === team);
      return fs.reduce((s, o) => s + (o.inFight ? o.hp + o.barrier() : 0), 0) / fs.reduce((s, o) => s + o.maxHp, 0);
    };
    const enemyTeam = f.spec.team === 0 ? 1 : 0;
    const losing = P.teamRetreat > 0 && left(f.spec.team) < P.teamRetreat * left(enemyTeam);
    const threshold = Math.min(0.9, P.fleeHp * (enemies.length / allies.length) ** (P.outnumberedFear ?? 0));
    if (f.ehpFrac() >= threshold && !losing) return;
    // finishing a weaker lone target is worth staying for
    const weakest = enemies.reduce((a, b) => (b.ehpFrac() < a.ehpFrac() ? b : a));
    if (enemies.length === 1 && weakest.ehpFrac() < f.ehpFrac() * 0.6) return;
    if (rng.chance(P.fleeChance)) {
      f.fleeing = true;
      f.busyUntil = 0;
    }
  }

  function chooseTarget(f: Fighter) {
    const enemies = enemiesOf(f);
    if (!enemies.length) return null;
    if (f.target?.alive && t < f.retargetAt) return f.target;
    f.retargetAt = t + rng.range(1, 2.5);
    // mostly focus the weakest; sometimes just whoever is closest (random)
    if (rng.chance(0.65)) return enemies.reduce((a, b) => (b.ehpFrac() * b.maxHp < a.ehpFrac() * a.maxHp ? b : a));
    return rng.pick(enemies);
  }

  function useActions(f: Fighter) {
    if (t < f.firstActionAt || t < f.busyUntil) return;
    if (!rng.chance(DT / Math.max(DT, f.spec.skill.reaction))) return;
    const silenced = t < f.silenceUntil;
    const hpFrac = f.ehpFrac();
    let best: ActionState | null = null;
    let bestScore = -1;
    for (const st of f.actions) {
      if (silenced) continue;
      if (Math.min(...st.charges) > t) continue;
      const a = st.a;
      if (a.trigger === "defensive" && hpFrac > 0.5) continue;
      if (a.trigger === "offensive" && (!f.target || f.fleeing)) continue;
      if (a.special === "upgrade_ability_refresher" && !f.actions.some((s) => s.a.ult && Math.min(...s.charges) > t)) continue;
      // keep ults for when they count (enemy not nearly full, or several enemies)
      if (a.ult && f.target && f.target.ehpFrac() > 0.9 && enemiesOf(f).length < 2 && rng.chance(0.5)) continue;
      const score = (a.trigger === "defensive" ? 3 : 0) + (a.stun ? 2 : 0) + (a.ult ? 1 : 0) + rng.next();
      if (!best || score > bestScore) {
        best = st;
        bestScore = score;
      }
    }
    if (best) cast(f, best);
  }
  for (t = 0; t < opts.maxTime; t += DT) {
    // scheduled effects
    if (events.length) {
      const due = events.filter((e) => e.t <= t);
      if (due.length) {
        for (const e of due) events.splice(events.indexOf(e), 1);
        for (const e of due) e.fn();
      }
    }

    for (const f of fighters) {
      if (!f.inFight) continue;
      // expire
      f.buffs = f.buffs.filter((b) => b.until > t);
      f.debuffs = f.debuffs.filter((d) => d.until > t);
      f.barriers = f.barriers.filter((b) => b.until > t);
      f.dots = f.dots.filter((d) => d.until > t);
      f.hots = f.hots.filter((h) => h.until > t);
      if (f.recentTaken.length > 64) f.recentTaken = f.recentTaken.filter((x) => t - x.t <= 5);
      // sustain
      heal(f, (f.stats.healthRegen + f.hots.reduce((s, h) => s + h.v, 0)) * DT);
    }
    // DoTs
    for (const f of fighters) {
      if (!f.inFight) continue;
      for (const d of f.dots) if (d.src) damage(d.src, f, d.v * DT, "spirit", { proc: true });
    }
    // Torment Pulse: hits whoever is close
    if (Math.round(t / DT) % 10 === 0)
      for (const f of fighters) {
        const tp = f.procs.tormentPulse;
        if (!f.inFight || !tp || distance > 12 || (f.procReady.get("pulse") ?? 0) > t) continue;
        f.procReady.set("pulse", t + tp.interval);
        for (const o of enemiesOf(f)) if (rng.chance(0.6)) damage(f, o, tp.damage, "spirit", { proc: true });
      }

    for (const f of fighters) {
      if (!f.inFight) continue;
      if (f.hp / f.maxHp < 0.35) f.res.wentLow = true;
      updateFlee(f);
      if (!f.canAct(t)) continue;
      f.target = chooseTarget(f);
      useActions(f);
      if (f.fleeing || !f.target || t < f.busyUntil || t < f.disarmUntil) continue;
      const w = f.spec.kit.loadout.hero.weapon;
      if (!w) continue;
      if (f.ammo <= 0) {
        if (f.reloadUntil === 0) f.reloadUntil = t + w.reloadDuration * (w.reloadSingle ? f.clip : 1) / (1 + f.stats.reloadSpeed);
        if (t >= f.reloadUntil) {
          f.ammo = f.clip;
          f.reloadUntil = 0;
        }
        continue;
      }
      if (t < f.nextShot) continue;
      const low = f.procs.selfLowFireRate;
      const fireRate = Math.max(
        -0.75,
        f.stats.fireRate + f.buffSum("fireRate") - f.debuffSum("fireRateSlow") + (low && f.hp / f.maxHp < low.threshold ? low.fireRate : 0),
      );
      f.nextShot = t + w.cycleTime / (1 + fireRate);
      f.ammo -= w.burstCount;
      shoot(f, f.target);
    }

    const present = [0, 1].map((tm) => fighters.some((f) => f.inFight && f.spec.team === tm));
    if (!present[0] || !present[1]) break;
  }

  const present = [0, 1].map((tm) => fighters.some((f) => f.inFight && f.spec.team === tm));
  const winner = present[0] && !present[1] ? 0 : present[1] && !present[0] ? 1 : null;
  const allDead = (tm: number) => fighters.filter((f) => f.spec.team === tm).every((f) => !f.alive);
  const wiped = allDead(1) ? 1 : allDead(0) ? 0 : null;
  const teamHp = (tm: number) => {
    const fs = fighters.filter((f) => f.spec.team === tm);
    return fs.reduce((s, f) => s + Math.max(0, f.hp) / f.maxHp, 0) / fs.length;
  };
  const ahead = winner !== null ? winner : teamHp(0) > teamHp(1) ? 0 : 1;
  return {
    winner,
    wiped,
    ahead,
    duration: Math.min(t, opts.maxTime),
    distance,
    fighters: fighters.map((f) => ({ ...f.res, alive: f.alive, escaped: f.escaped, deathTime: f.deathTime, hpLeft: Math.max(0, f.hp) / f.maxHp })),
  };
}

function emptyBuff(): Buff {
  return {
    fireRate: 0, weaponDamage: 0, bulletResist: 0, spiritResist: 0, spiritPower: 0, evasion: 0,
    bulletLifesteal: 0, spiritLifesteal: 0, spiritPerBullet: 0, immune: false, reflect: 0, duration: 0,
  };
}
