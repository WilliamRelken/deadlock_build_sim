/// <reference lib="webworker" />
// Runs simulations off the main thread. Messages:
//   in:  { type: "run", id, data?: GameData, config: RunConfig }
//   out: { type: "progress", id, done, total } | { type: "result", id, result } | { type: "error", id, message }
import type { GameData } from "@/data/types";
import { Simulator, type RunConfig } from "./scenarios";

let sim: Simulator | null = null;

self.onmessage = (ev: MessageEvent<{ type: "run"; id: number; data?: GameData; config: RunConfig }>) => {
  const { id, data, config } = ev.data;
  try {
    if (data) sim = new Simulator(data);
    if (!sim) throw new Error("game data not loaded");
    const result = sim.run(config, (done, total) => postMessage({ type: "progress", id, done, total }));
    postMessage({ type: "result", id, result });
  } catch (err) {
    postMessage({ type: "error", id, message: err instanceof Error ? err.message : String(err) });
  }
};
