/**
 * Loop City content catalog: buildings, cards, mayors, scenarios, pledges,
 * perks, factions, districts, events. Pure data + pure predicate functions.
 *
 * Numbers follow docs/game-design.md §3–§6. Values the design leaves open
 * (mine/port/station/commercial costs, new-farm jobs, mayor cards, perks,
 * pledge pool, extra techs) are defined here and noted with `// design:`.
 */
import type {
  BuildingCategory,
  BuildingDef,
  BuildingDefId,
  BuildingStats,
  CardDef,
  CardDefId,
  CityEventType,
  DistrictId,
  FactionId,
  MayorId,
  PerkId,
  PledgeId,
  ScenarioId,
  TermSnapshot,
} from "./types.ts";

// ---------------------------------------------------------------------------
// Rule constants
// ---------------------------------------------------------------------------

export const RULES_VERSION = "rules-0.1.0";
export const CONTENT_VERSION = "content-0.1.0";
export const SAVE_VERSION = 1;

export const MAP_SIZE = 12;
export const TOTAL_TURNS = 32;
export const TERM_LENGTH = 8;
export const AP_PER_TURN = 3;
export const HAND_SIZE = 5;
export const STORAGE_CAP = 12;
export const ORE_DEPOSIT = 24;
export const START_POPULATION = 4;
export const START_FOOD = 3;
export const START_FUNDS = 18;
export const BANKRUPTCY_LINE = -10;
export const LOAN_AMOUNT = 6;
export const LOAN_REPAYMENTS: readonly number[] = [3, 3, 3];
export const ROAD_COST = 1;
export const FLOODWALL_COST = 4;
export const EXPORT_SLOTS = 3;
export const EXPORT_PRICES: readonly number[] = [6, 4, 2];
export const RECESSION_PRICES: readonly number[] = [3, 2, 1];
export const MAX_ACTIVE_EVENTS = 2;
export const EVENT_COOLDOWN = 4;
export const PETITION_THRESHOLD = 8;
export const PETITION_PENALTY = 6;
export const STARTUP_OFFER_COST = 4;
export const POLLUTION_MAX = 20;
export const BASE_SUPPORT = 50;
export const FRIENDLY_SUPPORT = 55;
export const TERM_GOAL_PENALTY = 5;

export const FACTION_IDS: readonly FactionId[] = [
  "union",
  "capitalists",
  "residents",
  "environmentalists",
  "technocrats",
];

export const FACTION_NAMES: Record<FactionId, string> = {
  union: "労働組合",
  capitalists: "資本家",
  residents: "住民派",
  environmentalists: "環境派",
  technocrats: "科学技術派",
};

export const FACTION_REWARD: Record<FactionId, CardDefId> = {
  union: "job_training",
  capitalists: "corporate_attraction",
  residents: "public_housing",
  environmentalists: "env_regulation",
  technocrats: "research_subsidy",
};

// ---------------------------------------------------------------------------
// Buildings
// ---------------------------------------------------------------------------

function stats(partial: Partial<BuildingStats>): BuildingStats {
  return {
    housing: 0,
    jobs: 0,
    powerDemand: 0,
    powerSupply: 0,
    upkeep: 0,
    food: 0,
    ore: 0,
    research: 0,
    ...partial,
  };
}

interface BuildingInput {
  name: string;
  category: BuildingCategory;
  terrain?: BuildingDef["terrain"];
  buildCost: number;
  stats: Partial<BuildingStats>;
  upgradedStats?: Partial<BuildingStats>;
  sellable?: boolean;
  pausable?: boolean;
  industry?: boolean;
  publicFacility?: boolean;
  description: string;
}

function building(id: BuildingDefId, input: BuildingInput): BuildingDef {
  return {
    id,
    name: input.name,
    category: input.category,
    terrain: input.terrain ?? "plains",
    buildCost: input.buildCost,
    stats: stats(input.stats),
    upgradedStats: input.upgradedStats ?? {},
    sellable: input.sellable ?? true,
    pausable: input.pausable ?? true,
    industry: input.industry ?? false,
    publicFacility: input.publicFacility ?? false,
    description: input.description,
  };
}

