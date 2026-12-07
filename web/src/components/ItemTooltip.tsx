// Hover popup for item cards, styled after the in-game shop tooltip: a header
// in the item's slot colour (art, name, cost, tier), the innate stats, then
// one block per passive / active effect with its cooldown and description.
// One popup for the whole page; cards opt in with tipHandlers(item).
import { createSignal, For, Show } from "solid-js";
import { isBrawlItem, type Item, type TipSection } from "@/data/types";
import { resolveImbues } from "@/sim/loadout";
import { state } from "@/state";

const ROMAN = ["", "I", "II", "III", "IV", "V"];
const WIDTH = 300;

const [hover, setHover] = createSignal<{ item: Item; rect: DOMRect } | null>(null);

/** spread onto any element that should show the item's popup on hover */
export function tipHandlers(item: () => Item) {
  return {
    onMouseEnter: (e: MouseEvent) => setHover({ item: item(), rect: (e.currentTarget as HTMLElement).getBoundingClientRect() }),
    onMouseLeave: () => setHover(null),
    onDragStart: () => setHover(null),
  };
}

/** **bold** and line breaks from the tooltip text */
function RichText(props: { text: string }) {
  return (
    <For each={props.text.split("\n")}>
      {(line) => (
        <p class="min-h-[0.6em]">
          <For each={line.split("**")}>{(part, i) => (i() % 2 ? <b class="font-bold text-white">{part}</b> : part)}</For>
        </p>
      )}
    </For>
  );
}

function Section(props: { s: TipSection; itemCdr: number }) {
  const effective = () => (props.s.cooldown ? props.s.cooldown * (1 - props.itemCdr) : 0);
  return (
    <div>
      <Show when={props.s.type !== "innate"}>
        <div class="flex items-center justify-between bg-black/35 px-3 py-1 text-[12px] font-bold text-white">
          <span class="capitalize">{props.s.type}</span>
          <Show when={props.s.cooldown}>
            <span class="flex items-center gap-1 tabular-nums" title={props.itemCdr ? `${props.s.cooldown}s base` : undefined}>
              <span aria-hidden="true">⏱</span>
              {+effective().toFixed(1)}s
              <Show when={props.itemCdr}>
                <span class="font-normal text-white/50 line-through">{props.s.cooldown}s</span>
              </Show>
            </span>
          </Show>
        </div>
      </Show>
      <div class="space-y-1.5 px-3 py-2">
        <Show when={props.s.stats.length}>
          <div class="space-y-px">
            <For each={props.s.stats}>
              {(st) => (
                <div classList={{ "text-[15px]": !!st.big, "text-[12px]": !st.big }}>
                  <b class="font-bold text-white tabular-nums">{st.value}</b> <span class="text-white/75">{st.label}</span>
                </div>
              )}
            </For>
          </div>
        </Show>
        <Show when={props.s.text}>
          <div class="text-[12px] leading-snug text-white/80">
            <RichText text={props.s.text!} />
          </div>
        </Show>
      </div>
    </div>
  );
}

export function ItemTooltip() {
  const pos = () => {
    const h = hover();
    if (!h) return { left: 0, top: 0 };
    const r = h.rect;
    // beside the card (right if it fits, else left), kept on screen vertically
    const left = r.right + 8 + WIDTH < window.innerWidth ? r.right + 8 : Math.max(8, r.left - 8 - WIDTH);
    const top = Math.max(8, Math.min(r.top - 8, window.innerHeight - 380));
    return { left, top };
  };
  const custom = () => state.sandbox.mode === "custom";
  return (
    <Show when={hover()}>
      {(h) => {
        const it = () => h().item;
        const owned = () => state.kit()?.loadout.items.some((i) => i.id === it().id) ?? false;
        const sections = () => it().tip ?? (it().desc ? [{ type: "innate", stats: [], text: it().desc }] : []);
        const imbuedInto = () => {
          const h = state.hero();
          const d = state.data();
          if (!h || !d || !it().imbue) return undefined;
          const id = resolveImbues([it()], h.abilities.map((x) => d.abilities[x]).filter(Boolean), { ...state.build.imbues })[it().id];
          return id ? d.abilities[id] : undefined;
        };
        const components = () => it().components.map((id) => state.itemsById().get(id)?.name).filter(Boolean);
        return (
          <div
            class={`slot-${it().slot} pointer-events-none fixed z-50 overflow-hidden rounded-md shadow-[0_8px_30px_rgba(0,0,0,0.7)] ring-1 ring-black/60`}
            style={{ left: `${pos().left}px`, top: `${pos().top}px`, width: `${WIDTH}px`, background: "color-mix(in oklab, var(--slot) 42%, #1a1620)" }}
            role="tooltip"
          >
            <div class="relative flex items-center gap-2.5 px-3 py-2" style={{ background: "color-mix(in oklab, var(--slot-bright) 70%, #2a2030)" }}>
              <img src={it().image ?? ""} alt="" class="h-11 w-11 shrink-0 rounded bg-black/40 object-contain p-0.5" />
              <div class="min-w-0">
                <div class="truncate text-[17px] leading-tight font-extrabold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.5)]">{it().name}</div>
                <div class="text-[13px] font-bold text-[#7ff0c8] tabular-nums">◈ {it().cost.toLocaleString()}</div>
              </div>
              <span class="absolute top-1 right-2 font-serif text-[11px] font-black text-black/70">{ROMAN[it().tier] ?? it().tier}</span>
            </div>
            <Show when={isBrawlItem(it())}>
              <div class="bg-black/45 px-3 py-1 text-[11px] font-bold tracking-wide text-[#ffb37a] uppercase">Street Brawl only · not in normal matches</div>
            </Show>
            <For each={sections()}>{(s) => <Section s={s} itemCdr={state.kit()?.loadout.stats.itemCdr ?? 0} />}</For>
            <Show when={components().length}>
              <div class="border-t border-black/30 px-3 py-1.5 text-[11px] text-white/60">Upgrades from {components().join(", ")}</div>
            </Show>
            <Show when={it().imbue}>
              <div class="flex items-center gap-1.5 border-t border-black/30 px-3 py-1.5 text-[11px] text-white/80">
                <Show
                  when={imbuedInto()}
                  fallback={<>Imbues into {it().imbue === "non_ult" ? "a non-ultimate ability" : "any ability"}</>}
                >
                  {(ab) => (
                    <>
                      <img src={ab().image ?? ""} alt="" class="h-4 w-4 object-contain" />
                      Imbued into <b class="text-white">{ab().name}</b>
                    </>
                  )}
                </Show>
              </div>
            </Show>
            <div class="flex justify-between bg-black/40 px-3 py-1 text-[11px] text-white/70">
              <span>
                {!state.build.items.includes(it().id)
                  ? "Not in build"
                  : owned()
                    ? custom()
                      ? "✓ Owned"
                      : `Owned at ${(state.souls() / 1000).toFixed(1)}k souls`
                    : "Not owned"}
              </span>
              <Show when={custom()}>
                <span>Click to {owned() ? "sell" : "buy"}</span>
              </Show>
            </div>
          </div>
        );
      }}
    </Show>
  );
}
