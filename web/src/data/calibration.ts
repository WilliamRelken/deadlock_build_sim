// Shape of public/data/calibration.json (scripts/match-data.mjs + scripts/calibrate.ts).
import type { SimParams, Skill } from "@/sim/engine";

/** real outcomes of one situation, from one player's point of view */
export interface CalibrationCell {
  n: number;
  death: number | null;
  /** went below 35% HP and lived */
  escape: number | null;
  lowRate: number | null;
  kills: number | null;
  /** the other side all died */
  wipe: number | null;
  duration: number | null;
  ttk: number | null;
  timeToDeath: number | null;
}

export interface HeroCalibration {
  games: number;
  headshot: number | null;
  accuracy: number | null;
  fights: CalibrationCell;
  oneVsOne: CalibrationCell | null;
  outnumbered: CalibrationCell | null;
  damageShare: { bullet: number; ability: number; melee: number; misc: number } | null;
  /** damage share by source class name (ability/item/weapon) */
  sources: Record<string, number>;
}

export interface SimCalibration {
  skill: Skill;
  params: SimParams;
  mobility: Record<string, number>;
  loss: number;
  fit: Record<
    string,
    {
      real: { death: number; escape: number | null; wipe: number; timeToDeath: number | null; duration?: number | null; lowRate?: number | null; n: number };
      sim: { death: number; escape: number | null; wipe: number; timeToDeath: number | null; duration?: number; lowRate?: number };
    }
  >;
}

export type Band = "all" | "low" | "mid" | "high";
export type Bracket = "all" | "lane" | "early" | "mid" | "late";

export interface Calibration {
  meta: {
    generatedAt: string;
    matches: number;
    fights: number;
    matchesPerBand: Record<string, number>;
    bands: Record<string, [number, number]>;
    brackets: Record<string, [number, number | null]>;
  };
  skill: Record<string, { headshot: number; accuracy: number }>;
  /** band -> soul bracket -> situation (scenario id) -> outcomes */
  situations: Record<string, Record<string, Record<string, CalibrationCell>>>;
  /** hero id -> band -> numbers */
  heroes: Record<string, Record<string, HeroCalibration>>;
  sim?: Record<string, SimCalibration>;
}

export const BAND_LABELS: Record<Band, string> = {
  all: "All ranks",
  low: "Initiate – Arcanist",
  mid: "Ritualist – Oracle",
  high: "Phantom – Eternus",
};

export function bracketFor(cal: Calibration, souls: number): Bracket {
  for (const [k, [lo, hi]] of Object.entries(cal.meta.brackets)) if (k !== "all" && souls >= lo && (hi === null || souls < hi)) return k as Bracket;
  return "all";
}