export const BUILDINGS: Record<BuildingDefId, BuildingDef> = {
  town_hall: building("town_hall", {
    name: "市庁舎",
    category: "civic",
    buildCost: 0,
    stats: { jobs: 3 },
    sellable: false,
    pausable: false,
    publicFacility: true,
    description: "雇用3。常に接続。売却・休止不可。",
  }),
  existing_house: building("existing_house", {
    name: "既存住宅",
    category: "residential",
    buildCost: 4,
    stats: { housing: 6, powerDemand: 1, upkeep: 0 },
    description: "初期インフラ。住宅容量6、電力1。",
  }),
  existing_farm: building("existing_farm", {
    name: "初期農場",
    category: "farm",
    buildCost: 4,
    stats: { food: 3, jobs: 2, powerDemand: 1, upkeep: 1 },
    description: "初期インフラ。食料+3、雇用2、電力1、維持費1。",
  }),
  existing_power: building("existing_power", {
    name: "発電設備",
    category: "power",
    buildCost: 6,
    stats: { powerSupply: 4, jobs: 1, upkeep: 1 },
    description: "初期インフラ。供給電力4（自己起動）、雇用1、維持費1。",
  }),
  house: building("house", {
    name: "住宅",
    category: "residential",
    buildCost: 4,
    stats: { housing: 4, powerDemand: 1, upkeep: 1 },
    upgradedStats: { housing: 6 },
    description: "住宅容量+4、電力1、維持費1。",
  }),
  farm: building("farm", {
    name: "農場",
    category: "farm",
    buildCost: 4,
    // design: new farms supply 1 job (initial farm supplies 2).
    stats: { food: 3, jobs: 1, powerDemand: 1, upkeep: 1 },
    upgradedStats: { food: 4 },
    description: "食料+3、雇用1、電力1、維持費1。",
  }),
  power_plant: building("power_plant", {
    name: "発電所",
    category: "power",
    buildCost: 6,
    stats: { powerSupply: 4, jobs: 1, upkeep: 2 },
    upgradedStats: { powerSupply: 6 },
    description: "供給電力+4（自己起動）、雇用1、維持費2。",
  }),
  park: building("park", {
    name: "公園",
    category: "park",
    buildCost: 4,
    stats: { upkeep: 1 },
    upgradedStats: { upkeep: 0 },
    publicFacility: true,
    description: "工業施設に隣接すると公害−1。幸福度+2、環境派支持+2。維持費1。",
  }),
  workshop: building("workshop", {
    name: "工房",
    category: "workshop",
    buildCost: 6,
    stats: { jobs: 2, powerDemand: 1, upkeep: 1 },
    upgradedStats: { jobs: 3 },
    industry: true,
    description: "雇用2。鋼材1→完成品1。電力1、維持費1、公害+1。",
  }),
  mine: building("mine", {
    name: "鉱山",
    category: "mine",
    terrain: "ore",
    // design: mine 4 funds / 1 AP, upkeep 1, no power.
    buildCost: 4,
    stats: { jobs: 2, ore: 2, upkeep: 1 },
    upgradedStats: { jobs: 3 },
    industry: true,
    description: "鉱床に建設。鉄鉱石+2（埋蔵量まで）、雇用2、維持費1。",
  }),
  steel_mill: building("steel_mill", {
    name: "製鉄所",
    category: "steel_mill",
    buildCost: 8,
    stats: { jobs: 2, powerDemand: 2, upkeep: 2 },
    upgradedStats: { upkeep: 1 },
    industry: true,
    description: "鉄鉱石2→鋼材1。雇用2、電力2、維持費2、公害+2。",
  }),
  port: building("port", {
    name: "港",
    category: "port",
    terrain: "waterfront",
    // design: port 6 funds / 1 AP, upkeep 1, no power.
    buildCost: 6,
    stats: { jobs: 1, upkeep: 1 },
    upgradedStats: { jobs: 2 },
    description: "水際に建設。完成品を毎期最大3個輸出（6・4・2）。雇用1、維持費1。",
  }),
  university: building("university", {
    name: "大学",
    category: "university",
    buildCost: 8,
    stats: { jobs: 1, powerDemand: 1, upkeep: 2, research: 1 },
    upgradedStats: { research: 2 },
    publicFacility: true,
    description: "研究+1、雇用1、電力1、維持費2。",
  }),
  station: building("station", {
    name: "駅",
    category: "station",
    buildCost: 5,
    stats: { jobs: 1, upkeep: 1 },
    upgradedStats: { jobs: 2 },
    publicFacility: true,
    description: "渋滞−3。住宅・商業が隣接すると駅前商店街（税収+2）。雇用1、維持費1。",
  }),
  commercial: building("commercial", {
    name: "商業施設",
    category: "commercial",
    buildCost: 5,
    stats: { jobs: 2, powerDemand: 1, upkeep: 1 },
    upgradedStats: { jobs: 3 },
    description: "雇用2、電力1、維持費1。駅前商店街の構成要素。",
  }),
  public_housing: building("public_housing", {
    name: "公営住宅",
    category: "residential",
    buildCost: 5,
    stats: { housing: 5, powerDemand: 1, upkeep: 1 },
    upgradedStats: { housing: 7 },
    publicFacility: true,
    description: "住宅容量+5、電力1、維持費1。",
  }),
};

