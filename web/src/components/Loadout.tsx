import { createMemo, For, Show } from "solid-js";
import type { Kit } from "@/sim/effects";
import { AbilityBoard } from "./AbilityBoard";
import { fmt, state } from "@/state";

const PRESETS = [
  { label: "Lane", souls: 5000 },
  { label: "Early mid", souls: 12000 },
  { label: "Mid", souls: 20000 },
  { label: "Late", souls: 32000 },
  { label: "End", souls: 48000 },
];

/** sustained gun DPS before accuracy/resists (includes reloads) */
export function gunDps(kit: Kit) {
  const w = kit.loadout.hero.weapon;
  if (!w) return { burst: 0, sustained: 0 };
  const s = kit.loadout.stats;
  const fr = 1 + s.fireRate + kit.procs.combatBuff.fireRate;
  const perCycle = s.bulletDamage * (1 + s.weaponDamage + kit.procs.combatBuff.weaponDamage) * w.bullets * w.burstCount;
  const cycle = w.cycleTime / fr;
  const burst = perCycle / cycle;
  const clip = Math.max(1, Math.round(w.clipSize * (1 + s.clipSize) + s.clipSizeFlat));
  const cycles = Math.max(1, clip / w.burstCount);
  const reload = (w.reloadDuration * (w.reloadSingle ? clip : 1)) / (1 + s.reloadSpeed);
  return { burst, sustained: (perCycle * cycles) / (cycles * cycle + reload) };
}

function Stat(props: { label: string; value: string; hint?: string }) {
  return (
    <div class="rounded-md bg-panel-2 px-2.5 py-2" title={props.hint}>
      <div class="label text-[10px]">{props.label}</div>
      <div class="text-lg font-semibold tabular-nums">{props.value}</div>
    </div>
  );
}

