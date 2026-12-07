// The build, laid out like the in-game build editor: named sections of item
// tiles (drag to reorder or move between sections, drop shop items in), the
// ability upgrade order underneath. In Custom mode, clicking a tile buys or
// sells it instead of selecting it.
import { createMemo, createSignal, For, Index, Show } from "solid-js";
import type { Item } from "@/data/types";
import { fmt, state } from "@/state";

const DRAG = "text/x-dlb-item";

function readDrag(e: DragEvent): number | null {
  const v = e.dataTransfer?.getData(DRAG);
  return v ? Number(v) : null;
}

function ItemTile(props: { item: Item; owned: boolean; selected: boolean; onClick: () => void; onDropBefore: (id: number) => void }) {
  const [over, setOver] = createSignal(false);
  return (
    <button
      class={`slot-${props.item.slot} group relative grid h-14 w-14 shrink-0 place-items-center rounded-md border-2 transition`}
      classList={{
        "border-[var(--slot)] bg-[color-mix(in_oklab,var(--slot)_38%,#111)]": props.owned,
        "border-transparent bg-[color-mix(in_oklab,var(--slot)_14%,#111)] opacity-55 grayscale-[70%]": !props.owned,
        "ring-2 ring-accent ring-offset-1 ring-offset-panel": props.selected,
        "translate-x-1": over(),
      }}
      title={`${props.item.name} · ${props.item.cost.toLocaleString()} souls${props.item.active ? " · active" : ""}\n${props.item.desc}`}
      draggable={true}
      onDragStart={(e) => {
        e.dataTransfer!.setData(DRAG, String(props.item.id));
        e.dataTransfer!.effectAllowed = "move";
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setOver(false);
        const id = readDrag(e);
        if (id !== null && id !== props.item.id) props.onDropBefore(id);
      }}
      onClick={() => props.onClick()}
    >
      <img src={props.item.image ?? ""} alt={props.item.name} class="h-9 w-9 object-contain" draggable={false} />
      <span class="absolute bottom-0 left-0.5 text-[9px] leading-none font-semibold text-ink/85 tabular-nums">{fmt.souls(props.item.cost)}</span>
      <Show when={props.item.active}>
        <span class="absolute top-0.5 right-0.5 h-1.5 w-1.5 rounded-full bg-accent" title="Active item" />
      </Show>
    </button>
  );
}

function AbilityOrder() {
  const steps = createMemo(() => {
    const d = state.data();
    const h = state.hero();
    if (!d || !h) return [];
    const ids = new Set(h.abilities);
    // upgrade tiers cost 1, 2 and 5 points; positive deltas are refunds (skipped)
    const TIER: Record<number, string> = { [-1]: "1", [-2]: "2", [-5]: "3" };
    return (state.build.abilityOrder ?? [])
      .filter((s) => ids.has(s.id) && s.delta < 0 && (s.kind === 2 || TIER[s.delta]))
      .map((s) => ({ ability: d.abilities[s.id], label: s.kind === 2 ? "+" : TIER[s.delta] }));
  });
  return (
    <div class="border-t border-line p-2">
      <div class="label mb-1 text-[10px]">Ability order</div>
      <Show when={steps().length} fallback={<p class="text-xs text-muted">None in this build. Default: unlock in order, ultimate last, then cheapest upgrades first.</p>}>
        <div class="flex flex-wrap gap-1">
          <Index each={steps()}>
            {(st, i) => (
              <div class="relative" title={`${i + 1}. ${st().label === "+" ? "Unlock" : `Upgrade ${st().label}`} ${st().ability?.name}`}>
                <img src={st().ability?.image ?? ""} alt="" class="h-7 w-7 rounded bg-panel-2 object-contain p-0.5" />
                <span class="absolute -right-1 -bottom-1 rounded bg-bg px-0.5 text-[9px] leading-tight text-accent">{st().label}</span>
              </div>
            )}
          </Index>
        </div>
      </Show>
    </div>
  );
}

