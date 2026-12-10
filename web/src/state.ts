// App-wide state: game data, the build being edited, sim settings and results.
import { createMemo, createRoot, createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import type { Band, Calibration } from "@/data/calibration";
import type { Build, BuildCategory, GameData, Hero, Item } from "@/data/types";
import { makeKit } from "@/sim/effects";
import { DEFAULT_SKILL, type Skill } from "@/sim/engine";
import { makeLoadout, type LoadoutOverrides } from "@/sim/loadout";

export type Aim = "below" | "bracket" | "above";
import { SCENARIOS, type RunResult } from "@/sim/scenarios";

const LS_KEY = "dlbsim.build.v1";

/** Build with categories filled in (older shares / data have a flat list only). */
export function normalizeBuild(b: Build): Build {
  const categories: BuildCategory[] = b.categories?.length ? b.categories.map((c) => ({ name: c.name, items: [...c.items] })) : [{ name: "Build", items: [...b.items] }];
  return {
    name: b.name ?? "",
    heroId: b.heroId,
    items: categories.flatMap((c) => c.items),
    categories,
    abilityOrder: b.abilityOrder ? [...b.abilityOrder] : [],
    imbues: { ...(b.imbues ?? {}) },
    sourceBuildId: b.sourceBuildId,
  };
}

export const state = createRoot(() => {
  const [data, setData] = createSignal<GameData | null>(null);
  const [calibration, setCalibration] = createSignal<Calibration | null>(null);
  const [build, setBuild] = createStore<Build>({ name: "", heroId: 0, items: [], categories: [{ name: "Build", items: [] }], abilityOrder: [], imbues: {} });
  /** "Custom" sandbox: hand-picked purchases and ability ranks instead of the soul slider's auto-buy */
  const [sandbox, setSandbox] = createStore({
    mode: "auto" as "auto" | "custom",
    owned: [] as number[],
    ranks: {} as Record<number, number>,
  });
  /** category the shop adds into */
  const [activeCategory, setActiveCategory] = createSignal(0);
  const [souls, setSouls] = createSignal(20000);
  const [settings, setSettings] = createStore({
    enemySoulRatio: 1,
    iterations: 300,
    seed: 1,
    scenarios: SCENARIOS.map((s) => s.id),
    /** baseline for the ▲▼ comparison */
    compareWith: "typical" as "typical" | "popular" | "none",
    band: "all" as Band,
    aim: "bracket" as Aim,
  });
  const [result, setResult] = createSignal<RunResult | null>(null);
  const [progress, setProgress] = createSignal<{ done: number; total: number } | null>(null);
  const [error, setError] = createSignal<string | null>(null);

  const itemsById = createMemo(() => new Map<number, Item>((data()?.items ?? []).map((i) => [i.id, i])));
  const heroesById = createMemo(() => new Map<number, Hero>((data()?.heroes ?? []).map((h) => [h.id, h])));
  const hero = createMemo(() => heroesById().get(build.heroId) ?? null);

  const overrides = createMemo<LoadoutOverrides | undefined>(() =>
    sandbox.mode === "custom" ? { owned: [...sandbox.owned], ranks: { ...sandbox.ranks } } : undefined,
  );

  /** a plain copy of the build (store proxies don't survive postMessage / JSON well) */
  function snapshot(): Build {
    return JSON.parse(JSON.stringify(build));
  }

  /** loadout + kit at the selected soul count, for the stat sheet */
  const kit = createMemo(() => {
    const d = data();
    if (!d || !hero()) return null;
    try {
      // touch the store fields so the memo tracks them
      const b: Build = { name: build.name, heroId: build.heroId, items: [...build.items], abilityOrder: build.abilityOrder ? [...build.abilityOrder] : [], imbues: { ...build.imbues } };
      return makeKit(makeLoadout(d, itemsById(), b, souls(), overrides()));
    } catch (err) {
      console.error(err);
      return null;
    }
  });

  // ---- build editing (categories are the source of truth; items is their flattening) ----
  function setCategories(cats: BuildCategory[]) {
    setBuild("categories", cats);
    setBuild("items", cats.flatMap((c) => c.items));
    persist();
  }
  const cats = () => (build.categories ?? []).map((c) => ({ name: c.name, items: [...c.items] }));
  function addItem(id: number) {
    if (build.items.includes(id)) return;
    const c = cats();
    if (!c.length) c.push({ name: "Build", items: [] });
    const i = Math.min(activeCategory(), c.length - 1);
    c[i].items.push(id);
    setCategories(c);
  }
  function removeItem(id: number) {
    setCategories(cats().map((c) => ({ ...c, items: c.items.filter((x) => x !== id) })));
    setSandbox("owned", (o) => o.filter((x) => x !== id));
  }
  /** move an item to category `to` before position `index` (end if omitted) */
  function moveItem(id: number, to: number, index?: number) {
    const c = cats();
    for (const cat of c) {
      const at = cat.items.indexOf(id);
      if (at >= 0) {
        cat.items.splice(at, 1);
        // removing first shifts later positions within the same category
        if (cat === c[to] && index !== undefined && at < index) index--;
      }
    }
    const dest = c[to].items;
    dest.splice(index ?? dest.length, 0, id);
    setCategories(c);
  }
  /** put `newId` where `oldId` is in the build (or add it), and keep Custom purchases in step */
  function replaceItem(oldId: number | undefined, newId: number) {
    const c = cats();
    const at = oldId === undefined ? null : c.find((cat) => cat.items.includes(oldId));
    if (build.items.includes(newId)) {
      for (const cat of c) cat.items = cat.items.filter((x) => x !== newId);
    }
    if (at && oldId !== undefined) at.items.splice(at.items.indexOf(oldId), 1, newId);
    else (c[Math.min(activeCategory(), c.length - 1)] ?? c[0]).items.push(newId);
    setCategories(c);
    if (sandbox.mode === "custom") setSandbox("owned", (o) => [...o.filter((x) => x !== oldId && x !== newId), newId]);
    persist();
  }

  function addCategory(name = "New section") {
    const c = cats();
    c.push({ name, items: [] });
    setCategories(c);
    setActiveCategory(c.length - 1);
  }
  function renameCategory(i: number, name: string) {
    const c = cats();
    c[i].name = name;
    setCategories(c);
  }
  function removeCategory(i: number) {
    const c = cats();
    // keep the items: fold them into the previous (or next) section
    const [gone] = c.splice(i, 1);
    if (c.length) c[Math.max(0, i - 1)].items.push(...gone.items);
    else c.push({ name: "Build", items: gone.items });
    setCategories(c);
    setActiveCategory(Math.max(0, Math.min(activeCategory(), c.length - 1)));
  }
  function loadBuild(b: Build) {
    const n = normalizeBuild(b);
    setBuild(n);
    setActiveCategory(Math.max(0, (n.categories?.length ?? 1) - 1));
    setSandbox({ mode: "auto", owned: [], ranks: {} });
    setResult(null);
    persist();
  }

  /** imbue an item into an ability (saved with the build) */
  function setImbue(itemId: number, abilityId: number) {
    setBuild("imbues", { ...build.imbues, [itemId]: abilityId });
    persist();
  }

  // ---- custom sandbox ----
  function setMode(mode: "auto" | "custom") {
    if (mode === "custom" && sandbox.mode === "auto") {
      // start from what the soul slider would own right now
      const k = kit();
      setSandbox({
        owned: k?.loadout.items.map((i) => i.id) ?? [],
        ranks: Object.fromEntries(k?.loadout.abilities.filter((a) => a.unlocked).map((a) => [a.ability.id, a.rank]) ?? []),
      });
    }
    setSandbox("mode", mode);
    persist();
  }
  /** buy or sell one item in custom mode (buying an upgrade consumes its components) */
  function toggleOwned(id: number) {
    const it = itemsById().get(id);
    if (!it) return;
    if (sandbox.owned.includes(id)) setSandbox("owned", (o) => o.filter((x) => x !== id));
    else setSandbox("owned", (o) => [...o.filter((x) => !it.components.includes(x)), id]);
    persist();
  }
  function setRank(abilityId: number, rank: number | null) {
    if (rank === null) setSandbox("ranks", abilityId, undefined!);
    else setSandbox("ranks", abilityId, Math.max(0, Math.min(3, rank)));
    persist();
  }

  function persist() {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify({ build, souls: souls(), sandbox }));
    } catch {
      /* private mode */
    }
  }
  function restore(): { build: Build; souls: number; sandbox?: typeof sandbox } | null {
    try {
      const raw = localStorage.getItem(LS_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  /** everyone's skill in the chosen rank band (fitted to real matches when available) */
  const bandSkill = createMemo<Skill>(() => calibration()?.sim?.[settings.band]?.skill ?? DEFAULT_SKILL);
  /** your skill: the band's, nudged by the aim setting */
  const yourSkill = createMemo<Skill>(() => {
    const s = bandSkill();
    const d = settings.aim === "above" ? 1 : settings.aim === "below" ? -1 : 0;
    return {
      accuracy: Math.min(0.9, Math.max(0.1, s.accuracy * (1 + 0.25 * d))),
      headshot: Math.min(0.6, Math.max(0.02, s.headshot * (1 + 0.4 * d))),
      abilityHit: Math.min(0.95, Math.max(0.3, s.abilityHit + 0.1 * d)),
      reaction: Math.max(0.15, s.reaction * (1 - 0.3 * d)),
    };
  });

  return {
    data, setData, calibration, setCalibration, bandSkill, yourSkill, build, setBuild, souls, setSouls, settings, setSettings,
    result, setResult, progress, setProgress, error, setError,
    itemsById, heroesById, hero, kit, persist, restore, snapshot,
    sandbox, setSandbox, overrides, setMode, toggleOwned, setRank, setImbue,
    activeCategory, setActiveCategory, setCategories, addItem, removeItem, replaceItem, moveItem, addCategory, renameCategory, removeCategory, loadBuild,
  };
});

export function popularBuild(d: GameData, heroId: number): Build | null {
  const cb = d.communityBuilds[heroId]?.[0];
  return cb
    ? normalizeBuild({ name: cb.name, heroId, items: [...cb.items], categories: cb.categories, abilityOrder: [...cb.abilityOrder], imbues: cb.imbues, sourceBuildId: cb.id })
    : null;
}

export const fmt = {
  pct: (x: number) => `${Math.round(x * 100)}%`,
  num: (x: number) => (Math.abs(x) >= 1000 ? `${(x / 1000).toFixed(1)}k` : x.toFixed(0)),
  souls: (x: number) => `${(x / 1000).toFixed(x % 1000 ? 1 : 0)}k`,
};