export function buildingStats(defId: BuildingDefId, upgraded: boolean): BuildingStats {
  const def = BUILDINGS[defId];
  return upgraded ? { ...def.stats, ...def.upgradedStats } : def.stats;
}

// ---------------------------------------------------------------------------
// Cards
// ---------------------------------------------------------------------------

interface CardInput {
  name: string;
  kind: CardDef["kind"];
  cost: number;
  ap: number;
  building?: BuildingDefId;
  duration?: number;
  params?: Record<string, number>;
  upgraded: CardDef["upgraded"];
  description: string;
  faction?: FactionId;
  pool: CardDef["pool"];
}

function card(id: CardDefId, input: CardInput): CardDef {
  return { id, params: {}, ...input };
}

export const CARDS: Record<CardDefId, CardDef> = {
  // --- construction ---
  house: card("house", {
    name: "住宅",
    kind: "construction",
    cost: 4,
    ap: 1,
    building: "house",
    upgraded: { description: "住宅容量+6" },
    description: "住宅容量+4",
    pool: "basic",
  }),
  farm: card("farm", {
    name: "農場",
    kind: "construction",
    cost: 4,
    ap: 1,
    building: "farm",
    upgraded: { description: "食料+4" },
    description: "食料+3",
    pool: "basic",
  }),
  power_plant: card("power_plant", {
    name: "発電所",
    kind: "construction",
    cost: 6,
    ap: 2,
    building: "power_plant",
    upgraded: { description: "供給電力+6" },
    description: "供給電力+4",
    pool: "basic",
  }),
  park: card("park", {
    name: "公園",
    kind: "construction",
    cost: 4,
    ap: 1,
    building: "park",
    upgraded: { description: "近隣の公害を緩和（維持費0）" },
    description: "近隣の公害を緩和",
    pool: "basic",
  }),
  workshop: card("workshop", {
    name: "工房",
    kind: "construction",
    cost: 6,
    ap: 2,
    building: "workshop",
    upgraded: { description: "雇用+3・完成品加工" },
    description: "雇用+2・完成品加工",
    pool: "industry",
  }),
  mine: card("mine", {
    name: "鉱山",
    kind: "construction",
    cost: 4,
    ap: 1,
    building: "mine",
    upgraded: { description: "鉱床で鉄鉱石+2、雇用+3" },
    description: "鉱床で鉄鉱石+2、雇用+2",
    pool: "industry",
  }),
  steel_mill: card("steel_mill", {
    name: "製鉄所",
    kind: "construction",
    cost: 8,
    ap: 2,
    building: "steel_mill",
    upgraded: { description: "鉄鉱石2→鋼材1（維持費1）" },
    description: "鉄鉱石2→鋼材1",
    pool: "industry",
  }),
  port: card("port", {
    name: "港",
    kind: "construction",
    cost: 6,
    ap: 1,
    building: "port",
    upgraded: { description: "完成品を輸出（雇用+2）" },
    description: "完成品を輸出",
    pool: "industry",
  }),
  university: card("university", {
    name: "大学",
    kind: "construction",
    cost: 8,
    ap: 2,
    building: "university",
    upgraded: { description: "研究+2／期" },
    description: "研究+1／期",
    pool: "industry",
  }),
  station: card("station", {
    name: "駅",
    kind: "construction",
    cost: 5,
    ap: 1,
    building: "station",
    upgraded: { description: "渋滞−3、雇用+2" },
    description: "渋滞−3、雇用+1",
    pool: "industry",
  }),
  commercial: card("commercial", {
    name: "商業施設",
    kind: "construction",
    cost: 5,
    ap: 1,
    building: "commercial",
    upgraded: { description: "雇用+3" },
    description: "雇用+2",
    pool: "industry",
  }),
  public_housing: card("public_housing", {
    name: "公営住宅",
    kind: "construction",
    cost: 5,
    ap: 1,
    building: "public_housing",
    upgraded: { description: "住宅容量+7" },
    description: "住宅容量+5（住民派の友好報酬）",
    faction: "residents",
    pool: "faction",
  }),
  // --- policy ---
  env_regulation: card("env_regulation", {
    name: "環境規制",
    kind: "policy",
    cost: 2,
    ap: 1,
    duration: 2,
    params: { steelEmissionCut: 1, steelUpkeep: 1, capitalistsPenalty: 4 },
    upgraded: { cost: 0, description: "資金0。当期を含む2決算、稼働製鉄所の排出−1、各製鉄所の維持費+1" },
    description: "当期を含む2決算、稼働製鉄所の排出−1、各製鉄所の維持費+1",
    faction: "environmentalists",
    pool: "faction",
  }),
  research_subsidy: card("research_subsidy", {
    name: "研究補助金",
    kind: "policy",
    cost: 2,
    ap: 1,
    duration: 2,
    upgraded: { duration: 3, description: "当期を含む3決算、研究地区を成立可能にする" },
    description: "当期を含む2決算、研究地区を成立可能にする",
    faction: "technocrats",
    pool: "faction",
  }),
  job_training: card("job_training", {
    name: "職業訓練",
    kind: "policy",
    cost: 3,
    ap: 1,
    duration: 2,
    params: { jobs: 2, union: 4 },
    upgraded: { params: { jobs: 3, union: 4 }, description: "当期を含む2決算、雇用枠+3・労働組合+4" },
    description: "当期を含む2決算、雇用枠+2・労働組合+4",
    faction: "union",
    pool: "faction",
  }),
  corporate_attraction: card("corporate_attraction", {
    name: "企業誘致",
    kind: "policy",
    cost: 3,
    ap: 1,
    duration: 2,
    params: { income: 3, capitalists: 4 },
    upgraded: { cost: 1, description: "資金1。当期を含む2決算、資金+3・資本家+4" },
    description: "当期を含む2決算、資金+3・資本家+4",
    faction: "capitalists",
    pool: "faction",
  }),
  // --- investment ---
  public_investment: card("public_investment", {
    name: "公共投資",
    kind: "investment",
    cost: 2,
    ap: 1,
    params: { discount: 4 },
    upgraded: { params: { discount: 6 }, description: "この期の次の建設費−6（下限0）" },
    description: "この期の次の建設費−4（下限0）",
    pool: "admin",
  }),
  construction_grant: card("construction_grant", {
    name: "建設助成",
    kind: "investment",
    cost: 1,
    ap: 1,
    params: { discount: 3, apDiscount: 1 },
    upgraded: { params: { discount: 5, apDiscount: 1 }, description: "次の建設費−5・行政力−1" },
    description: "この期の次の建設費−3・行政力−1（下限0）",
    pool: "mayor",
  }),
  research_grant: card("research_grant", {
    name: "研究助成",
    kind: "investment",
    cost: 2,
    ap: 1,
    params: { research: 2, technocrats: 4 },
    upgraded: { params: { research: 3, technocrats: 4 }, description: "研究+3、当期科学技術派+4" },
    description: "研究+2、当期科学技術派+4",
    pool: "mayor",
  }),
  // --- tech ---
  low_power_furnace: card("low_power_furnace", {
    name: "省電力炉",
    kind: "tech",
    cost: 8,
    ap: 2,
    params: { research: 3 },
    upgraded: { cost: 5, description: "資金5。大学稼働・研究3を消費。製鉄所の必要電力2→1" },
    description: "大学稼働と研究3を要し研究3を消費。製鉄所の必要電力2→1（永続）",
    pool: "tech",
  }),
  battery_grid: card("battery_grid", {
    name: "電池網",
    kind: "tech",
    cost: 6,
    ap: 2,
    params: { research: 4, power: 3 },
    upgraded: { cost: 3, description: "資金3。研究4を消費。供給電力+3（永続）" },
    description: "大学稼働と研究4を要し研究4を消費。供給電力+3（永続）",
    pool: "tech",
  }),
  exhaust_scrubber: card("exhaust_scrubber", {
    name: "排煙浄化",
    kind: "tech",
    cost: 6,
    ap: 2,
    params: { research: 4 },
    upgraded: { cost: 3, description: "資金3。研究4を消費。稼働製鉄所の排出−1（永続）" },
    description: "大学稼働と研究4を要し研究4を消費。稼働製鉄所の排出−1（永続）",
    pool: "tech",
  }),
  // --- admin ---
  tax_levy: card("tax_levy", {
    name: "徴税",
    kind: "admin",
    cost: 0,
    ap: 1,
    params: { funds: 3, residents: 2 },
    upgraded: { params: { funds: 4, residents: 2 }, description: "資金+4・当期住民派支持−2" },
    description: "資金+3・当期住民派支持−2",
    pool: "admin",
  }),
  municipal_audit: card("municipal_audit", {
    name: "市政点検",
    kind: "admin",
    cost: 0,
    ap: 1,
    params: { draw: 2, discard: 1 },
    upgraded: { params: { draw: 3, discard: 1 }, description: "3枚引き1枚捨てる" },
    description: "2枚引き1枚捨てる",
    pool: "admin",
  }),
  resident_consultation: card("resident_consultation", {
    name: "住民協議",
    kind: "admin",
    cost: 0,
    ap: 1,
    params: { residents: 5, environmentalists: 3, draw: 1 },
    upgraded: {
      params: { residents: 8, environmentalists: 3, draw: 1 },
      description: "当期住民派+8・環境派+3、1枚引く",
    },
    description: "当期住民派+5・環境派+3、1枚引く",
    pool: "mayor",
  }),
};