export function BuildPanel() {
  const [selected, setSelected] = createSignal<number | null>(null);
  const [dropTarget, setDropTarget] = createSignal<number | null>(null);
  const custom = () => state.sandbox.mode === "custom";
  const owned = createMemo(() => new Set(state.kit()?.loadout.items.map((i) => i.id) ?? []));
  const spent = createMemo(() => state.kit()?.loadout.items.reduce((s, i) => s + i.cost, 0) ?? 0);
  const selectedItem = () => (selected() !== null ? state.itemsById().get(selected()!) : undefined);

  const dropInto = (ci: number, id: number, beforeId?: number) => {
    if (!state.build.items.includes(id)) state.addItem(id);
    const cat = state.build.categories![ci];
    const index = beforeId !== undefined ? cat.items.indexOf(beforeId) : undefined;
    state.moveItem(id, ci, index !== undefined && index >= 0 ? index : undefined);
  };

  return (
    <section class="panel flex min-h-0 flex-col">
      <div class="flex items-baseline justify-between gap-2 border-b border-line p-3">
        <h2 class="font-semibold">Build</h2>
        <span class="text-right text-xs text-muted">
          <Show
            when={custom()}
            fallback={
              <>
                {owned().size} of {state.build.items.length} owned at {fmt.souls(state.souls())} souls
              </>
            }
          >
            <span class="text-accent">Custom</span> · {spent().toLocaleString()} souls of items · click to buy/sell
          </Show>
        </span>
      </div>

      <div class="flex-1 space-y-2 overflow-y-auto p-2">
        <Index each={state.build.categories ?? []}>
          {(cat, ci) => (
            <div
              class="rounded-md border p-2 transition"
              classList={{
                "border-accent/60 bg-accent/5": state.activeCategory() === ci,
                "border-line": state.activeCategory() !== ci,
                "bg-panel-2": dropTarget() === ci,
              }}
              onClick={() => state.setActiveCategory(ci)}
              onDragOver={(e) => {
                e.preventDefault();
                setDropTarget(ci);
              }}
              onDragLeave={() => setDropTarget(null)}
              onDrop={(e) => {
                e.preventDefault();
                setDropTarget(null);
                const id = readDrag(e);
                if (id !== null) dropInto(ci, id);
              }}
            >
              <div class="mb-1.5 flex items-center gap-2">
                <input
                  class="min-w-0 flex-1 rounded bg-transparent px-1 text-sm font-semibold outline-none focus:bg-panel-2"
                  value={cat().name}
                  onChange={(e) => state.renameCategory(ci, e.currentTarget.value || "Section")}
                  aria-label="Section name"
                />
                <span class="text-xs text-muted tabular-nums">
                  {cat()
                    .items.reduce((s, id) => s + (state.itemsById().get(id)?.cost ?? 0), 0)
                    .toLocaleString()}
                </span>
                <Show when={(state.build.categories?.length ?? 0) > 1}>
                  <button
                    class="rounded px-1 text-xs text-muted hover:text-loss"
                    title="Remove section (its items move to the previous one)"
                    onClick={(e) => {
                      e.stopPropagation();
                      state.removeCategory(ci);
                    }}
                  >
                    ✕
                  </button>
                </Show>
              </div>
              <div class="flex min-h-14 flex-wrap gap-1.5">
                <For each={cat().items.map((id) => state.itemsById().get(id)).filter((i): i is Item => !!i)}>
                  {(it) => (
                    <ItemTile
                      item={it}
                      owned={owned().has(it.id)}
                      selected={selected() === it.id}
                      onClick={() => (custom() ? state.toggleOwned(it.id) : setSelected(selected() === it.id ? null : it.id))}
                      onDropBefore={(id) => dropInto(ci, id, it.id)}
                    />
                  )}
                </For>
                <Show when={!cat().items.length}>
                  <p class="self-center text-xs text-muted">Drop items here, or select this section and click items in the shop.</p>
                </Show>
              </div>
            </div>
          )}
        </Index>
        <button class="btn w-full justify-center text-xs" onClick={() => state.addCategory()}>
          + Add section
        </button>
      </div>

      <Show when={selectedItem()}>
        {(it) => (
          <div class="flex items-start gap-2 border-t border-line p-2 text-xs">
            <div class="min-w-0 flex-1">
              <div class="font-semibold">
                {it().name} <span class="font-normal text-muted">· {it().cost.toLocaleString()} souls · tier {it().tier}</span>
              </div>
              <p class="line-clamp-2 text-muted">{it().desc}</p>
            </div>
            <button
              class="btn px-2 py-0.5 text-xs hover:text-loss"
              onClick={() => {
                state.removeItem(it().id);
                setSelected(null);
              }}
            >
              Remove
            </button>
          </div>
        )}
      </Show>
      <AbilityOrder />
    </section>
  );
}
