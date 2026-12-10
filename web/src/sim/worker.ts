/// <reference lib="webworker" />
// Runs simulations off the main thread. Messages:
//   in:  { type: "run", id, data?, config }            full scenario run (results panel)
//        { type: "scores", id, data?, config, objective } per-fight objective scores (optimizer)
//   out: { type: "progress", id, done, total } | { type: "result", id, result } | { type: "error", id, message }
import type { GameData } from "@/data/types";
import { OBJECTIVES, type ObjectiveId } from "./objectives";
import { Simulator, type RunConfig } from "./scenarios";

let sim: Simulator | null = null;

type Msg =
  | { type: "run"; id: number; data?: GameData; config: RunConfig }
  | { type: "scores"; id: number; data?: GameData; config: RunConfig; objective: ObjectiveId };

self.onmessage = (ev: MessageEvent<Msg>) => {
  const msg = ev.data;
  try {
    if (msg.data) sim = new Simulator(msg.data);
    if (!sim) throw new Error("game data not loaded");
    if (msg.type === "scores") {
      postMessage({ type: "result", id: msg.id, result: sim.scores(msg.config, OBJECTIVES[msg.objective]) });
      return;
    }
    const result = sim.run(msg.config, (done, total) => postMessage({ type: "progress", id: msg.id, done, total }));
    postMessage({ type: "result", id: msg.id, result });
  } catch (err) {
    postMessage({ type: "error", id: msg.id, message: err instanceof Error ? err.message : String(err) });
  }
};
