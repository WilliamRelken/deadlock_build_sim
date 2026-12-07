// Quick sanity check of the simulator outside the browser:
//   docker compose run --rm web-build sh -c "pnpm install && pnpm smoke [heroName] [souls]"
import { readFileSync } from "node:fs";
import type { GameData } from "../src/data/types";
import { Simulator, DEFAULT_CONFIG } from "../src/sim/scenarios";
import { makeKit } from "../src/sim/effects";
import { makeLoadout } from "../src/sim/loadout";

const data: GameData = JSON.parse(readFileSync(new URL("../public/data/game.json", import.meta.url), "utf8"));
const heroName = process.argv[2] ?? "Haze";
const souls = +(process.argv[3] ?? 20000);
const hero = data.heroes.find((h) => h.name.toLowerCase() === heroName.toLowerCase())!;
const cb = data.communityBuilds[hero.id][0];
const build = { name: cb.name, heroId: hero.id, items: cb.items, abilityOrder: cb.abilityOrder };
const itemsById = new Map(data.items.map((i) => [i.id, i]));

const lo = makeLoadout(data, itemsById, build, souls);
const kit = makeKit(lo);
console.log(`${hero.name} @ ${souls} souls: level ${lo.level}, ${lo.boons} boons, items:`, lo.items.map((i) => i.name).join(", "));
console.log("stats", Object.fromEntries(Object.entries(lo.stats).map(([k, v]) => [k, typeof v === "number" ? +v.toFixed(3) : v])));
for (const a of kit.actions) console.log(`  [${a.trigger}] ${a.name} cd ${a.cooldown.toFixed(1)}s: ${a.notes.join("; ")}`);
console.log("procs", Object.keys(kit.procs).filter((k) => (kit.procs as unknown as Record<string, unknown>)[k] !== undefined));

const sim = new Simulator(data);
const res = sim.run({ ...DEFAULT_CONFIG, build, souls, iterations: 200 });
console.log(`ran in ${res.elapsedMs.toFixed(0)}ms`);
for (const r of res.results)
  console.log(
    `${r.scenario.padEnd(5)} win ${(r.win / r.fights * 100).toFixed(0)}% loss ${(r.loss / r.fights * 100).toFixed(0)}% draw ${(r.draw / r.fights * 100).toFixed(0)}%  survive ${(r.survive / r.fights * 100).toFixed(0)}%  K ${r.kills.toFixed(2)} A ${r.assists.toFixed(2)}  dmg ${(r.bulletDamage).toFixed(0)}b/${r.spiritDamage.toFixed(0)}s  ttd ${r.timeToDeath?.toFixed(1) ?? "-"}s  dur ${r.avgDuration.toFixed(1)}s`,
  );
