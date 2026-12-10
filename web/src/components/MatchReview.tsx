// Match review: load a real match (by id, or from a player's history) and see
// how well each player built, with concrete things that would have helped.
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { BAND_LABELS, type Band } from "@/data/calibration";
import type { Item } from "@/data/types";
import { loadItemStats } from "@/lib/itemStats";
import { bandOf, buildAt, fmtTime, loadMatch, matchHistory, parseAccount, searchPlayers, stateAt, steamNames, type HistoryRow, type Match, type MatchPlayer, type SteamPlayer } from "@/lib/match";
import { improve, type ImproveResult } from "@/lib/optimizer";
import { lineupAt, reviewMatch, type Checkpoint, type Insight, type PlayerReview, type Severity, type TeamNotes } from "@/lib/review";
import { state } from "@/state";
import { tipHandlers } from "./ItemTooltip";
import { ItemIcon } from "./Shop";

const ACCOUNT_KEY = "dlb-sim-account";
const TEAM = ["Amber", "Sapphire"];
const k = (x: number) => `${(x / 1000).toFixed(1)}k`;
const signed = (x: number, d = 2) => `${x > 0 ? "+" : x < 0 ? "−" : "±"}${Math.abs(x).toFixed(d)}`;
const pp = (x: number) => `${x > 0 ? "+" : x < 0 ? "−" : "±"}${Math.abs(x * 100).toFixed(1)} pp`;

const SEVERITY: Record<Severity, { label: string; icon: string; cls: string }> = {
  high: { label: "Big", icon: "▲▲", cls: "text-loss" },
  medium: { label: "Worth fixing", icon: "▲", cls: "text-accent" },
  low: { label: "Minor", icon: "•", cls: "text-muted" },
  good: { label: "Good", icon: "✓", cls: "text-win" },
};

function Icons(props: { items: Item[]; size?: string }) {
  return (
    <div class="flex flex-wrap gap-0.5">
      <For each={props.items}>
        {(it) => (
          <span {...tipHandlers(() => it)}>
            <ItemIcon item={it} size={props.size ?? "h-6 w-6"} />
          </span>
        )}
      </For>
    </div>
  );
}

function HeroIcon(props: { heroId: number; size?: string }) {
  const h = () => state.heroesById().get(props.heroId);
  return (
    <Show when={h()?.image} fallback={<span class="text-xs">{h()?.name}</span>}>
      <img src={h()!.image!} alt={h()!.name} title={h()!.name} class={`${props.size ?? "h-7 w-7"} shrink-0 rounded object-cover`} />
    </Show>
  );
}

function InsightRow(props: { i: Insight }) {
  const s = () => SEVERITY[props.i.severity];
  return (
    <li class="border-t border-line/60 py-2 first:border-t-0">
      <div class="flex items-baseline gap-2">
        <span class={`w-28 shrink-0 text-xs font-semibold ${s().cls}`}>
          {s().icon} {s().label}
        </span>
        <div class="min-w-0">
          <div class="font-medium">{props.i.title}</div>
          <p class="text-xs text-muted">{props.i.detail}</p>
          <Show when={props.i.items?.length}>
            <div class="mt-1 flex items-center gap-2">
              <span class="text-[11px] text-muted">{props.i.severity === "good" ? "" : props.i.title.includes("lose") ? "Items:" : props.i.title.includes("weaker") ? "Missing:" : "Consider:"}</span>
              <Icons items={props.i.items!} />
            </div>
          </Show>
        </div>
      </div>
    </li>
  );
}

