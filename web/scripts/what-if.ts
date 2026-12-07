// Compare a hero's popular build with and without some items, same fights.
//   docker compose run --rm web-build sh -c "pnpm what-if Ivy 30000 'Echo Shard' 'Refresher'"
// Each listed item is tested on its own (added to what the build owns at that
// soul count), then all together. Uses the "all ranks" calibration if present.
import { existsSync, readFileSync } from "node:fs";
import type { Calibration } from "../src/data/calibration";
import type { GameData } from "../src/data/types";
import { DEFAULT_SKILL } from "../src/sim/engine";
import { buyItems } from "../src/sim/loadout";
import { SCENARIOS, Simulator, type RunConfig, type ScenarioStats } from "../src/sim/scenarios";
import { normalizeBuild, popularBuild } from "../src/state";

const DATA = new URL("../public/data/", import.meta.url);
const game: GameData = JSON.parse(readFileSync(new URL("game.json", DATA), "utf8"));
const cal: Calibration | null = existsSync(new URL("calibration.json", DATA)) ? JSON.parse(readFileSync(new URL("calibration.json", DATA), "utf8")) : null;
const [heroName = "Ivy", soulsArg = "30000", ...itemNames] = process.argv.slice(2);
const souls = Number(soulsArg);
const hero = game.heroes.find((h) => h.name.toLowerCase() === heroName.toLowerCase());
if (!hero) throw new Error(`no hero ${heroName}`);
const build = normalizeBuild(popularBuild(game, hero.id)!);
const itemsById = new Map(game.items.map((i) => [i.id, i]));
const extra = itemNames.map((n) => {
  const it = game.items.find((i) => i.name.toLowerCase() === n.toLowerCase());
  if (!it) throw new Error(`no item ${n}`);
  return it;
});
const base = buyItems(build, souls, itemsById)
  .map((i) => i.id)
  .filter((id) => !extra.some((e) => e.id === id));
console.log(`${hero.name} "${build.name}" at ${souls} souls owns: ${base.map((id) => itemsById.get(id)!.name).join(", ")}`);

const sim = new Simulator(game);
const band = cal?.sim?.all;
function run(owned: number[]) {
  const cfg: RunConfig = {
    build: { ...build, items: [...build.items, ...extra.map((e) => e.id).filter((id) => !build.items.includes(id))] },
    souls,
    enemySoulRatio: 1,
    iterations: 600,
    seed: 11,
    scenarios: ["duel", "1v2", "1v3", "2v2", "6v6"],
    skill: band?.skill ?? DEFAULT_SKILL,
    othersSkill: band?.skill ?? DEFAULT_SKILL,
    params: band?.params,
    mobility: band?.mobility,
    overrides: { owned },
  };
  return sim.run(cfg).results;
}
const show = (s: ScenarioStats) =>
  `${SCENARIOS.find((x) => x.id === s.scenario)!.name.padEnd(16)} died ${pct(s.deaths / s.fights)}  escaped ${pct(s.escaped / s.fights)}  enemy wiped ${pct(s.win / s.fights)}  kills ${s.kills.toFixed(2)}`;
const pct = (x: number) => `${(x * 100).toFixed(0).padStart(3)}%`;

const variants: [string, number[]][] = [["build as bought", base]];
for (const e of extra) variants.push([`+ ${e.name}`, [...base, e.id]]);
if (extra.length > 1) variants.push([`+ ${extra.map((e) => e.name).join(" + ")}`, [...base, ...extra.map((e) => e.id)]]);
for (const [label, owned] of variants) {
  console.log(`\n${label}`);
  for (const s of run(owned)) console.log("  " + show(s));
}
