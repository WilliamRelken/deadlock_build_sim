// "Abilities" panel: a small HUD to try the kit. Click an ability (or press
// 1-4, Z/X/C/V for active items) to cast it and watch the cooldown with your
// current cooldown reduction, charges and buff durations. In Custom mode you
// also set ability ranks by hand and buy/sell items in the build panel.
import { createMemo, createSignal, For, Index, onCleanup, onMount, Show } from "solid-js";
import { createStore } from "solid-js/store";
import type { Action, Kit } from "@/sim/effects";
import type { OwnedAbility } from "@/sim/loadout";
import { fmt, state } from "@/state";

const ABILITY_KEYS = ["1", "2", "3", "4"];
const ITEM_KEYS = ["Z", "X", "C", "V"];

function ActionRow(props: { a: Action; rank?: number }) {
  const unmodelled = () => props.a.passive && !props.a.passiveModelled;
  return (
    <li class="flex gap-2 rounded-md p-1 text-xs" classList={{ "opacity-50": unmodelled() }}>
      <img src={props.a.image ?? ""} alt="" class="h-6 w-6 shrink-0 rounded bg-panel-2 object-contain p-0.5" loading="lazy" />
      <div class="min-w-0">
        <span class="font-medium text-ink">{props.a.name}</span>
        <Show when={props.a.passiveModelled}>
          <span class="text-muted"> · passive</span>
        </Show>
        <Show when={!props.a.passive}>
          <span class="text-muted"> · {props.a.trigger}</span>
        </Show>
        <div class="leading-snug text-muted">{unmodelled() ? "passive / utility: not simulated" : props.a.notes.join(" · ") || "-"}</div>
      </div>
    </li>
  );
}

/** time in seconds, ticking while anything is on cooldown */
function useClock() {
  const [now, setNow] = createSignal(performance.now() / 1000);
  let raf = 0;
  let until = 0;
  const loop = () => {
    const t = performance.now() / 1000;
    setNow(t);
    raf = t < until ? requestAnimationFrame(loop) : 0;
  };
  onCleanup(() => cancelAnimationFrame(raf));
  return {
    now,
    /** keep ticking until at least `t` */
    runUntil(t: number) {
      until = Math.max(until, t);
      if (!raf) raf = requestAnimationFrame(loop);
    },
  };
}

interface Timers {
  /** time each charge is ready (charges recharge one after another, like the game) */
  ready: Record<string, number[]>;
  /** buff / channel / DoT running until */
  activeUntil: Record<string, number>;
  flash: Record<string, number>;
}

function CastButton(props: {
  action?: Action;
  image: string | null;
  name: string;
  hotkey: string;
  locked?: boolean;
  big?: boolean;
  now: number;
  timers: Timers;
  onCast: () => void;
}) {
  const charges = () => props.timers.ready[props.action?.key ?? ""] ?? [];
  const maxCharges = () => props.action?.charges ?? 1;
  const available = () => (props.action ? maxCharges() - charges().filter((r) => r > props.now).length : 0);
  /** time until the next charge comes back */
  const remaining = () => {
    const pending = charges().filter((r) => r > props.now);
    return pending.length ? Math.min(...pending) - props.now : 0;
  };
  const sweep = () => (props.action && remaining() > 0 ? remaining() / props.action.cooldown : 0);
  const activeLeft = () => Math.max(0, (props.timers.activeUntil[props.action?.key ?? ""] ?? 0) - props.now);
  const flashing = () => props.now - (props.timers.flash[props.action?.key ?? ""] ?? -1) < 0.25;
  const size = () => (props.big ? "h-14 w-14" : "h-11 w-11");
  return (
    <button
      class={`relative ${size()} shrink-0 overflow-hidden rounded-lg border-2 bg-panel-2 transition active:scale-95`}
      classList={{
        "border-accent shadow-[0_0_12px_rgba(227,184,92,0.5)]": activeLeft() > 0,
        "border-line": activeLeft() === 0 && !flashing(),
        "border-loss": flashing(),
        "cursor-not-allowed opacity-40": !props.action || props.locked,
      }}
      title={`${props.name} [${props.hotkey}]${props.action ? ` · ${props.action.cooldown.toFixed(1)}s cooldown${maxCharges() > 1 ? ` · ${maxCharges()} charges` : ""}` : props.locked ? " · locked" : " · passive"}`}
      onClick={() => props.onCast()}
    >
      <img src={props.image ?? ""} alt={props.name} class="absolute inset-0 h-full w-full object-contain p-1.5" draggable={false} />
      {/* cooldown sweep: dark wedge for the remaining fraction */}
      <Show when={sweep() > 0 && available() === 0}>
        <div class="absolute inset-0" style={{ background: `conic-gradient(rgba(0,0,0,0.72) ${sweep() * 360}deg, transparent 0)` }} />
      </Show>
      <Show when={remaining() > 0}>
        <span
          class="absolute inset-0 grid place-items-center font-bold tabular-nums drop-shadow-[0_1px_2px_black]"
          classList={{ "text-lg": props.big, "text-sm": !props.big, "text-ink/60 text-xs !place-items-end p-0.5": available() > 0 }}
        >
          {remaining() >= 10 ? remaining().toFixed(0) : remaining().toFixed(1)}
        </span>
      </Show>
      <span class="absolute top-0 left-0.5 text-[9px] font-semibold text-ink/70">{props.hotkey}</span>
      <Show when={maxCharges() > 1}>
        <span class="absolute right-0.5 bottom-0 rounded bg-bg/80 px-0.5 text-[10px] font-semibold text-accent">{available()}</span>
      </Show>
      <Show when={activeLeft() > 0}>
        <div class="absolute right-0 bottom-0 left-0 h-1 bg-accent" style={{ width: `${Math.min(100, (activeLeft() / activeDuration(props.action)) * 100)}%` }} />
      </Show>
      <Show when={props.locked}>
        <span class="absolute inset-0 grid place-items-center text-lg">🔒</span>
      </Show>
    </button>
  );
}