export function cardCost(defId: CardDefId, upgraded: boolean): { funds: number; ap: number } {
  const def = CARDS[defId];
  return {
    funds: upgraded && def.upgraded.cost !== undefined ? def.upgraded.cost : def.cost,
    ap: upgraded && def.upgraded.ap !== undefined ? def.upgraded.ap : def.ap,
  };
}

export function cardParam(defId: CardDefId, upgraded: boolean, key: string): number {
  const def = CARDS[defId];
  const fromUpgrade = upgraded ? def.upgraded.params?.[key] : undefined;
  return fromUpgrade ?? def.params[key] ?? 0;
}

export function cardDuration(defId: CardDefId, upgraded: boolean): number {
  const def = CARDS[defId];
  return (upgraded ? def.upgraded.duration : undefined) ?? def.duration ?? 0;
}

export const TECH_IDS = ["low_power_furnace", "battery_grid", "exhaust_scrubber"] as const;
export const POLICY_IDS = ["env_regulation", "research_subsidy", "job_training", "corporate_attraction"] as const;

// ---------------------------------------------------------------------------
// Mayors & starting deck
// ---------------------------------------------------------------------------

export const STARTING_DECK: readonly CardDefId[] = [
  "house",
  "house",
  "farm",
  "power_plant",
  "park",
  "workshop",
  "tax_levy",
  "tax_levy",
  "public_investment",
  "municipal_audit",
];

