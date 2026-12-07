// Pull recent matches from deadlock-api.com, extract their fights and write
// public/data/calibration.json (real-world fight outcomes used to tune and
// check the simulator).
//
//   docker compose run --rm match-data                       # ~400 matches per rank band, last 7 days
//   docker compose run --rm match-data --per-band 1000 --days 14
//   docker compose run --rm match-data --aggregate-only      # rebuild from the local cache
//
// Extracted fights are cached in .match-cache/ (a few KB per match), so
// re-runs only fetch matches they haven't seen.
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { aggregate, BANDS } from "./matchdata/aggregate.mjs";
import { EXTRACT_VERSION, extractMatch } from "./matchdata/extract.mjs";

const API = "https://api.deadlock-api.com";
const CACHE = new URL(`../.match-cache/v${EXTRACT_VERSION}/`, import.meta.url);
const OUT = new URL("../public/data/calibration.json", import.meta.url);

const { values: args } = parseArgs({
  options: {
    "per-band": { type: "string", default: "400" },
    days: { type: "string", default: "7" },
    concurrency: { type: "string", default: "3" },
    "aggregate-only": { type: "boolean", default: false },
  },
});

async function get(url, attempt = 1) {
  const res = await fetch(url, { headers: { accept: "application/json", "user-agent": "dlb-sim-calibration" } });
  if ((res.status === 429 || res.status >= 500) && attempt < 6) {
    const wait = Number(res.headers.get("retry-after")) || 2 ** attempt;
    await new Promise((r) => setTimeout(r, wait * 1000));
    return get(url, attempt + 1);
  }
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}

async function listMatches(band, perBand, days) {
  const [lo, hi] = BANDS[band];
  const since = Math.floor(Date.now() / 1000) - days * 86400;
  const q = new URLSearchParams({
    include_info: "true",
    game_mode: "normal",
    min_unix_timestamp: String(since),
    min_duration_s: "900",
    min_average_badge: String(lo),
    max_average_badge: String(hi),
    order_by: "start_time",
    order_direction: "desc",
    limit: String(perBand),
  });
  const rows = await get(`${API}/v1/matches/metadata?${q}`);
  return rows.map((r) => ({ id: r.match_id, badge: r.average_badge }));
}

async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (i < items.length) await fn(items[i++]);
    }),
  );
}

await mkdir(CACHE, { recursive: true });

if (!args["aggregate-only"]) {
  const perBand = Number(args["per-band"]);
  const days = Number(args.days);
  const cached = new Set((await readdir(CACHE)).map((f) => f.replace(/\.json$/, "")));
  const todo = [];
  for (const band of ["low", "mid", "high"]) {
    const list = await listMatches(band, perBand, days);
    const fresh = list.filter((m) => !cached.has(String(m.id)));
    console.log(`${band}: ${list.length} matches listed, ${fresh.length} new`);
    todo.push(...fresh);
  }
  let done = 0;
  let skipped = 0;
  await pool(todo, Number(args.concurrency), async (m) => {
    try {
      const meta = await get(`${API}/v1/matches/${m.id}/metadata`);
      const ex = extractMatch({ ...meta, average_badge: m.badge });
      // cache misses too (as null) so they aren't retried every run
      await writeFile(new URL(`${m.id}.json`, CACHE), JSON.stringify(ex));
      if (!ex) skipped++;
    } catch (err) {
      skipped++;
      console.warn(`match ${m.id}: ${err.message}`);
    }
    if (++done % 50 === 0) console.log(`  ${done}/${todo.length} fetched`);
  });
  console.log(`fetched ${done}, skipped ${skipped} (no path data or errors)`);
}

const extracts = [];
for (const f of await readdir(CACHE)) {
  const ex = JSON.parse(await readFile(new URL(f, CACHE), "utf8"));
  if (ex) extracts.push(ex);
}
const cal = aggregate(extracts);
await writeFile(OUT, JSON.stringify(cal));
console.log(`${cal.meta.matches} matches, ${cal.meta.fights} fights -> ${OUT.pathname}`);
console.log("per band:", cal.meta.matchesPerBand);
for (const [k, c] of Object.entries(cal.situations.all?.all ?? {}).sort((a, b) => b[1].n - a[1].n))
  console.log(`  ${k.padEnd(4)} n=${String(c.n).padStart(6)} death ${c.death} escape ${c.escape} wipe ${c.wipe} kills ${c.kills} dur ${c.duration}s ttk ${c.ttk}`);
