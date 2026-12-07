import { createSignal, For, Show } from "solid-js";
import { fetchCommunityBuild, encodeBuild, parseBuildId } from "@/data/import";
import type { Build } from "@/data/types";
import { saveShared } from "@/lib/pb";
import { popularBuild, state } from "@/state";

const loadBuild = (b: Build) => state.loadBuild(b);

export function HeroPicker() {
  const [open, setOpen] = createSignal(false);
  const pick = (id: number) => {
    setOpen(false);
    if (id === state.build.heroId) return;
    const d = state.data()!;
    loadBuild(popularBuild(d, id) ?? { name: "", heroId: id, items: [] });
  };
  return (
    <div class="relative">
      <button class="btn h-12 pr-4 pl-1.5" onClick={() => setOpen(!open())}>
        <Show when={state.hero()} fallback={<span class="px-2">Pick a hero</span>}>
          {(h) => (
            <>
              <img src={h().smallImage ?? ""} alt="" class="h-9 w-9 rounded object-cover" />
              <span class="text-base font-semibold">{h().name}</span>
            </>
          )}
        </Show>
        <span class="text-muted">▾</span>
      </button>
      <Show when={open()}>
        <div class="panel absolute z-30 mt-2 grid w-[min(92vw,640px)] grid-cols-4 gap-1.5 p-2 shadow-2xl sm:grid-cols-6">
          <For each={state.data()?.heroes}>
            {(h) => (
              <button
                class="flex flex-col items-center gap-1 rounded-md p-1.5 text-xs hover:bg-panel-2"
                classList={{ "bg-panel-2 ring-1 ring-accent/60": h.id === state.build.heroId }}
                onClick={() => pick(h.id)}
              >
                <img src={h.smallImage ?? ""} alt="" class="h-12 w-12 rounded object-cover" loading="lazy" />
                <span class="truncate">{h.name}</span>
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

export function BuildHeader() {
  const [importText, setImportText] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [msg, setMsg] = createSignal<string | null>(null);

  const doImport = async (e: Event) => {
    e.preventDefault();
    const id = parseBuildId(importText());
    if (!id) return setMsg("Paste a build ID (the number shown in the in-game build browser) or a link containing it.");
    setBusy(true);
    setMsg(null);
    try {
      const b = await fetchCommunityBuild(id, state.data()!);
      loadBuild(b);
      setImportText("");
      setMsg(`Imported "${b.name}" (${b.items.length} items)`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const share = async () => {
    setBusy(true);
    setMsg(null);
    const b: Build = state.snapshot();
    let url: string;
    try {
      const id = await saveShared(b, state.souls());
      url = `${location.origin}${location.pathname}?b=${id}`;
    } catch {
      // PocketBase unavailable: fall back to a self-contained link
      url = `${location.origin}${location.pathname}#build=${encodeBuild(b, state.souls())}`;
    }
    history.replaceState(null, "", url);
    try {
      await navigator.clipboard.writeText(url);
      setMsg("Share link copied to clipboard");
    } catch {
      setMsg(url);
    }
    setBusy(false);
  };

  const community = () => state.data()?.communityBuilds[state.build.heroId] ?? [];

  return (
    <div class="panel flex flex-wrap items-center gap-3 p-3">
      <HeroPicker />
      <input
        class="input min-w-48 flex-1"
        placeholder="Build name"
        value={state.build.name}
        onInput={(e) => (state.setBuild("name", e.currentTarget.value), state.persist())}
      />
      <Show when={community().length}>
        <select
          class="input"
          value=""
          onChange={(e) => {
            const cb = community().find((c) => String(c.id) === e.currentTarget.value);
            if (cb) loadBuild({ name: cb.name, heroId: cb.heroId, items: cb.items, categories: cb.categories, abilityOrder: cb.abilityOrder, imbues: cb.imbues, sourceBuildId: cb.id });
            e.currentTarget.value = "";
          }}
        >
          <option value="">Popular builds…</option>
          <For each={community()}>{(c) => <option value={c.id}>{c.name}</option>}</For>
        </select>
      </Show>
      <form class="flex gap-2" onSubmit={doImport}>
        <input class="input w-48" placeholder="Paste build ID / link" value={importText()} onInput={(e) => setImportText(e.currentTarget.value)} />
        <button class="btn" type="submit" disabled={busy() || !importText().trim()}>
          Import
        </button>
      </form>
      <button class="btn" onClick={share} disabled={busy() || !state.build.heroId}>
        Share
      </button>
      <button class="btn" onClick={() => state.loadBuild({ name: state.build.name, heroId: state.build.heroId, items: [] })} disabled={!state.build.items.length}>
        Clear
      </button>
      <Show when={msg()}>
        <p class="w-full text-sm break-all text-muted">{msg()}</p>
      </Show>
    </div>
  );
}