export interface MayorDef {
  id: MayorId;
  name: string;
  description: string;
  /** Replaces the single public_investment in the starting deck. */
  replacementCard: CardDefId;
}

export const MAYORS: Record<MayorId, MayorDef> = {
  developer: {
    id: "developer",
    name: "開発型市長",
    description: "公共投資を「建設助成」（資金1・行政力1：次の建設費−3・行政力−1）に差し替える。",
    replacementCard: "construction_grant",
  },
  researcher: {
    id: "researcher",
    name: "研究型市長",
    description: "公共投資を「研究助成」（資金2・行政力1：研究+2、当期科学技術派+4）に差し替える。",
    replacementCard: "research_grant",
  },
  coordinator: {
    id: "coordinator",
    name: "調整型市長",
    description: "公共投資を「住民協議」（資金0・行政力1：当期住民派+5・環境派+3、1枚引く）に差し替える。",
    replacementCard: "resident_consultation",
  },
};

export function startingDeckFor(mayorId: MayorId, scenarioExtra: readonly CardDefId[] = []): CardDefId[] {
  const deck = STARTING_DECK.slice();
  const idx = deck.indexOf("public_investment");
  if (idx >= 0) deck[idx] = MAYORS[mayorId].replacementCard;
  return [...deck, ...scenarioExtra];
}

// ---------------------------------------------------------------------------
// Goal context (computed by the rules, consumed by pledges / goals)
// ---------------------------------------------------------------------------

export interface GoalContext {
  turn: number;
  term: number;
  population: number;
  funds: number;
  food: number;
  pollution: number;
  research: number;
  cumulativeResearch: number;
  cumulativeExports: number;
  electionsWon: number;
  everFormedDistricts: readonly DistrictId[];
  techCount: number;
  activeCounts: Readonly<Record<BuildingCategory, number>>;
  snapshots: readonly TermSnapshot[];
  termStartPopulation: number;
  loansTaken: number;
}

