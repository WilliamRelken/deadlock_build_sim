// The build, laid out like the in-game build editor: named sections of item
// cards (drag to reorder or move between sections, drop shop items in) on a
// paper board, the ability point order timeline underneath. In Custom mode,
// clicking a card buys or sells it instead of selecting it.
import { createMemo, createSignal, For, Index, Show } from "solid-js";
import { isBrawlItem, type Ability, type Item } from "@/data/types";
import { imbueOptions, resolveImbues } from "@/sim/loadout";
import { fmt, state } from "@/state";
import { tipHandlers } from "./ItemTooltip";

const DRAG = "text/x-dlb-item";

function readDrag(e: DragEvent): number | null {
  const v = e.dataTransfer?.getData(DRAG);
  return v ? Number(v) : null;
}

const ROMAN = ["", "I", "II", "III", "IV", "V"];

/** An item as a card from the in-game build editor: paper tinted by slot and tier, tier cap, name underneath. */
function ItemCard(props: {
  item: Item;
  owned: boolean;
  custom: boolean;
  selected: boolean;
  imbuedInto?: Ability;
  onClick: () => void;
  onDropBefore: (id: number) => void;
  onCycleImbue: () => void;
}) {
  const [over, setOver] = createSignal(false);
  const tip = tipHandlers(() => props.item);
  return (
    <button
      onMouseEnter={tip.onMouseEnter}
      onMouseLeave={tip.onMouseLeave}
      class={`dl-card slot-${props.item.slot} tier-${Math.min(5, props.item.tier)}`}
      classList={{
        "is-active": props.item.active,
        "is-unowned": !props.owned,
        "ring-2 ring-accent ring-offset-1 ring-offset-[#5b503f]": props.selected,
        "translate-x-1.5": over(),
      }}
      draggable={true}
      onDragStart={(e) => {
        tip.onDragStart();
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
      onClick={(e) => {
        e.stopPropagation();
        props.onClick();
      }}
    >
      <img src={props.item.image ?? ""} alt="" class="dl-art" draggable={false} loading="lazy" />
      <Show when={props.item.active || props.item.imbue}>
        <span class="dl-active" classList={{ "is-imbue": !!props.item.imbue }}>
          {props.item.imbue ? "IMBUE" : "ACTIVE"}
        </span>
      </Show>
      <Show when={props.imbuedInto}>
        {(ab) => (
          <span
            role="button"
            class="dl-imbue"
            title={`Imbued into ${ab().name}: click to change`}
            onClick={(e) => {
              e.stopPropagation();
              props.onCycleImbue();
            }}
          >
            <img src={ab().image ?? ""} alt={ab().name} draggable={false} />
          </span>
        )}
      </Show>
      <Show when={isBrawlItem(props.item)}>
        <span class="dl-brawl" title="Street Brawl only: not buyable in normal matches">SB</span>
      </Show>
      <span class="dl-name" classList={{ "is-long": props.item.name.length > 14 }}>
        {props.item.name}
      </span>
      <span class="dl-cap">
        <span>{ROMAN[props.item.tier] ?? props.item.tier}</span>
      </span>
      <Show when={props.custom && props.owned}>
        <span class="dl-owned">✓</span>
      </Show>
    </button>
  );
}

/** Ability point order as in the in-game editor: one row per ability, one column per point spent. */
function AbilityOrder() {
  const rows = createMemo(() => {
    const d = state.data();
    const h = state.hero();
    if (!d || !h) return { cols: 0, rows: [] };
    // upgrades cost 1, 2 and 5 points; positive deltas are refunds (skipped)
    const COST: Record<number, number> = { [-1]: 1, [-2]: 2, [-5]: 5 };
    const steps = (state.build.abilityOrder ?? []).filter((s) => h.abilities.includes(s.id) && s.delta < 0 && (s.kind === 2 || COST[s.delta]));
    const owned = new Map(state.kit()?.loadout.abilities.map((a) => [a.ability.id, a]) ?? []);
    const seen = new Map<number, number>();
    const marks = steps.map((s, i) => {
      const n = seen.get(s.id) ?? 0;
      if (s.kind !== 2) seen.set(s.id, n + 1);
      const o = owned.get(s.id);
      const reached = s.kind === 2 ? !!o?.unlocked : (o?.rank ?? 0) > n;
      return { id: s.id, col: i + 1, unlock: s.kind === 2, cost: COST[s.delta], reached };
    });
    return {
      cols: steps.length,
      rows: h.abilities
        .map((id) => d.abilities[id])
        .filter((a) => !!a)
        .map((a) => ({ ability: a, marks: marks.filter((m) => m.id === a.id) })),
    };
  });
  return (
    <div class="border-t border-black/40 bg-[#17140f] p-2">
      <div class="mb-1.5 flex items-center gap-3">
        <span class="text-sm font-bold text-[#efe6d6]">Ability Point Order</span>
        <span class="ml-auto flex items-center gap-1 text-[10px] text-muted">
          <span class="ap-diamond text-spirit" /> Unlock
        </span>
        <span class="flex items-center gap-1 text-[10px] text-muted">
          <span class="ap-diamond" /> Upgrade (AP cost)
        </span>
      </div>
      <Show when={rows().cols} fallback={<p class="text-xs text-muted">None in this build. Default: unlock in order, ultimate last, then cheapest upgrades first.</p>}>
        <div class="space-y-1">
          <For each={rows().rows}>
            {(r) => (
              <div class="flex items-center gap-2 rounded bg-black/30 py-0.5 pl-1">
                <img src={r.ability.image ?? ""} alt="" class="h-6 w-6 shrink-0 rounded-full bg-[#2b2620] object-contain p-0.5" title={r.ability.name} />
                <span class="w-32 shrink-0 truncate text-[11px] font-semibold text-[#e4dccd]" title={r.ability.name}>
                  {r.ability.name}
                </span>
                <div class="relative h-5 flex-1">
                  {/* connector between this ability's first and last point */}
                  <Show when={r.marks.length > 1}>
                    <div
                      class="absolute top-1/2 h-px bg-white/20"
                      style={{
                        left: `${((r.marks[0].col - 0.5) / rows().cols) * 100}%`,
                        right: `${100 - ((r.marks[r.marks.length - 1].col - 0.5) / rows().cols) * 100}%`,
                      }}
                    />
                  </Show>
                  <For each={r.marks}>
                    {(m) => (
                      <span
                        class="absolute top-1/2 flex h-[18px] -translate-x-1/2 -translate-y-1/2 items-center gap-0.5 rounded-sm border px-1 text-[10px] font-bold tabular-nums"
                        classList={{
                          "border-spirit bg-spirit/70 text-white": m.unlock,
                          "border-white/40 bg-[#1d1a15] text-[#efe6d6]": !m.unlock,
                          "opacity-35": !m.reached,
                        }}
                        style={{ left: `${((m.col - 0.5) / rows().cols) * 100}%` }}
                        title={`Point ${m.col}: ${m.unlock ? "unlock" : `upgrade (${m.cost} AP)`} ${r.ability.name}${m.reached ? "" : " · not reached yet"}`}
                      >
                        <span class="ap-diamond !h-[5px] !w-[5px]" />
                        <Show when={!m.unlock}>{m.cost}</Show>
                      </span>
                    )}
                  </For>
                </div>
              </div>
            )}
          </For>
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
  const heroAbilities = createMemo(() => (state.hero()?.abilities ?? []).map((id) => state.data()?.abilities[id]).filter((a): a is Ability => !!a));
  /** where each imbue item in the build goes (owned or not) */
  const imbueTargets = createMemo(() =>
    resolveImbues(
      state.build.items.map((id) => state.itemsById().get(id)).filter((i): i is Item => !!i),
      heroAbilities(),
      { ...state.build.imbues },
    ),
  );
  const cycleImbue = (it: Item) => {
    const opts = imbueOptions(it, heroAbilities());
    const at = opts.findIndex((a) => a.id === imbueTargets()[it.id]);
    if (opts.length) state.setImbue(it.id, opts[(at + 1) % opts.length].id);
  };

  const dropInto = (ci: number, id: number, beforeId?: number) => {
    if (!state.build.items.includes(id)) state.addItem(id);
    const cat = state.build.categories![ci];
    const index = beforeId !== undefined ? cat.items.indexOf(beforeId) : undefined;
    state.moveItem(id, ci, index !== undefined && index >= 0 ? index : undefined);
  };

  return (
    <section class="panel flex min-h-0 flex-col overflow-hidden">
      <div class="flex items-center justify-between gap-2 bg-[#3f8d9c] px-3 py-2 text-white">
        <h2 class="truncate font-bold drop-shadow-[0_1px_1px_rgba(0,0,0,0.4)]">{state.build.name || `${state.hero()?.name ?? ""} build`}</h2>
        <span class="shrink-0 text-right text-xs text-white/85">
          <Show when={custom()} fallback={<>{owned().size} of {state.build.items.length} owned at {fmt.souls(state.souls())}</>}>
            <span class="rounded bg-black/25 px-1.5 py-0.5 font-semibold">CUSTOM</span> click cards to buy / sell
          </Show>
        </span>
      </div>
      <Show when={custom()}>
        {/* purchases against the net worth slider */}
        <div class="border-b border-black/40 bg-[#17140f] px-3 py-1.5 text-xs">
          <div class="flex justify-between tabular-nums">
            <span class="text-muted">Spent on items</span>
            <span classList={{ "text-loss": spent() > state.souls(), "text-ink": spent() <= state.souls() }}>
              {spent().toLocaleString()} / {state.souls().toLocaleString()} souls
            </span>
          </div>
          <div class="mt-1 h-1.5 overflow-hidden rounded bg-white/10">
            <div class="h-full" classList={{ "bg-loss": spent() > state.souls(), "bg-accent": spent() <= state.souls() }} style={{ width: `${Math.min(100, (spent() / Math.max(1, state.souls())) * 100)}%` }} />
          </div>
        </div>
      </Show>

      <div class="build-board flex-1 space-y-2 overflow-y-auto p-2">
        <Index each={state.build.categories ?? []}>
          {(cat, ci) => (
            <div
              class="build-section rounded-sm"
              classList={{ "is-target": state.activeCategory() === ci || dropTarget() === ci }}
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
              <div class="flex items-center gap-2 bg-black/35 px-2 py-1">
                <input
                  class="min-w-0 flex-1 rounded-sm bg-transparent text-[13px] font-bold tracking-wide text-[#efe6d6] uppercase outline-none focus:bg-black/40"
                  value={cat().name}
                  onChange={(e) => state.renameCategory(ci, e.currentTarget.value || "Section")}
                  onClick={(e) => e.stopPropagation()}
                  aria-label="Section name"
                />
                <span class="text-[11px] text-[#cfc4b2] tabular-nums">
                  {cat()
                    .items.reduce((s, id) => s + (state.itemsById().get(id)?.cost ?? 0), 0)
                    .toLocaleString()}
                </span>
                <Show when={(state.build.categories?.length ?? 0) > 1}>
                  <button
                    class="rounded px-1 text-xs text-[#cfc4b2] hover:text-loss"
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
              <div class="flex min-h-[94px] flex-wrap gap-1 p-1.5">
                <For each={cat().items.map((id) => state.itemsById().get(id)).filter((i): i is Item => !!i)}>
                  {(it) => (
                    <ItemCard
                      item={it}
                      owned={owned().has(it.id)}
                      custom={custom()}
                      selected={!custom() && selected() === it.id}
                      imbuedInto={it.imbue ? state.data()?.abilities[imbueTargets()[it.id]] : undefined}
                      onCycleImbue={() => cycleImbue(it)}
                      onClick={() => (custom() ? state.toggleOwned(it.id) : setSelected(selected() === it.id ? null : it.id))}
                      onDropBefore={(id) => dropInto(ci, id, it.id)}
                    />
                  )}
                </For>
                <Show when={!cat().items.length}>
                  <p class="self-center px-1 text-xs text-[#cfc4b2]">Drop items here, or select this section and click items in the shop.</p>
                </Show>
              </div>
            </div>
          )}
        </Index>
        <button class="w-full rounded-sm border border-dashed border-black/40 bg-black/15 py-1 text-xs font-semibold text-[#efe6d6] hover:bg-black/30" onClick={() => state.addCategory()}>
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
