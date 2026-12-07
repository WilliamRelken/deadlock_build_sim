// Shape of public/data/game.json (written by scripts/fetch-data.mjs).

/** A numeric game property. See props() in scripts/fetch-data.mjs. */
export interface Prop {
  v: number;
  /** stat_scale: value grows by s * <stat st> (spirit power for damage) */
  s?: number;
  st?: string;
  /** stat granted by an item (MODIFIER_VALUE_*) */
  p?: string;
  /** 1 when only conditionally applied (active, proc, below X% health, ...) */
  c?: 1;
  /** 1 when it only affects the imbued ability (imbue items) */
  i?: 1;
}
export type Props = Record<string, Prop>;

export interface Weapon {
  bulletDamage: number;
  bullets: number;
  cycleTime: number;
  burstCount: number;
  intraBurstCycleTime: number;
  clipSize: number;
  reloadDuration: number;
  reloadSingle: boolean;
  critStart: number;
  critEnd: number;
  /** meters */
  falloffStart: number;
  falloffEnd: number;
  falloffEndScale: number;
  range: number;
}

export interface Level {
  level: number;
  souls: number;
  boon: boolean;
  abilityPoints: number;
  abilityUnlocks: number;
}

export interface Hero {
  id: number;
  name: string;
  image: string | null;
  smallImage: string | null;
  type: string | null;
  base: {
    maxHealth: number;
    healthRegen: number;
    moveSpeed: number;
    sprintSpeed: number;
    lightMelee: number;
    heavyMelee: number;
    critDamageReceivedScale: number;
    techResist: number;
    bulletResist: number;
  };
  perBoon: {
    bulletDamage: number;
    health: number;
    meleeDamage: number;
    spiritPower: number;
    bulletResist: number;
    techResist: number;
  };
  weapon: Weapon | null;
  /** class name of the hero's gun (a damage source name in match data) */
  weaponClass: string | null;
  abilities: number[];
  levels: Level[];
  investBonuses: Record<string, { souls: number; bonus: number }[]>;
}

export interface AbilityUpgradeProp {
  name: string;
  bonus: number;
  type: "EAddToBase" | "EAddToScale" | "EMultiplyScale" | string;
  filter?: string;
}

export interface Ability {
  id: number;
  /** e.g. ability_sleep_dagger; matches damage sources in match data */
  className: string;
  name: string;
  image: string | null;
  ult: boolean;
  props: Props;
  upgrades: AbilityUpgradeProp[][];
  desc: string;
}

export type Slot = "weapon" | "vitality" | "spirit";

/** One block of the in-game item tooltip. `text` marks highlights as **bold** and breaks as \n. */
export interface TipSection {
  type: "innate" | "passive" | "active" | string;
  stats: { label: string; value: string; big?: 1 }[];
  text?: string;
  cooldown?: number;
}

export interface Item {
  id: number;
  className: string;
  name: string;
  image: string | null;
  slot: Slot;
  tier: number;
  cost: number;
  active: boolean;
  components: number[];
  props: Props;
  desc: string;
  /** Street Brawl-only item (not buyable in normal matches) */
  brawl?: boolean;
  /** imbues into one ability: any, or non-ultimate only */
  imbue?: "any" | "non_ult";
  /** tooltip as shown in game (older snapshots: missing) */
  tip?: TipSection[];
}

export interface AbilityOrderStep {
  id: number;
  /** 2 = unlock, 1 = spend ability points */
  kind: number;
  delta: number;
}

export interface BuildCategory {
  name: string;
  items: number[];
}

export interface CommunityBuild {
  id: number;
  name: string;
  heroId: number;
  items: number[];
  categories?: BuildCategory[];
  /** imbue item id -> ability id */
  imbues?: Record<number, number>;
  abilityOrder: AbilityOrderStep[];
}

export interface GameData {
  meta: { fetchedAt: string; source: string };
  heroes: Hero[];
  abilities: Record<string, Ability>;
  items: Item[];
  communityBuilds: Record<string, CommunityBuild[]>;
}

/** A user's build, as edited in the UI, shared via PocketBase and simulated. */
export interface Build {
  name: string;
  heroId: number;
  /** purchase order (all categories, flattened) */
  items: number[];
  /** named sections as in the in-game build editor ("Laning", "Mid game"...) */
  categories?: BuildCategory[];
  abilityOrder?: AbilityOrderStep[];
  /** imbue item id -> ability it's imbued into (default: see resolveImbues) */
  imbues?: Record<number, number>;
  sourceBuildId?: number;
}

/** Street Brawl-only items: the tier-5 (9999-soul) set, with art under /items/brawl/ */
export function isBrawlItem(it: Pick<Item, "brawl" | "image" | "tier">): boolean {
  return !!it.brawl || (it.image ?? "").includes("/items/brawl/");
}