// ---------------------------------------------------------------------------
// Pledges (公約)
// ---------------------------------------------------------------------------

export interface PledgeDef {
  id: PledgeId;
  name: string;
  description: string;
  minTerm: number;
  check(ctx: GoalContext): boolean;
}

function lastSnapshots(ctx: GoalContext, n: number): readonly TermSnapshot[] {
  return ctx.snapshots.slice(Math.max(0, ctx.snapshots.length - n));
}

export const PLEDGES: Record<PledgeId, PledgeDef> = {
  food_reserve: {
    id: "food_reserve",
    name: "食料備蓄",
    description: "任期末に食料備蓄4以上",
    minTerm: 1,
    check: (ctx) => ctx.food >= 4,
  },
  clean_air: {
    id: "clean_air",
    name: "きれいな空気",
    description: "最後の2決算で公害3以下",
    minTerm: 1,
    check: (ctx) => {
      const last = lastSnapshots(ctx, 2);
      return last.length === 2 && last.every((s) => s.pollution <= 3);
    },
  },
  full_employment: {
    id: "full_employment",
    name: "完全雇用",
    description: "最後の2決算で人口全員が就業",
    minTerm: 1,
    check: (ctx) => {
      const last = lastSnapshots(ctx, 2);
      return (
        last.length === 2 &&
        last.every((s) => {
          const pop = s.populationStart ?? s.population;
          return pop > 0 && s.employed >= pop;
        })
      );
    },
  },
  sound_finances: {
    id: "sound_finances",
    name: "健全財政",
    description: "任期末に資金10以上",
    minTerm: 1,
    check: (ctx) => ctx.funds >= 10,
  },
  export_drive: {
    id: "export_drive",
    name: "輸出振興",
    description: "任期中に完成品を2個以上輸出",
    minTerm: 2,
    check: (ctx) => ctx.snapshots.reduce((a, s) => a + s.exported, 0) >= 2,
  },
  research_drive: {
    id: "research_drive",
    name: "研究推進",
    description: "任期中に研究を3以上生産",
    minTerm: 2,
    check: (ctx) => ctx.snapshots.reduce((a, s) => a + s.research, 0) >= 3,
  },
  green_spaces: {
    id: "green_spaces",
    name: "緑の街",
    description: "任期末に稼働公園2以上",
    minTerm: 1,
    check: (ctx) => ctx.activeCounts.park >= 2,
  },
  population_growth: {
    id: "population_growth",
    name: "人口増加",
    description: "任期中に人口を2以上増やす",
    minTerm: 1,
    check: (ctx) => ctx.population - ctx.termStartPopulation >= 2,
  },
  no_debt: {
    id: "no_debt",
    name: "借入ゼロ",
    description: "任期中に緊急融資を受けず、全決算で資金0以上",
    minTerm: 1,
    check: (ctx) => ctx.loansTaken === 0 && ctx.snapshots.every((s) => s.funds >= 0),
  },
};

export const PLEDGE_IDS = Object.keys(PLEDGES) as PledgeId[];

// ---------------------------------------------------------------------------
// Re-election perks (次任期の特性)
// ---------------------------------------------------------------------------

export interface PerkDef {
  id: PerkId;
  name: string;
  description: string;
}

export const PERKS: Record<PerkId, PerkDef> = {
  civic_discount: {
    id: "civic_discount",
    name: "公共事業の効率化",
    description: "次任期、各期最初の公共施設（公園・大学・駅・公営住宅）の資金費−2",
  },
  pledge_reward: {
    id: "pledge_reward",
    name: "公約の実績",
    description: "次任期末に公約を達成すると循環中のカード1枚を自動強化",
  },
  fiscal_discipline: {
    id: "fiscal_discipline",
    name: "財政規律",
    description: "次任期、毎決算の維持費−1",
  },
  efficient_admin: {
    id: "efficient_admin",
    name: "事務改革",
    description: "次任期、手札上限+1（6枚）",
  },
  steady_support: {
    id: "steady_support",
    name: "地域の信頼",
    description: "次任期、毎決算の住民派支持+4",
  },
};

export const PERK_IDS = Object.keys(PERKS) as PerkId[];

// ---------------------------------------------------------------------------
// Districts & events
// ---------------------------------------------------------------------------