export function Loadout() {
  const k = () => state.kit();
  const dps = createMemo(() => (k() ? gunDps(k()!) : null));
  const procNames = createMemo(() => {
    const p = k()?.procs;
    if (!p) return [];
    const names: string[] = [];
    const map: Record<string, string> = {
      mysticBurst: "Mystic Burst", tankbuster: "Tankbuster", mysticShot: "Mystic Shot", mercurial: "Quicksilver / Mercurial",
      tesla: "Tesla chains", toxic: "Toxic bleed", headshot: "Headshot bonus", spiritBurn: "Spirit Burn", escalating: "Escalating Exposure",
      tormentPulse: "Torment Pulse", luckyShot: "Lucky Shot", ricochet: "Ricochet", berserker: "Berserker", siphon: "Siphon",
      haunting: "Haunting Shot", crippling: "Headshot shred", inhibitor: "Inhibitor", silencer: "Silencer", cheatDeath: "Cheat Death",
      spellbreaker: "Spellbreaker", plated: "Plated Armor", stackingBullet: "Stacking bullet damage", lowHpResist: "Low-HP resist",
      selfLowFireRate: "Low-HP fire rate", enemyLowBonus: "Execute bonus",
    };
    for (const [key, label] of Object.entries(map)) if ((p as unknown as Record<string, unknown>)[key] !== undefined) names.push(label);
    if (p.barrierOnDamage.length) names.push(`${p.barrierOnDamage.length} reactive barrier${p.barrierOnDamage.length > 1 ? "s" : ""}`);
    if (p.bulletDebuffs.length) names.push(`${p.bulletDebuffs.length} on-hit debuff${p.bulletDebuffs.length > 1 ? "s" : ""}`);
    if (p.spiritDebuffs.length) names.push(`${p.spiritDebuffs.length} spirit debuff${p.spiritDebuffs.length > 1 ? "s" : ""}`);
    return names;
  });
  /** what this hero's damage really comes from in matches (by ability / gun / item) */
  const realDamage = createMemo(() => {
    const c = state.calibration();
    const h = state.hero();
    const d = state.data();
    if (!c || !h || !d) return null;
    const hc = c.heroes[h.id]?.[state.settings.band] ?? c.heroes[h.id]?.all;
    if (!hc) return null;
    const names = new Map<string, string>();
    for (const id of h.abilities) if (d.abilities[id]) names.set(d.abilities[id].className, d.abilities[id].name);
    for (const it of d.items) names.set(it.className, it.name);
    const merged = new Map<string, number>();
    for (const [cls, share] of Object.entries(hc.sources)) {
      const name = h.weaponClass && cls.startsWith(h.weaponClass) ? "Gun" : names.get(cls) ?? cls.replace(/^(ability|upgrade|citadel)_/, "").replace(/_/g, " ");
      merged.set(name, (merged.get(name) ?? 0) + share);
    }
    const unmodelled = new Set(k()?.abilityActions.filter((a) => a.passive && !a.passiveModelled).map((a) => a.name) ?? []);
    return {
      games: hc.games,
      split: hc.damageShare,
      sources: [...merged.entries()].sort((a, b) => b[1] - a[1]).filter(([, v]) => v >= 0.02).map(([name, share]) => ({ name, share, gap: unmodelled.has(name) })),
    };
  });

  return (
    <section class="panel flex min-h-0 flex-col">
      <div class="space-y-2 border-b border-line p-3">
        <div class="flex items-baseline justify-between">
          <h2 class="font-semibold">At {fmt.souls(state.souls())} souls</h2>
          <Show when={k()}>
            <span class="text-xs text-muted">
              Level {k()!.loadout.level} · {k()!.loadout.boons} boons
            </span>
          </Show>
        </div>
        <input
          type="range"
          class="w-full accent-[var(--color-accent)]"
          min="0"
          max="60000"
          step="500"
          value={state.souls()}
          onInput={(e) => (state.setSouls(+e.currentTarget.value), state.persist())}
          aria-label="Net worth (souls)"
        />
        <div class="flex flex-wrap gap-1">
          <For each={PRESETS}>
            {(p) => (
              <button class="btn px-2 py-0.5 text-xs" classList={{ "border-accent/70": state.souls() === p.souls }} onClick={() => (state.setSouls(p.souls), state.persist())}>
                {p.label} {fmt.souls(p.souls)}
              </button>
            )}
          </For>
        </div>
      </div>
      <Show when={k()} fallback={<p class="p-4 text-sm text-muted">Pick a hero to see their stats.</p>}>
        {(kit) => {
          const s = () => kit().loadout.stats;
          return (
            <div class="flex-1 space-y-3 overflow-y-auto p-3">
              <div class="grid grid-cols-3 gap-1.5">
                <Stat label="Health" value={fmt.num(s().maxHealth)} />
                <Stat label="Bullet res" value={fmt.pct(s().bulletResist)} />
                <Stat label="Spirit res" value={fmt.pct(s().spiritResist)} />
                <Stat label="Gun DPS" value={fmt.num(dps()!.sustained)} hint={`Sustained incl. reloads, 100% accuracy, no headshots. Burst: ${dps()!.burst.toFixed(0)}`} />
                <Stat label="Spirit power" value={fmt.num(s().spiritPower)} />
                <Stat label="Weapon dmg" value={`+${fmt.pct(s().weaponDamage)}`} />
                <Stat label="Fire rate" value={`+${fmt.pct(s().fireRate)}`} />
                <Stat label="Cooldown red." value={fmt.pct(s().cdr)} />
                <Stat label="Lifesteal" value={`${fmt.pct(s().bulletLifesteal)} / ${fmt.pct(s().spiritLifesteal)}`} hint="bullet / spirit" />
                <Show when={state.calibration()?.sim?.[state.settings.band]?.mobility[kit().loadout.hero.id]}>
                  {(m) => (
                    <Stat
                      label="Escape skill"
                      value={`×${m().toFixed(2)}`}
                      hint={`How often ${kit().loadout.hero.name} players survive after dropping low, relative to the average hero, in real matches. Mobility items (Warp Stone, Majestic Leap, Fleetfoot...) add to this in the simulation.`}
                    />
                  )}
                </Show>
              </div>
              <AbilityBoard kit={kit()} />
              <Show when={realDamage()}>
                {(rd) => (
                  <div>
                    <h3 class="label mb-1" title={`Damage to heroes in ${rd().games.toLocaleString()} recent games`}>
                      Real damage sources ({rd().games.toLocaleString()} games)
                    </h3>
                    <Show when={rd().split}>
                      <p class="mb-1 text-xs text-muted">
                        {fmt.pct(rd().split!.bullet)} bullet · {fmt.pct(rd().split!.ability)} ability · {fmt.pct(rd().split!.melee)} melee
                      </p>
                    </Show>
                    <div class="flex flex-wrap gap-1">
                      <For each={rd().sources}>
                        {(src) => (
                          <span
                            class="rounded bg-panel-2 px-1.5 py-0.5 text-xs"
                            classList={{ "ring-1 ring-loss/70": src.gap }}
                            title={src.gap ? "Deals real damage but isn't simulated yet" : undefined}
                          >
                            {src.name} <span class="text-muted tabular-nums">{fmt.pct(src.share)}</span>
                            {src.gap ? " ⚠" : ""}
                          </span>
                        )}
                      </For>
                    </div>
                  </div>
                )}
              </Show>
              <Show when={procNames().length}>
                <div>
                  <h3 class="label mb-1">Passive effects</h3>
                  <p class="text-sm text-muted">{procNames().join(" · ")}</p>
                </div>
              </Show>
            </div>
          );
        }}
      </Show>
    </section>
  );
}
