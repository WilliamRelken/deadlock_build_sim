import { createMemo, createSignal, For, Show } from "solid-js";
import { isBrawlItem, type Item, type Slot } from "@/data/types";
import { state } from "@/state";
import { tipHandlers } from "./ItemTooltip";

const SLOTS: { id: Slot; label: string }[] = [
  { id: "weapon", label: "Weapon" },
  { id: "vitality", label: "Vitality" },
  { id: "spirit", label: "Spirit" },
];

export function ItemIcon(props: { item: Item; size?: string }) {
  return (
    <div class={`slot-${props.item.slot} grid shrink-0 place-items-center rounded bg-[color-mix(in_oklab,var(--slot)_35%,#111)] ${props.size ?? "h-9 w-9"}`}>
      <img src={props.item.image ?? ""} alt="" class="h-[80%] w-[80%] object-contain" loading="lazy" />
    </div>
  );
}

export function Shop() {
  const [slot, setSlot] = createSignal<Slot>("weapon");
  const [q, setQ] = createSignal("");
  const matching = createMemo(() =>
    (state.data()?.items ?? []).filter((i) => (q() ? i.name.toLowerCase().includes(q().toLowerCase()) : i.slot === slot())),
  );
  /** Street Brawl-only items get their own, clearly marked section */
  const brawl = createMemo(() => matching().filter(isBrawlItem));
  const tiers = createMemo(() => {
    const items = matching().filter((i) => !isBrawlItem(i));
    const byTier = new Map<number, Item[]>();
    for (const i of items) byTier.set(i.tier, [...(byTier.get(i.tier) ?? []), i]);
    return [...byTier.entries()].sort((a, b) => a[0] - b[0]);
  });
  const owned = createMemo(() => new Set(state.build.items));
  const add = (id: number) => {
    if (owned().has(id)) state.removeItem(id);
    else state.addItem(id);
  };

  return (
    <section class="panel flex min-h-0 flex-col">
      <div class="flex items-center gap-1 border-b border-line p-2">
        <For each={SLOTS}>
          {(s) => (
            <button
              class={`slot-${s.id} rounded-md px-3 py-1.5 text-sm font-medium`}
              classList={{ "bg-[color-mix(in_oklab,var(--slot)_25%,transparent)] text-ink": slot() === s.id && !q(), "text-muted hover:text-ink": slot() !== s.id || !!q() }}
              onClick={() => (setSlot(s.id), setQ(""))}
            >
              {s.label}
            </button>
          )}
        </For>
        <input class="input ml-auto w-32" placeholder="Search" value={q()} onInput={(e) => setQ(e.currentTarget.value)} />
      </div>
      <div class="flex-1 space-y-3 overflow-y-auto p-2">
        <For each={tiers()}>
          {([tier, items]) => (
            <div>
              <div class="label mb-1">
                Tier {tier} · {items[0].cost.toLocaleString()} souls
              </div>
              <div class="grid grid-cols-2 gap-1 xl:grid-cols-3">
                <For each={items}>
                  {(it) => (
                    <button
                      class="flex items-center gap-2 rounded-md p-1 text-left text-xs hover:bg-panel-2"
                      classList={{ "opacity-40": owned().has(it.id) }}
                      {...tipHandlers(() => it)}
                      onClick={() => add(it.id)}
                      draggable={true}
                      onDragStart={(e) => {
                        e.dataTransfer!.setData("text/x-dlb-item", String(it.id));
                        e.dataTransfer!.effectAllowed = "copyMove";
                      }}
                    >
                      <ItemIcon item={it} />
                      <span class="leading-tight">
                        {it.name}
                        <Show when={it.active}>
                          <span class="ml-1 text-[10px] text-accent">ACTIVE</span>
                        </Show>
                      </span>
                    </button>
                  )}
                </For>
              </div>
            </div>
          )}
        </For>
        <Show when={brawl().length}>
          <details class="rounded-md border border-brawl/50 bg-brawl/5" open={!!q()}>
            <summary class="cursor-pointer px-2 py-1.5 text-xs">
              <span class="brawl-badge">Street Brawl only</span>
              <span class="ml-2 text-muted">{brawl().length} items · not buyable in normal matches</span>
            </summary>
            <div class="grid grid-cols-2 gap-1 p-1 xl:grid-cols-3">
              <For each={brawl()}>
                {(it) => (
                  <button
                    class="flex items-center gap-2 rounded-md p-1 text-left text-xs hover:bg-panel-2"
                    classList={{ "opacity-40": owned().has(it.id) }}
                    {...tipHandlers(() => it)}
                    onClick={() => add(it.id)}
                    draggable={true}
                    onDragStart={(e) => {
                      e.dataTransfer!.setData("text/x-dlb-item", String(it.id));
                      e.dataTransfer!.effectAllowed = "copyMove";
                    }}
                  >
                    <ItemIcon item={it} />
                    <span class="leading-tight">{it.name}</span>
                  </button>
                )}
              </For>
            </div>
          </details>
        </Show>
      </div>
      <p class="border-t border-line p-2 text-xs text-muted">Click to add to the selected build section, again to remove. Drag onto a section to place it.</p>
    </section>
  );
}