export const DISTRICTS: Record<DistrictId, { name: string; description: string }> = {
  station_district: {
    name: "駅前商店街",
    description: "稼働中の駅に住宅・商業が各1棟以上直交隣接。駅1棟につき税収+2。",
  },
  auto_industry: {
    name: "自動車産業",
    description: "接続・稼働中の鉱山→製鉄所→工房→港。鉄鉱石→鋼材→完成品を自動出荷。",
  },
  research_district: {
    name: "研究地区",
    description: "稼働大学に稼働工房が隣接し、研究補助金を施行中。大学ごとに研究+1。",
  },
};

export const CITY_EVENTS: Record<CityEventType, { name: string; description: string }> = {
  pollution_petition: {
    name: "住宅地の公害請願",
    description: "公害8以上かつ住宅と工業が隣接。次の決算までに公害を8未満にすれば解決。未解決なら当期住民派支持−6。",
  },
  flood: {
    name: "洪水",
    description: "2期前に浸水予定マスを予告。堤防（資金4・行政力1）のない対象施設は1期停止。",
  },
  global_recession: {
    name: "世界不況",
    description: "第3期の2決算、輸出単価が半額（3・2・1）。出荷保留で在庫化できる。",
  },
  startup_offer: {
    name: "起業の申し出",
    description: "期限内に資金4・行政力1で対応すると、次の報酬に技術カード候補を1件追加。",
  },
};

// ---------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------

export interface GoalDef {
  id: string;
  description: string;
  check(ctx: GoalContext): boolean;
}

export interface ScenarioDef {
  id: ScenarioId;
  name: string;
  description: string;
  startFunds: number;
  /** Term goals judged at T8, T16, T24, T32. */
  termGoals: readonly [GoalDef, GoalDef, GoalDef, GoalDef];
  /** Additional final victory condition (checked after winning the T32 election). */
  victory: GoalDef;
  initialUnlocked: readonly CardDefId[];
  basicPool: readonly CardDefId[];
  /** Placing a building of this category unlocks (and guarantees) these cards. */
  unlockOnPlace: Partial<Record<BuildingCategory, readonly CardDefId[]>>;
  /** Forming a district unlocks these cards. */
  unlockOnDistrict: Partial<Record<DistrictId, readonly CardDefId[]>>;
  extraStartingCards: readonly CardDefId[];
  eventChance: { flood: number; startup: number };
  recession: boolean;
  /** Survival: forced flood strikes (turns). */
  forcedFloodTurns: readonly number[];
}

const popGoal = (n: number): GoalDef => ({
  id: `population_${n}`,
  description: `人口${n}以上`,
  check: (ctx) => ctx.population >= n,
});

const districtGoal: GoalDef = {
  id: "district_formed",
  description: "地区を1種類以上成立させる（履歴）",
  check: (ctx) => ctx.everFormedDistricts.length >= 1,
};

const COMMON_UNLOCKED: readonly CardDefId[] = [
  "house",
  "farm",
  "power_plant",
  "park",
  "workshop",
  "mine",
  "university",
  "station",
  "commercial",
  "tax_levy",
  "municipal_audit",
  "public_investment",
  "public_housing",
  "env_regulation",
  "research_subsidy",
  "job_training",
  "corporate_attraction",
];

