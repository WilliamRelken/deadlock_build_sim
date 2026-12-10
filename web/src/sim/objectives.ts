// What "a better build" means for the optimizer: a per-fight score for "you",
// and which scenarios count (with weights).
import type { FighterResult, FightResult } from "./engine";

export type ObjectiveId = "balanced" | "teamfight" | "survival" | "duel";

export interface Objective {
  id: ObjectiveId;
  label: string;
  blurb: string;
  /** scenario id -> weight */
  scenarios: Record<string, number>;
  /** score of one fight from your point of view */
  score: (me: FighterResult, r: FightResult) => number;
  /** unit shown next to values */
  unit: string;
}

const died = (me: FighterResult) => (me.alive ? 0 : 1);

export const OBJECTIVES: Record<ObjectiveId, Objective> = {
  balanced: {
    id: "balanced",
    label: "Balanced",
    blurb: "Net kills per fight (kills minus deaths) over duel, 1v2, 2v2 and teamfight.",
    scenarios: { duel: 1, "1v2": 1, "2v2": 1, "6v6": 1 },
    score: (me) => me.kills - died(me),
    unit: "net kills / fight",
  },
  teamfight: {
    id: "teamfight",
    label: "Teamfight impact",
    blurb: "Team wipes won minus lost, plus a share for your kills and assists, in 2v2 and 6v6.",
    scenarios: { "2v2": 1, "6v6": 2 },
    score: (me, r) => (r.wiped === 1 ? 1 : 0) - (r.wiped === 0 ? 1 : 0) + 0.25 * (me.kills + 0.5 * me.assists) - 0.25 * died(me),
    unit: "fight score",
  },
  survival: {
    id: "survival",
    label: "Survival",
    blurb: "Staying alive (by fighting or getting away) in 1v2, 1v3 and teamfights.",
    scenarios: { "1v2": 1, "1v3": 1, "6v6": 1 },
    score: (me) => 1 - died(me),
    unit: "survival rate",
  },
  duel: {
    id: "duel",
    label: "Dueling",
    blurb: "Net kills in 1v1 duels.",
    scenarios: { duel: 1 },
    score: (me) => me.kills - died(me),
    unit: "net kills / duel",
  },
};
