import type { GameData } from "@/data/types";
import type { RunConfig, RunResult } from "@/sim/scenarios";
import SimWorker from "@/sim/worker.ts?worker";

let worker: Worker | null = null;
let sentData = false;
let running = false;
let nextId = 1;

/** Run a simulation in the worker. Starting a new run cancels the one in flight. */
export function runSimulation(data: GameData, config: RunConfig, onProgress: (done: number, total: number) => void): Promise<RunResult> {
  if (worker && running) {
    // the worker loop is synchronous, so cancelling means replacing the worker
    worker.terminate();
    worker = null;
    sentData = false;
  }
  worker ??= new SimWorker();
  const id = nextId++;
  const w = worker;
  running = true;
  return new Promise((resolve, reject) => {
    w.onmessage = (ev) => {
      const m = ev.data;
      if (m.id !== id) return;
      if (m.type === "progress") return onProgress(m.done, m.total);
      running = false;
      if (m.type === "result") resolve(m.result);
      else reject(new Error(m.message));
    };
    w.postMessage({ type: "run", id, data: sentData ? undefined : data, config: JSON.parse(JSON.stringify(config)) });
    sentData = true;
  });
}
