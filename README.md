# Deadlock Build Simulator

Build (or import) a Deadlock build and simulate it in duels, outnumbered fights,
skirmishes and 6v6 teamfights against random heroes on their popular community
builds. Reports win / survive / kill rates, stall time, damage and best/worst
duel matchups, optionally compared against the hero's most popular build.

SolidJS + Vite (static build) served by PocketBase, which also stores shared
builds. The simulation runs in a Web Worker in the browser.

## Develop

    cp .env.example .env                    # PB_PORT if 8090 is taken
    docker compose up -d                    # vite :3000, pocketbase :${PB_PORT}
    docker compose run --rm web-data        # refresh web/public/data/game.json from deadlock-api.com
    docker compose run --rm web-build       # static build -> web/dist (served by pb)
    docker compose run --rm web-build sh -c "pnpm smoke Haze 20000"   # engine sanity check in node

### Real-match calibration

    docker compose run --rm match-data                        # ~400 recent matches per rank band -> fights -> calibration.json
    docker compose run --rm web-build sh -c "pnpm calibrate"  # fit sim behaviour per band -> calibration.json .sim

`match-data` fetches each match's metadata (per-second positions and HP for all
players, deaths, damage by source), groups contacts between enemies within
30 m into fights, and records who died, who dropped below 35% HP and lived
(escapes), wipes and time to death, per rank band, soul bracket and situation
(1v1, 1v2, ... teamfight), plus per-hero escape rates, headshot rates and
damage by ability. Extracts are cached in `web/.match-cache/`, so re-runs only
fetch new matches (`--aggregate-only` rebuilds without the network).
`calibrate` searches aim and the escape/retreat parameters so simulated
outcomes match the real ones; bands can be fitted in parallel with
`BANDS=low NO_MERGE=1`, then merged by a run with `BANDS=`.

Add `?run` to the URL to simulate on load (`?b=<id>` = shared build, `#build=...` = self-contained link).

## Deploy

    cp compose.override.yml.example compose.override.yml   # Traefik labels, no --dev
    docker compose run --rm web-build && docker compose up -d
    # or: docker build -t dlb_sim . (PocketBase + baked static build; mount /app/pb/pb_data)

## Layout

| Path | What |
|---|---|
| `web/scripts/fetch-data.mjs` | Snapshot of heroes, abilities, shop items and 3 popular builds per hero |
| `web/src/sim/loadout.ts` | Build + souls -> level, boons, owned items, ability ranks, stat sheet |
| `web/src/sim/effects.ts` | Ability/item properties -> castable actions and passive procs (heuristics + per-item handlers) |
| `web/src/sim/engine.ts` | Fixed-timestep fight simulation |
| `web/src/sim/scenarios.ts` | Scenarios and the Monte Carlo runner |
| `web/scripts/match-data.mjs`, `matchdata/` | Real-match ingest: fight extraction and aggregation |
| `web/scripts/calibrate.ts` | Fits simulator parameters to real fights per rank band |
| `web/src/lib/match.ts`, `review.ts` | Match review: match parsing (loadouts over time, damage by type, deaths) and per-player analysis |
| `pb/pb_migrations` | `builds` collection (public create/read, immutable) |

## Build optimizer

The "Improve this build / Generate a build" panel scores items by simulated
value (paired: every candidate faces exactly the same fights, spread over a
pool of web workers) blended with real per-hero item performance from
`item-stats.json`: pick rate, buy time and win-rate change versus the hero at
the same final net worth (controls for "rich players buy expensive items"),
shrunk for small samples. Improve tries every item in and out of the loadout
at the current souls and re-checks the best swaps with 3x the fights.
Generate buys the best value-per-soul item phase by phase (4k to 45k souls),
selling the weakest when slots are full, and orders sections by real buy time.
Results can be compared against the hero's typical real loadout (items 30%+
of players buy, in buy-time order), a fairer baseline than a community
build's item list. Generated builds beat baselines in the simulation by
construction (they're optimized against it); trust picks where the simulated
and real columns agree.

`docker compose run --rm web-data` refreshes item-stats.json with game.json.

## Match review

The "Match review" tab loads a match by id, or a player's recent matches
(Steam name, profile URL or id), straight from deadlock-api.com in the
browser. Each player's exact items, imbues and ability ranks are rebuilt at
10/20/30 min and at the end, and simulated against that match's real enemy
team (everyone's own loadout and souls at that moment), compared fight for
fight with the typical loadout for their hero at the same souls and ability
ranks. Alongside: real item win-rate deltas, souls left unspent (relative to
the lobby; net worth is only sampled every few minutes, so per-death figures
are estimates), damage taken by type against the resist they bought,
anti-heal against healing-heavy teams, and how outnumbered each death was.
The build score is relative to the lobby (simulation 50%, real item data 30%,
unspent souls 20%). "Find better items" runs the optimizer at any checkpoint
against the real enemy team; "Open in simulator" loads that exact loadout in
Custom mode. Heroes missing from game.json are listed but not simulated.

## Model limits

No real movement, cover, melee/parry, minions or objectives; one engagement
distance per fight. Fighters either commit or poke (back off early); when one
runs, whether the getaway works starts from the real escape rate for that
situation and rank band, adjusted by HP, hero mobility, ready escape tools
(Refresher / Echo Shard can bring them back), slows and the pursuers' gap
closers. A fitted damage scale stands in for damage the model lacks (melee,
utility-read abilities). Hero abilities are read generically from tooltip
numbers plus a hand-picked escape-tool list, so single heroes can be off (e.g.
Ivy duels better here than in real matches); the UI shows real per-hero
numbers next to simulated ones. Best for comparing builds, not predicting
matches.

`pnpm what-if <hero> <souls> '<item>' ...` compares a hero's popular build with
and without items over the same fights.