export function MatchReview() {
  const [matchId, setMatchId] = createSignal("");
  const [query, setQuery] = createSignal("");
  const [account, setAccount] = createSignal<number | null>(Number(localStorage.getItem(ACCOUNT_KEY)) || null);
  const [found, setFound] = createSignal<SteamPlayer[] | null>(null);
  const [history, setHistory] = createSignal<HistoryRow[] | null>(null);
  const [match, setMatch] = createSignal<Match | null>(null);
  const [names, setNames] = createSignal<Map<number, SteamPlayer>>(new Map());
  const [reviews, setReviews] = createSignal<PlayerReview[]>([]);
  const [teams, setTeams] = createSignal<TeamNotes[]>([]);
  const [progress, setProgress] = createSignal<{ done: number; total: number } | null>(null);
  const [selected, setSelected] = createSignal<number | null>(null);
  const [busy, setBusy] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [band, setBand] = createSignal<Band>("all");
  let run = 0;
  onCleanup(() => run++);

  onMount(() => {
    const h = new URLSearchParams(location.hash.slice(1));
    if (h.get("match")) {
      setMatchId(h.get("match")!);
      void open(Number(h.get("match")));
    } else if (account()) void showHistory(account()!);
  });

  async function findPlayer() {
    setError(null);
    const q = query().trim();
    if (!q) return;
    const id = /^\d+$/.test(q) || q.includes("steamcommunity.com/profiles/") ? parseAccount(q) : null;
    if (id) return pickAccount(id);
    setBusy("Searching…");
    try {
      setFound(await searchPlayers(q));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function pickAccount(id: number) {
    setAccount(id);
    localStorage.setItem(ACCOUNT_KEY, String(id));
    setFound(null);
    await showHistory(id);
  }

  async function showHistory(id: number) {
    setBusy("Loading match history…");
    try {
      const rows = await matchHistory(id);
      setHistory(rows.slice(0, 25));
      void steamNames([id]).then((m) => setNames((old) => new Map([...old, ...m])));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function open(id: number) {
    if (!id) return;
    const my = ++run;
    setError(null);
    setReviews([]);
    setTeams([]);
    setSelected(null);
    setMatch(null);
    location.hash = `match=${id}`;
    setBusy("Loading match…");
    try {
      const data = state.data()!;
      const [m, stats] = await Promise.all([loadMatch(id, data), loadItemStats()]);
      if (my !== run) return;
      setMatch(m);
      const b = bandOf(m.badge);
      setBand(b);
      void steamNames(m.players.map((p) => p.accountId)).then((n) => my === run && setNames((old) => new Map([...old, ...n])));
      const me = m.players.find((p) => p.accountId === account());
      if (me) setSelected(me.slot);
      setBusy(null);
      const cal = state.calibration()?.sim?.[b];
      const result = await reviewMatch({
        data,
        stats,
        match: m,
        band: b,
        skill: cal?.skill ?? state.bandSkill(),
        othersSkill: cal?.skill ?? state.bandSkill(),
        params: cal?.params,
        mobility: cal?.mobility,
        first: me ? m.players.filter((p) => p.team === me.team).map((p) => p.slot) : undefined,
        onPlayer: (r) => my === run && setReviews((rs) => [...rs, r]),
        onProgress: (done, total) => my === run && setProgress({ done, total }),
      });
      if (my !== run) return;
      setReviews(result.players);
      setTeams(result.teams);
    } catch (err) {
      if (my === run) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (my === run) {
        setBusy(null);
        setProgress(null);
      }
    }
  }

  const reviewOf = (slot: number) => reviews().find((r) => r.player.slot === slot);
  const nameOf = (p: MatchPlayer) => names().get(p.accountId)?.personaname ?? (p.accountId ? `#${p.accountId}` : "anonymous");
  const heroName = (id: number) => state.heroesById().get(id)?.name ?? "New hero (not in game data yet)";

  return (
    <div class="space-y-3">
      <section class="panel space-y-3 p-4">
        <div class="flex flex-wrap items-end gap-4">
          <form
            class="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void open(Number(matchId().trim()));
            }}
          >
            <label class="block">
              <span class="label mb-1 block">Match ID</span>
              <input class="input w-40" inputmode="numeric" placeholder="e.g. 151787773" value={matchId()} onInput={(e) => setMatchId(e.currentTarget.value.replace(/\D/g, ""))} />
            </label>
            <button class="btn btn-primary px-3 py-1.5" disabled={!matchId()}>
              Review
            </button>
          </form>
          <span class="pb-2 text-xs text-muted">or</span>
          <form
            class="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void findPlayer();
            }}
          >
            <label class="block">
              <span class="label mb-1 block">Your Steam name, profile URL or ID</span>
              <input class="input w-72" placeholder="name, steamcommunity.com/profiles/…" value={query()} onInput={(e) => setQuery(e.currentTarget.value)} />
            </label>
            <button class="btn px-3 py-1.5" disabled={!query().trim()}>
              Find matches
            </button>
          </form>
          <Show when={account()}>
            <span class="pb-2 text-xs text-muted">
              You: {names().get(account()!)?.personaname ?? `#${account()}`}{" "}
              <button class="underline hover:text-ink" onClick={() => void showHistory(account()!)}>
                recent matches
              </button>
            </span>
          </Show>
        </div>
        <Show when={busy()}>
          <p class="text-sm text-muted">{busy()}</p>
        </Show>
        <Show when={error()}>
          <p class="text-sm text-loss">{error()}</p>
        </Show>
        <Show when={found()}>
          {(f) => (
            <div>
              <Show when={f().length} fallback={<p class="text-sm text-muted">No players found.</p>}>
                <div class="flex flex-wrap gap-2">
                  <For each={f().slice(0, 12)}>
                    {(p) => (
                      <button class="btn flex items-center gap-2 px-2 py-1 text-sm" onClick={() => void pickAccount(p.account_id)}>
                        <Show when={p.avatarmedium}>
                          <img src={p.avatarmedium} alt="" class="h-6 w-6 rounded" />
                        </Show>
                        {p.personaname}
                      </button>
                    )}
                  </For>
                </div>
              </Show>
            </div>
          )}
        </Show>
        <Show when={history() && !match()}>
          <div class="overflow-x-auto">
            <table class="w-full text-sm">
              <thead class="text-xs text-muted">
                <tr>
                  <th class="text-left font-normal">Hero</th>
                  <th class="text-left font-normal">Result</th>
                  <th class="text-right font-normal">K / D / A</th>
                  <th class="text-right font-normal">Net worth</th>
                  <th class="text-right font-normal">Length</th>
                  <th class="text-right font-normal">When</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                <For each={history()!}>
                  {(h) => (
                    <tr class="cursor-pointer border-t border-line/60 hover:bg-panel-2" onClick={() => void open(h.match_id)}>
                      <td class="py-1">
                        <span class="flex items-center gap-2">
                          <HeroIcon heroId={h.hero_id} size="h-6 w-6" /> {heroName(h.hero_id)}
                        </span>
                      </td>
                      <td class={h.match_result === h.player_team ? "text-win" : "text-loss"}>{h.match_result === h.player_team ? "Win" : "Loss"}</td>
                      <td class="text-right tabular-nums">
                        {h.player_kills} / {h.player_deaths} / {h.player_assists}
                      </td>
                      <td class="text-right tabular-nums">{k(h.net_worth)}</td>
                      <td class="text-right tabular-nums">{fmtTime(h.match_duration_s)}</td>
                      <td class="text-right text-xs text-muted">{new Date(h.start_time * 1000).toLocaleString()}</td>
                      <td class="pl-2 text-right text-xs text-accent">Review ›</td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </div>
        </Show>
      </section>

      <Show when={match()}>
        {(m) => (
          <>
            <section class="panel space-y-3 p-4">
              <div class="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                <h2 class="text-lg font-semibold">Match {m().id}</h2>
                <span class="text-sm text-muted">
                  {new Date(m().start * 1000).toLocaleString()} · {fmtTime(m().duration)} · {TEAM[m().winner]} won · {BAND_LABELS[band()]}
                  {m().badge ? "" : " (rank unknown)"}
                </span>
                <Show when={history()}>
                  <button class="ml-auto text-xs text-muted underline hover:text-ink" onClick={() => setMatch(null)}>
                    ‹ back to matches
                  </button>
                </Show>
              </div>
              <Show when={progress()}>
                {(p) => (
                  <div>
                    <div class="h-1.5 overflow-hidden rounded bg-panel-2" role="progressbar" aria-valuenow={p().done} aria-valuemax={p().total}>
                      <div class="h-full bg-accent transition-[width]" style={{ width: `${(p().done / p().total) * 100}%` }} />
                    </div>
                    <p class="mt-1 text-xs text-muted">
                      Simulating everyone's items against the real enemy team at {checkpointLabel(m())}… players fill in as they finish.
                    </p>
                  </div>
                )}
              </Show>
              <div class="grid gap-4 xl:grid-cols-2">
                <For each={[0, 1]}>
                  {(team) => (
                    <div>
                      <h3 class="label mb-1">
                        {TEAM[team]} {m().winner === team ? "· won" : "· lost"}
                      </h3>
                      <table class="w-full text-sm">
                        <thead class="text-xs text-muted">
                          <tr>
                            <th class="text-left font-normal">Player</th>
                            <th class="text-right font-normal">K/D/A</th>
                            <th class="text-right font-normal">Souls</th>
                            <th class="text-right font-normal" title="Simulated net kills per fight of their items minus the typical loadout for the hero at the same souls, against this enemy team (average over the match)">
                              Items vs typical
                            </th>
                            <th class="pl-3 text-right font-normal" title="Average souls held unspent after laning">
                              Banked
                            </th>
                            <th class="w-28 pl-3 text-left font-normal" title="Build score relative to this lobby: simulated value 50%, real item win rates 30%, unspent souls 20%">
                              Build score
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          <For each={m().players.filter((p) => p.team === team)}>
                            {(p) => {
                              const r = () => reviewOf(p.slot);
                              const pending = () => (state.heroesById().has(p.heroId) ? "…" : "n/a");
                              return (
                                <tr
                                  class="cursor-pointer border-t border-line/60 hover:bg-panel-2"
                                  classList={{ "bg-accent/10": selected() === p.slot, "outline outline-1 outline-accent/50": p.accountId === account() }}
                                  onClick={() => setSelected(p.slot)}
                                >
                                  <td class="py-1">
                                    <span class="flex items-center gap-2">
                                      <HeroIcon heroId={p.heroId} />
                                      <span class="min-w-0">
                                        <span class="block truncate">{nameOf(p)}</span>
                                        <span class="block text-[11px] text-muted">{heroName(p.heroId)}</span>
                                      </span>
                                    </span>
                                  </td>
                                  <td class="text-right whitespace-nowrap tabular-nums">
                                    {p.kills}/{p.deaths}/{p.assists}
                                  </td>
                                  <td class="text-right tabular-nums">{k(p.netWorth)}</td>
                                  <td class="text-right tabular-nums" classList={{ "text-muted": !!r() && Math.abs(r()!.sim) < 2 * r()!.simSe }}>
                                    {r() ? signed(r()!.sim) : pending()}
                                  </td>
                                  <td class="pl-3 text-right tabular-nums">{r() ? k(r()!.avgUnspent) : pending()}</td>
                                  <td class="pl-3">
                                    <Show when={r()?.score !== undefined} fallback={<span class="text-xs text-muted">{r() ? "…" : ""}</span>}>
                                      <span class="flex items-center gap-2">
                                        <span class="h-1.5 w-14 overflow-hidden rounded bg-panel-2">
                                          <span class="block h-full rounded bg-accent" style={{ width: `${r()!.score}%` }} />
                                        </span>
                                        <span class="tabular-nums">{r()!.score}</span>
                                      </span>
                                    </Show>
                                  </td>
                                </tr>
                              );
                            }}
                          </For>
                        </tbody>
                      </table>
                      <Show when={teams().find((t) => t.team === team)}>
                        {(t) => (
                          <ul class="mt-2 text-sm">
                            <For each={t().insights}>{(i) => <InsightRow i={i} />}</For>
                          </ul>
                        )}
                      </Show>
                    </div>
                  )}
                </For>
              </div>
            </section>
            <Show when={selected() !== null && m().players.find((p) => p.slot === selected())}>
              {(p) => <PlayerDetail match={m()} player={p()} review={reviewOf(p().slot)} name={nameOf(p())} band={band()} />}
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}

function checkpointLabel(m: Match) {
  const ts = [600, 1200, 1800].filter((t) => t < m.duration - 120).map(fmtTime);
  return [...ts, "the end"].join(", ");
}

function PlayerDetail(props: { match: Match; player: MatchPlayer; review?: PlayerReview; name: string; band: Band }) {
  const [improving, setImproving] = createSignal<number | null>(null);
  const [improved, setImproved] = createSignal<{ t: number; r: ImproveResult } | null>(null);
  const [prog, setProg] = createSignal<string | null>(null);
  const heroName = () => state.heroesById().get(props.player.heroId)?.name ?? "";
  const timeline = createMemo(() => {
    const items = new Map(state.data()!.items.map((i) => [i.id, i]));
    return props.player.raw.items
      .filter((e) => items.has(e.item_id))
      .map((e) => ({ t: e.game_time_s, item: items.get(e.item_id)!, sold: e.sold_time_s }))
      .sort((a, b) => a.t - b.t);
  });

  function openInSimulator(c: Checkpoint) {
    state.loadBuild(buildAt(props.player, c.state, heroName()));
    state.setSouls(c.state.souls);
    state.setSandbox({ mode: "custom", owned: [...c.state.owned], ranks: { ...c.state.ranks } });
    state.persist();
    history.replaceState(null, "", location.pathname + location.search);
    window.dispatchEvent(new CustomEvent("dlb-view", { detail: "build" }));
  }

  async function findBetter(c: Checkpoint) {
    setImproving(c.time);
    setImproved(null);
    try {
      const data = state.data()!;
      const cal = state.calibration()?.sim?.[props.band];
      const stats = await loadItemStats();
      const s = stateAt(props.player, c.time, data);
      const r = await improve(
        {
          data,
          stats,
          build: buildAt(props.player, s, heroName()),
          souls: s.souls,
          objective: "balanced",
          simWeight: stats ? 0.5 : 1,
          band: props.band,
          skill: cal?.skill ?? state.bandSkill(),
          othersSkill: cal?.skill ?? state.bandSkill(),
          params: cal?.params,
          mobility: cal?.mobility,
          ranks: s.ranks,
          lineup: lineupAt(props.match, props.player, c.time, data, (id) => state.heroesById().get(id)?.name ?? ""),
          onProgress: (d, t, note) => setProg(`${Math.round((d / t) * 100)}% · ${note}`),
        },
        s.owned,
      );
      setImproved({ t: c.time, r });
    } catch (err) {
      setProg(err instanceof Error ? err.message : String(err));
    } finally {
      setImproving(null);
    }
  }

  return (
    <section class="panel space-y-4 p-4">
      <div class="flex flex-wrap items-center gap-3">
        <HeroIcon heroId={props.player.heroId} size="h-10 w-10" />
        <div>
          <h2 class="text-lg font-semibold">
            {props.name} · {heroName()}
          </h2>
          <p class="text-xs text-muted">
            {props.player.kills}/{props.player.deaths}/{props.player.assists} · {k(props.player.netWorth)} souls · {props.player.lastHits} last hits · damage taken{" "}
            {k(props.player.taken.bullet + props.player.taken.melee)} bullet/melee, {k(props.player.taken.spirit)} spirit
          </p>
        </div>
        <Show when={props.review?.score !== undefined}>
          <div class="ml-auto text-right">
            <div class="label">Build score</div>
            <div class="text-2xl font-bold tabular-nums">{props.review!.score}</div>
            <div class="text-[11px] text-muted">relative to this lobby</div>
          </div>
        </Show>
      </div>

      <Show
        when={props.review}
        fallback={<p class="text-sm text-muted">{state.heroesById().has(props.player.heroId) ? "Simulating this player's builds…" : "This hero isn't in the game data yet, so it can't be simulated (refresh game data)."}</p>}
      >
        {(r) => (
          <div class="grid gap-4 xl:grid-cols-[1fr_1fr]">
            <div>
              <h3 class="label mb-1">What would have helped</h3>
              <Show when={r().insights.length} fallback={<p class="text-sm text-muted">Nothing stands out: items and spending were in line with typical {heroName()} players.</p>}>
                <ul class="text-sm">
                  <For each={r().insights}>{(i) => <InsightRow i={i} />}</For>
                </ul>
              </Show>
            </div>
            <div>
              <h3 class="label mb-1">Items over the match vs the typical {heroName()} loadout</h3>
              <table class="w-full text-sm">
                <thead class="text-xs text-muted">
                  <tr>
                    <th class="text-left font-normal">When</th>
                    <th class="text-left font-normal">Owned / typical at the same souls</th>
                    <th class="text-right font-normal" title="Simulated net kills per fight vs the typical loadout, against this enemy team; grey = within noise">
                      Sim
                    </th>
                    <th class="text-right font-normal" title="Real data: average win-rate delta per item on this hero (same net worth) of owned items minus the typical loadout's">
                      Real
                    </th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  <For each={r().checkpoints}>
                    {(c) => (
                      <tr class="border-t border-line/60 align-top">
                        <td class="py-1.5 pr-2 whitespace-nowrap">
                          {c.label}
                          <div class="text-[11px] text-muted">
                            {k(c.state.souls)} · {k(c.state.unspent)} unspent
                          </div>
                        </td>
                        <td class="py-1.5">
                          <Icons items={c.state.items} />
                          <div class="mt-1 opacity-60">
                            <Icons items={c.typical} size="h-5 w-5" />
                          </div>
                        </td>
                        <td class="py-1.5 text-right whitespace-nowrap tabular-nums" classList={{ "text-muted": Math.abs(c.sim) < 2 * c.simSe }}>
                          {signed(c.sim)}
                          <div class="text-[11px] text-muted">±{(2 * c.simSe).toFixed(2)}</div>
                        </td>
                        <td class="py-1.5 text-right tabular-nums">{pp(c.real)}</td>
                        <td class="py-1.5 pl-2 text-right">
                          <div class="flex flex-col items-end gap-1">
                            <button class="btn px-2 py-0.5 text-xs whitespace-nowrap" disabled={improving() !== null} onClick={() => void findBetter(c)} title="Try every item swap at this moment against this enemy team (takes a few minutes)">
                              {improving() === c.time ? "Working…" : "Find better items"}
                            </button>
                            <button class="text-[11px] text-muted underline hover:text-ink" onClick={() => openInSimulator(c)}>
                              Open in simulator
                            </button>
                          </div>
                        </td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
              <Show when={improving() !== null && prog()}>
                <p class="mt-1 truncate text-xs text-muted">{prog()}</p>
              </Show>
              <Show when={improved()}>
                {(x) => (
                  <div class="mt-3 rounded-md border border-line p-3">
                    <h4 class="label mb-1">Better items at {fmtTime(x().t)}, against this enemy team</h4>
                    <Show when={x().r.suggestions.length} fallback={<p class="text-sm text-muted">No swap beat their items on both the simulation and real data.</p>}>
                      <ul class="space-y-1 text-sm">
                        <For each={x().r.suggestions.slice(0, 6)}>
                          {(s) => (
                            <li class="flex items-center justify-between gap-2">
                              <span class="flex items-center gap-1.5">
                                <Show when={s.remove} fallback={<span class="text-xs text-muted">add</span>}>
                                  <Icons items={[s.remove!]} />
                                  <span class="text-xs">{s.remove!.name}</span>
                                  <span class="text-muted">→</span>
                                </Show>
                                <Icons items={[s.add]} />
                                <span class="text-xs">{s.add.name}</span>
                              </span>
                              <span class="text-xs whitespace-nowrap text-muted tabular-nums" title="simulated net kills/fight · real win-rate change">
                                <span classList={{ "text-ink": Math.abs(s.sim) >= 2 * s.simSe }}>{signed(s.sim)}</span> · {s.realKnown ? pp(s.real) : "–"}
                              </span>
                            </li>
                          )}
                        </For>
                      </ul>
                    </Show>
                    <Show when={x().r.leftover > 500}>
                      <p class="mt-1 text-xs text-muted">{x().r.leftover.toLocaleString()} souls were unspent at this point; additions use them.</p>
                    </Show>
                  </div>
                )}
              </Show>
            </div>
          </div>
        )}
      </Show>

      <div class="grid gap-4 xl:grid-cols-[1fr_1fr]">
        <div>
          <h3 class="label mb-1">Purchases</h3>
          <div class="flex flex-wrap gap-x-3 gap-y-1.5 text-xs">
            <For each={timeline()}>
              {(e) => (
                <span class="flex items-center gap-1" classList={{ "opacity-50": e.sold > 0 }} title={e.sold ? `sold or upgraded at ${fmtTime(e.sold)}` : ""}>
                  <span class="text-muted tabular-nums">{fmtTime(e.t)}</span>
                  <span {...tipHandlers(() => e.item)}>
                    <ItemIcon item={e.item} size="h-6 w-6" />
                  </span>
                </span>
              )}
            </For>
          </div>
          <p class="mt-1 text-[11px] text-muted">Faded: later sold or upgraded into something else.</p>
        </div>
        <div>
          <h3 class="label mb-1">Deaths</h3>
          <Show when={props.player.deathList.length} fallback={<p class="text-sm text-muted">No deaths.</p>}>
            <table class="w-full text-xs">
              <thead class="text-muted">
                <tr>
                  <th class="text-left font-normal">Time</th>
                  <th class="text-left font-normal">Killed by</th>
                  <Show when={props.match.hasPaths}>
                    <th class="text-right font-normal" title="Allies (including you) vs enemies within 30 m">
                      Situation
                    </th>
                  </Show>
                  <th class="text-right font-normal">Time to kill</th>
                  <th class="text-right font-normal">Unspent souls</th>
                </tr>
              </thead>
              <tbody>
                <For each={props.player.deathList}>
                  {(d) => (
                    <tr class="border-t border-line/60">
                      <td class="py-1 tabular-nums">{fmtTime(d.time)}</td>
                      <td>
                        <Show when={d.killer} fallback="–">
                          <span class="flex items-center gap-1">
                            <HeroIcon heroId={d.killer!.heroId} size="h-5 w-5" />
                            {state.heroesById().get(d.killer!.heroId)?.name}
                          </span>
                        </Show>
                      </td>
                      <Show when={props.match.hasPaths}>
                        <td class="text-right tabular-nums" classList={{ "text-loss": d.enemiesNear >= d.alliesNear + 2 }}>
                          {d.alliesNear + 1}v{d.enemiesNear}
                        </td>
                      </Show>
                      <td class="text-right tabular-nums">{d.timeToKill.toFixed(1)}s</td>
                      <td class="text-right tabular-nums" classList={{ "text-accent": d.unspent >= 3000 }}>
                        ~{k(d.unspent)}
                      </td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </Show>
        </div>
      </div>
    </section>
  );
}