export const SCENARIOS: Record<ScenarioId, ScenarioDef> = {
  port_city: {
    id: "port_city",
    name: "港湾都市",
    description: "最終人口10以上、完成品の累計輸出6個以上、4回の当選で勝利。",
    startFunds: START_FUNDS,
    termGoals: [
      popGoal(6),
      popGoal(8),
      districtGoal,
      {
        id: "port_final",
        description: "人口10以上・累計輸出6以上",
        check: (ctx) => ctx.population >= 10 && ctx.cumulativeExports >= 6,
      },
    ],
    victory: {
      id: "port_victory",
      description: "人口10以上・累計輸出6個以上・4回当選",
      check: (ctx) => ctx.population >= 10 && ctx.cumulativeExports >= 6 && ctx.electionsWon >= 4,
    },
    initialUnlocked: COMMON_UNLOCKED,
    basicPool: ["house", "farm", "power_plant", "park", "mine"],
    unlockOnPlace: { mine: ["steel_mill"], steel_mill: ["port"], university: ["low_power_furnace"] },
    unlockOnDistrict: { research_district: ["battery_grid", "exhaust_scrubber"] },
    extraStartingCards: [],
    eventChance: { flood: 0.25, startup: 0.35 },
    recession: true,
    forcedFloodTurns: [],
  },
  science_city: {
    id: "science_city",
    name: "科学都市",
    description: "未来技術を2件以上登録し、累計研究10以上・人口8以上で4回当選。",
    startFunds: START_FUNDS,
    termGoals: [
      popGoal(6),
      {
        id: "research_3",
        description: "累計研究3以上",
        check: (ctx) => ctx.cumulativeResearch >= 3,
      },
      {
        id: "research_district",
        description: "研究地区を成立させる（履歴）",
        check: (ctx) => ctx.everFormedDistricts.includes("research_district"),
      },
      {
        id: "science_final",
        description: "技術2件以上・累計研究10以上・人口8以上",
        check: (ctx) => ctx.techCount >= 2 && ctx.cumulativeResearch >= 10 && ctx.population >= 8,
      },
    ],
    victory: {
      id: "science_victory",
      description: "技術2件以上・累計研究10以上・人口8以上・4回当選",
      check: (ctx) =>
        ctx.techCount >= 2 && ctx.cumulativeResearch >= 10 && ctx.population >= 8 && ctx.electionsWon >= 4,
    },
    initialUnlocked: [...COMMON_UNLOCKED, "low_power_furnace"],
    basicPool: ["house", "farm", "power_plant", "park", "university"],
    unlockOnPlace: { mine: ["steel_mill"], steel_mill: ["port"], university: ["battery_grid"] },
    unlockOnDistrict: { research_district: ["exhaust_scrubber"] },
    extraStartingCards: ["research_subsidy"],
    eventChance: { flood: 0.2, startup: 0.5 },
    recession: true,
    forcedFloodTurns: [],
  },
  eco_city: {
    id: "eco_city",
    name: "環境都市",
    description: "人口9以上を維持しつつ公害2以下、稼働公園3以上で4回当選。",
    startFunds: START_FUNDS,
    termGoals: [
      popGoal(6),
      {
        id: "eco_mid",
        description: "公害4以下・稼働公園2以上",
        check: (ctx) => ctx.pollution <= 4 && ctx.activeCounts.park >= 2,
      },
      districtGoal,
      {
        id: "eco_final",
        description: "人口9以上・公害2以下・稼働公園3以上",
        check: (ctx) => ctx.population >= 9 && ctx.pollution <= 2 && ctx.activeCounts.park >= 3,
      },
    ],
    victory: {
      id: "eco_victory",
      description: "人口9以上・公害2以下・稼働公園3以上・4回当選",
      check: (ctx) =>
        ctx.population >= 9 && ctx.pollution <= 2 && ctx.activeCounts.park >= 3 && ctx.electionsWon >= 4,
    },
    initialUnlocked: COMMON_UNLOCKED,
    basicPool: ["house", "farm", "power_plant", "park", "station"],
    unlockOnPlace: { mine: ["steel_mill"], steel_mill: ["port"], university: ["exhaust_scrubber"] },
    unlockOnDistrict: { research_district: ["battery_grid", "low_power_furnace"] },
    extraStartingCards: ["park"],
    eventChance: { flood: 0.25, startup: 0.35 },
    recession: true,
    forcedFloodTurns: [],
  },
  survival_city: {
    id: "survival_city",
    name: "危機生存",
    description: "連続する洪水・不況・請願を乗り切り、人口8以上・資金0以上で4回当選。",
    startFunds: START_FUNDS + 4,
    termGoals: [
      popGoal(5),
      popGoal(6),
      popGoal(6),
      {
        id: "survival_final",
        description: "人口8以上・資金0以上",
        check: (ctx) => ctx.population >= 8 && ctx.funds >= 0,
      },
    ],
    victory: {
      id: "survival_victory",
      description: "人口8以上・資金0以上・4回当選",
      check: (ctx) => ctx.population >= 8 && ctx.funds >= 0 && ctx.electionsWon >= 4,
    },
    initialUnlocked: COMMON_UNLOCKED,
    basicPool: ["house", "farm", "power_plant", "park", "mine"],
    unlockOnPlace: { mine: ["steel_mill"], steel_mill: ["port"], university: ["low_power_furnace"] },
    unlockOnDistrict: { research_district: ["battery_grid", "exhaust_scrubber"] },
    extraStartingCards: [],
    eventChance: { flood: 0.5, startup: 0.25 },
    recession: true,
    forcedFloodTurns: [12, 28],
  },
};

export const SCENARIO_IDS = Object.keys(SCENARIOS) as ScenarioId[];
export const MAYOR_IDS = Object.keys(MAYORS) as MayorId[];