function activeDuration(a?: Action) {
  if (!a) return 0;
  return a.buff?.duration ?? a.hot?.duration ?? (a.channel || a.dot?.duration || a.barrier?.duration || 0);
}

function RankPips(props: { owned: OwnedAbility; editable: boolean }) {
  return (
    <div class="mt-1 flex justify-center gap-0.5">
      <Index each={[1, 2, 3]}>
        {(p) => (
          <button
            class="h-2 w-3 rounded-sm"
            classList={{
              "bg-accent": props.owned.rank >= p(),
              "bg-line": props.owned.rank < p(),
              "cursor-pointer hover:ring-1 hover:ring-accent/70": props.editable,
              "cursor-default": !props.editable,
            }}
            disabled={!props.editable}
            title={props.editable ? `Set to rank ${props.owned.rank === p() ? p() - 1 : p()}` : `Rank ${props.owned.rank}/3`}
            onClick={() => state.setRank(props.owned.ability.id, props.owned.rank === p() ? p() - 1 : p())}
          />
        )}
      </Index>
    </div>
  );
}

export function AbilityBoard(props: { kit: Kit }) {
  const clock = useClock();
  const [timers, setTimers] = createStore<Timers>({ ready: {}, activeUntil: {}, flash: {} });
  const custom = () => state.sandbox.mode === "custom";

  const actionsByKey = createMemo(() => new Map(props.kit.abilityActions.map((a) => [a.key, a])));
  // anything with a cooldown can be tried here, even utility the fight model doesn't simulate
  const castable = createMemo(() => new Set([...props.kit.actions.map((a) => a.key), ...props.kit.abilityActions.filter((a) => a.hasCooldown).map((a) => a.key)]));
  const items = createMemo(() => props.kit.actions.filter((a) => a.kind === "item"));

  function cast(a: Action | undefined) {
    if (!a || !castable().has(a.key)) return;
    const now = performance.now() / 1000;
    const ready = (timers.ready[a.key] ?? []).filter((r) => r > now);
    if (ready.length >= a.charges) {
      setTimers("flash", a.key, now);
      clock.runUntil(now + 0.3);
      return;
    }
    // charges come back one at a time: the next one starts recharging when the previous finishes
    const next = Math.max(now, ...ready) + a.cooldown;
    setTimers("ready", a.key, [...ready, next]);
    const dur = activeDuration(a);
    if (dur) setTimers("activeUntil", a.key, now + dur);
    if (a.special === "upgrade_ability_refresher")
      for (const ab of props.kit.abilityActions) setTimers("ready", ab.key, []);
    clock.runUntil(Math.max(next, now + dur));
  }

  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest("input, textarea, select, [contenteditable]") || e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toUpperCase();
      const ai = ABILITY_KEYS.indexOf(k);
      if (ai >= 0) cast(actionsByKey().get(`a${props.kit.loadout.abilities[ai]?.ability.id}`));
      const ii = ITEM_KEYS.indexOf(k);
      if (ii >= 0) cast(items()[ii]);
    };
    window.addEventListener("keydown", onKey);
    onCleanup(() => window.removeEventListener("keydown", onKey));
  });

  const resetCooldowns = () => setTimers({ ready: {}, activeUntil: {}, flash: {} });

  return (
    <div>
      <div class="mb-2 flex items-center gap-2">
        <h3 class="label">Abilities</h3>
        <div class="ml-auto flex overflow-hidden rounded-md border border-line text-[11px]" role="group" aria-label="Loadout mode">
          <button
            class="px-2 py-0.5"
            classList={{ "bg-accent/25 text-accent": !custom(), "text-muted hover:text-ink": custom() }}
            title="Items bought in build order with the soul slider; ability ranks from your level"
            onClick={() => state.setMode("auto")}
          >
            Auto
          </button>
          <button
            class="px-2 py-0.5"
            classList={{ "bg-accent/25 text-accent": custom(), "text-muted hover:text-ink": !custom() }}
            title="Pick exactly which build items you own (click them in the build) and set ability ranks yourself"
            onClick={() => state.setMode("custom")}
          >
            Custom
          </button>
        </div>
      </div>

      {/* HUD */}
      <div class="rounded-lg bg-bg/60 p-2">
        <div class="flex justify-between gap-1">
          <For each={props.kit.loadout.abilities}>
            {(o, i) => {
              const action = () => actionsByKey().get(`a${o.ability.id}`);
              return (
                <div class="flex flex-col items-center">
                  <CastButton
                    big
                    action={action() && castable().has(action()!.key) ? action() : undefined}
                    image={o.ability.image}
                    name={o.ability.name}
                    hotkey={ABILITY_KEYS[i()]}
                    locked={!o.unlocked}
                    now={clock.now()}
                    timers={timers}
                    onCast={() => (!o.unlocked && custom() ? state.setRank(o.ability.id, 0) : cast(action()))}
                  />
                  <RankPips owned={o} editable={custom()} />
                  <span class="mt-0.5 max-w-16 truncate text-center text-[10px] text-muted">
                    {action() && castable().has(action()!.key) ? `${action()!.cooldown.toFixed(1)}s` : o.unlocked ? "passive" : custom() ? "click to unlock" : "locked"}
                  </span>
                </div>
              );
            }}
          </For>
        </div>
        <Show when={items().length}>
          <div class="mt-2 flex flex-wrap items-center gap-1.5 border-t border-line pt-2">
            <For each={items()}>
              {(a, i) => (
                <CastButton action={a} image={a.image} name={a.name} hotkey={ITEM_KEYS[i()] ?? ""} now={clock.now()} timers={timers} onCast={() => cast(a)} />
              )}
            </For>
          </div>
        </Show>
        <div class="mt-2 flex items-center gap-2 text-[11px] text-muted">
          <span>
            Cooldown reduction {fmt.pct(props.kit.loadout.stats.cdr)}
            {props.kit.loadout.stats.itemCdr ? ` · items ${fmt.pct(props.kit.loadout.stats.itemCdr)}` : ""}
          </span>
          <span class="ml-auto">click or press 1–4 / Z X C V</span>
          <button class="rounded px-1 hover:text-ink" onClick={resetCooldowns}>
            reset
          </button>
          <Show when={custom() && Object.keys(state.sandbox.ranks).length}>
            <button class="rounded px-1 hover:text-ink" title="Use the ranks your level and the build's ability order give" onClick={() => (state.setSandbox({ ranks: {} }), state.persist())}>
              ranks from level
            </button>
          </Show>
        </div>
      </div>

      <details class="mt-2">
        <summary class="cursor-pointer text-xs text-muted hover:text-ink">How each one is simulated</summary>
        <ul class="mt-1">
          <For each={[...props.kit.abilityActions, ...items()]}>{(a) => <ActionRow a={a} />}</For>
        </ul>
      </details>
    </div>
  );
}
