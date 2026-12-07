/**
 * Loop City — pure simulation types.
 *
 * Every value reachable from `GameState` is JSON-safe (numbers, strings,
 * booleans, arrays, plain objects, null). Exact rationals are stored as
 * decimal strings and converted to bigint only inside computations.
 */

// ---------------------------------------------------------------------------
// Primitive ids
// ---------------------------------------------------------------------------

export type Terrain = "plains" | "ore" | "waterfront";

export type FactionId = "union" | "capitalists" | "residents" | "environmentalists" | "technocrats";

export type StockResource = "food" | "ore" | "steel" | "goods";

export type BuildingCategory =
  | "civic"
  | "residential"
  | "farm"
  | "power"
  | "park"
  | "workshop"
  | "mine"
  | "steel_mill"
  | "port"
  | "university"
  | "station"
  | "commercial";

export type BuildingDefId =
  | "town_hall"
  | "existing_house"
  | "existing_farm"
  | "existing_power"
  | "house"
  | "farm"
  | "power_plant"
  | "park"
  | "workshop"
  | "mine"
  | "steel_mill"
  | "port"
  | "university"
  | "station"
  | "commercial"
  | "public_housing";

export type CardKind = "construction" | "policy" | "investment" | "tech" | "admin";

export type CardDefId =
  // construction
  | "house"
  | "farm"
  | "power_plant"
  | "park"
  | "workshop"
  | "mine"
  | "steel_mill"
  | "port"
  | "university"
  | "station"
  | "commercial"
  | "public_housing"
  // policy
  | "env_regulation"
  | "research_subsidy"
  | "job_training"
  | "corporate_attraction"
  // investment
  | "public_investment"
  | "construction_grant"
  | "research_grant"
  // tech
  | "low_power_furnace"
  | "battery_grid"
  | "exhaust_scrubber"
  // admin
  | "tax_levy"
  | "municipal_audit"
  | "resident_consultation";

export type TechId = "low_power_furnace" | "battery_grid" | "exhaust_scrubber";
export type PolicyId = "env_regulation" | "research_subsidy" | "job_training" | "corporate_attraction";

export type MayorId = "developer" | "researcher" | "coordinator";
export type ScenarioId = "port_city" | "science_city" | "eco_city" | "survival_city";
export type DistrictId = "station_district" | "auto_industry" | "research_district";
export type PledgeId =
  | "food_reserve"
  | "clean_air"
  | "full_employment"
  | "sound_finances"
  | "export_drive"
  | "research_drive"
  | "green_spaces"
  | "population_growth"
  | "no_debt";
export type PerkId = "civic_discount" | "pledge_reward" | "fiscal_discipline" | "efficient_admin" | "steady_support";
export type CityEventType = "pollution_petition" | "flood" | "global_recession" | "startup_offer";
export type StreamId = "terrain" | "shuffle" | "reward" | "event";

export type Phase =
  | "pledge_select"
  | "planning"
  | "discard_select"
  | "election"
  | "reelection_perk"
  | "reward_select"
  | "ended";

export type EndReason = "victory" | "election_loss" | "bankruptcy" | "scenario_failed";

export type BuildingStatus = "active" | "disconnected" | "paused" | "flooded" | "no_power";
export type ProductionIssue = "no_input" | "storage_full" | "ore_depleted";

/** 0 = high, 1 = normal (default), 2 = low. Sorted ascending, then by id. */
export type Priority = 0 | 1 | 2;

// ---------------------------------------------------------------------------
// Rationals (JSON-safe form)
// ---------------------------------------------------------------------------

export interface RationalJSON {
  num: string;
  den: string;
}

// ---------------------------------------------------------------------------
// Static content definitions
// ---------------------------------------------------------------------------

export interface BuildingStats {
  housing: number;
  jobs: number;
  powerDemand: number;
  powerSupply: number;
  upkeep: number;
  /** Food per batch (primary production). */
  food: number;
  /** Ore per batch (primary production, bounded by the tile's deposit). */
  ore: number;
  /** Research per settlement. */
  research: number;
}

export interface BuildingDef {
  id: BuildingDefId;
  name: string;
  category: BuildingCategory;
  terrain: Terrain;
  /** Reference build cost. Sale refunds floor(buildCost / 2). */
  buildCost: number;
  stats: BuildingStats;
  upgradedStats: Partial<BuildingStats>;
  sellable: boolean;
  pausable: boolean;
  /** Counts as 工業施設 (park adjacency, capitalists' weight, petitions). */
  industry: boolean;
  /** Counts as 公共施設 for the civic_discount perk. */
  publicFacility: boolean;
  description: string;
}

export interface CardDef {
  id: CardDefId;
  name: string;
  kind: CardKind;
  cost: number;
  ap: number;
  /** Construction cards place this building. */
  building?: BuildingDefId;
  /** Policy cards: settlements including the current one. */
  duration?: number;
  /** Numeric effect parameters, interpreted per card id by the rules. */
  params: Readonly<Record<string, number>>;
  upgraded: {
    cost?: number;
    ap?: number;
    duration?: number;
    params?: Readonly<Record<string, number>>;
    description: string;
  };
  description: string;
  /** Friendly-faction reward card (only offered when that faction is friendly). */
  faction?: FactionId;
  /** Reward pool classification. */
  pool: "basic" | "industry" | "faction" | "tech" | "admin" | "mayor";
}

// ---------------------------------------------------------------------------
// Runtime state
// ---------------------------------------------------------------------------

export interface CardInstance {
  instanceId: number;
  defId: CardDefId;
  upgraded: boolean;
}

export interface BuildingInstance {
  id: number;
  defId: BuildingDefId;
  x: number;
  y: number;
  upgraded: boolean;
  paused: boolean;
  priority: Priority;
  /** The construction card now living on the board (null for initial facilities). */
  card: CardInstance | null;
  builtTurn: number;
  lastStatus: BuildingStatus;
  lastIssue: ProductionIssue | null;
}

export interface Tile {
  x: number;
  y: number;
  terrain: Terrain;
  hasRoad: boolean;
  building: BuildingInstance | null;
  hasFloodwall: boolean;
  /** Present on ore tiles; initial 24. */
  oreRemaining?: number;
}

export interface MapState {
  width: number;
  height: number;
  /** Row-major: index = y * width + x. */
  tiles: Tile[];
  townHall: { x: number; y: number };
  coast: "north" | "south" | "east" | "west";
}

export interface ActivePolicy {
  card: CardInstance;
  remainingSettlements: number;
}

export interface CardZones {
  drawPile: CardInstance[];
  hand: CardInstance[];
  playedTemp: CardInstance[];
  discardPile: CardInstance[];
  activePolicies: ActivePolicy[];
  removedPile: CardInstance[];
}

export interface Resources {
  funds: number;
  population: number;
  food: number;
  ore: number;
  steel: number;
  goods: number;
  research: number;
  pollution: number;
  happiness: number;
  congestion: number;
}

export interface TurnState {
  /** Pending discount on the next construction this turn (consumed once). */
  buildDiscount: number;
  /** Pending AP discount on the next construction this turn. */
  buildApDiscount: number;
  taxLevies: number;
  /** Current-turn faction support modifiers from cards. */
  supportMods: Record<FactionId, number>;
  civicDiscountUsed: boolean;
  /** Municipal audit: number of cards still to discard. */
  pendingDiscards: number;
  /** Whether the hand had any legal card play right after the turn's draw. */
  deadlockAtStart: boolean;
}

export interface LoanState {
  /** Remaining repayments, first element is due at the next settlement. */
  repayments: number[];
}

export interface FactionState {
  weight: number;
  support: number;
}

export interface TermSnapshot {
  turn: number;
  populationStart: number;
  population: number;
  employed: number;
  food: number;
  pollution: number;
  funds: number;
  exported: number;
  research: number;
  activeParks: number;
}

export interface TermState {
  index: number; // 1..4
  pledgeOptions: PledgeId[];
  pledge: PledgeId | null;
  /** Exact weighted support S for each settlement of this term. */
  supportHistory: RationalJSON[];
  snapshots: TermSnapshot[];
  startPopulation: number;
  loansTaken: number;
}

export interface ActiveCityEvent {
  id: number;
  type: CityEventType;
  announcedTurn: number;
  /** First settlement turn at which the event takes effect / is judged. */
  startTurn: number;
  /** Last settlement turn affected (deadline). */
  endTurn: number;
  /** Flood: threatened tiles. */
  tiles: { x: number; y: number }[];
  responded: boolean;
}

export interface EventState {
  active: ActiveCityEvent[];
  /** Event type -> first turn it may be announced again. */
  cooldownUntil: Partial<Record<CityEventType, number>>;
  nextEventId: number;
  /** Scheduled first settlement turn of the forced global recession (or null). */
  recessionTurn: number | null;
  /** Scheduled forced flood strike turn (survival scenario). */
  forcedFloodTurns: number[];
  history: { id: number; type: CityEventType; turn: number; outcome: string }[];
}

export interface RewardState {
  unlocked: CardDefId[];
  /** Required facilities to show once (guaranteed) on the next even turn. */
  guaranteed: CardDefId[];
  /** Current 3-card offer when phase === 'reward_select'. */
  offer: CardDefId[];
  /** Card ids already offered at least once (for analytics / guarantee bookkeeping). */
  offeredHistory: CardDefId[];
}

export interface PerkState {
  options: PerkId[];
  /** Perk active for the current term. */
  active: PerkId | null;
  /** Perk chosen at re-election, activated at the next term start. */
  next: PerkId | null;
}

export interface FactionBreakdownLine {
  label: string;
  value: number;
}

export interface FactionReport {
  faction: FactionId;
  weight: number;
  support: number;
  breakdown: FactionBreakdownLine[];
  /** weight * support / totalWeight, rounded for display. */
  contribution: number;
}

export interface ElectionResult {
  turn: number;
  term: number;
  A: RationalJSON;
  S: RationalJSON;
  K: 0 | 100;
  pledgeId: PledgeId | null;
  pledgeMet: boolean;
  termGoalId: string;
  termGoalMet: boolean;
  penalty: number;
  voteShare: RationalJSON;
  /** Rounded to 1 decimal for display only. */
  voteShareDisplay: number;
  won: boolean;
  /** Only on the final election. */
  scenarioMet: boolean | null;
  factions: FactionReport[];
}

export interface DistrictActivation {
  id: DistrictId;
  anchorId: number;
  taxBonus: number;
  researchBonus: number;
}

export interface BuildingReport {
  id: number;
  defId: BuildingDefId;
  x: number;
  y: number;
  status: BuildingStatus;
  issue: ProductionIssue | null;
  powerDemand: number;
  powered: boolean;
  output: Partial<Record<StockResource | "research", number>>;
  input: Partial<Record<StockResource, number>>;
  note: string;
}

export interface CauseTrace {
  topic: "exports" | "food" | "power" | "population" | "funds" | "pollution" | "production";
  summary: string;
  chain: string[];
}

export interface SettlementReport {
  turn: number;
  populationStart: number;
  populationEnd: number;
  migration: { delta: number; reason: string };
  connectivity: { connectedIds: number[]; isolatedIds: number[] };
  power: { supply: number; demand: number; allocated: number; unpoweredIds: number[]; blackout: boolean };
  buildings: BuildingReport[];
  districts: DistrictActivation[];
  production: { food: number; ore: number; steel: number; goods: number; research: number; oreUsed: number; steelUsed: number };
  food: { start: number; produced: number; required: number; consumed: number; shortage: number; end: number };
  exports: { sold: number; revenue: number; prices: number[]; held: boolean; recession: boolean; reason: string };
  housing: number;
  jobs: number;
  employed: number;
  finance: {
    fundsStart: number;
    tax: number;
    districtTax: number;
    exportRevenue: number;
    policyIncome: number;
    upkeep: number;
    loanRepayment: number;
    delta: number;
    fundsEnd: number;
  };
  pollution: {
    previous: number;
    workshops: number;
    steelEmission: number;
    recovery: number;
    parks: number;
    next: number;
  };
  happiness: number;
  congestion: number;
  factions: FactionReport[];
  support: RationalJSON;
  supportDisplay: number;
  eventsResolved: { id: number; type: CityEventType; outcome: string }[];
  stocks: Record<StockResource, number> & { research: number };
  bankruptcy: { streak: number; recoveryNeeded: number };
  causes: CauseTrace[];
}

export interface TurnSummary {
  turn: number;
  funds: number;
  fundsDelta: number;
  population: number;
  food: number;
  research: number;
  pollution: number;
  happiness: number;
  supportDisplay: number;
  exported: number;
  exportRevenue: number;
  deckSize: number;
}

export interface GameState {
  version: { rules: string; content: string; save: number };
  seed: number;
  scenarioId: ScenarioId;
  mayorId: MayorId;
  turn: number;
  phase: Phase;
  /** Number of accepted commands. */
  seq: number;
  rng: Record<StreamId, number>;
  map: MapState;
  nextBuildingId: number;
  nextCardInstanceId: number;
  cards: CardZones;
  techBook: TechId[];
  resources: Resources;
  ap: number;
  turnState: TurnState;
  holdExports: boolean;
  loan: LoanState;
  bankruptcyStreak: number;
  recoveryNeeded: number;
  cumulativeExports: number;
  cumulativeResearch: number;
  everFormedDistricts: DistrictId[];
  term: TermState;
  electionsWon: number;
  elections: ElectionResult[];
  pendingElection: ElectionResult | null;
  factions: Record<FactionId, FactionState>;
  events: EventState;
  rewards: RewardState;
  perks: PerkState;
  lastReport: SettlementReport | null;
  history: TurnSummary[];
  ended: { reason: EndReason; turn: number } | null;
}

// ---------------------------------------------------------------------------
// Commands, results, events
// ---------------------------------------------------------------------------

export interface Coord {
  x: number;
  y: number;
}

export type GameCommand =
  | { type: "choose_pledge"; pledgeId: PledgeId }
  | { type: "play_card"; instanceId: number; target?: Coord }
  | { type: "discard_card"; instanceId: number }
  | { type: "build_road"; x: number; y: number }
  | { type: "toggle_pause"; buildingId: number }
  | { type: "sell_building"; buildingId: number }
  | { type: "take_loan" }
  | { type: "build_floodwall"; x: number; y: number }
  | { type: "set_priority"; buildingId: number; priority: Priority }
  | { type: "toggle_hold_exports" }
  | { type: "respond_event"; eventId: number }
  | { type: "advance_turn" }
  | { type: "acknowledge_election" }
  | {
      type: "choose_perk";
      perkId: PerkId;
      cardAction?: { kind: "upgrade" | "remove"; instanceId: number };
    }
  | { type: "choose_reward"; defId: CardDefId | null };

export type GameEvent =
  | { type: "turn_started"; turn: number; term: number }
  | { type: "cards_drawn"; instanceIds: number[] }
  | { type: "deck_reshuffled"; count: number }
  | { type: "pledge_options"; options: PledgeId[] }
  | { type: "pledge_chosen"; pledgeId: PledgeId }
  | { type: "card_played"; instanceId: number; defId: CardDefId; funds: number; ap: number }
  | { type: "card_discarded"; instanceId: number; defId: CardDefId }
  | { type: "building_placed"; buildingId: number; defId: BuildingDefId; x: number; y: number }
  | { type: "building_sold"; buildingId: number; defId: BuildingDefId; refund: number }
  | { type: "building_paused"; buildingId: number; paused: boolean }
  | { type: "priority_set"; buildingId: number; priority: Priority }
  | { type: "road_built"; x: number; y: number }
  | { type: "floodwall_built"; x: number; y: number }
  | { type: "hold_exports"; hold: boolean }
  | { type: "loan_taken"; amount: number; repayments: number[] }
  | { type: "policy_enacted"; defId: CardDefId; remainingSettlements: number }
  | { type: "policy_expired"; defId: CardDefId }
  | { type: "tech_registered"; defId: TechId }
  | { type: "funds_changed"; delta: number; reason: string }
  | { type: "research_changed"; delta: number; reason: string }
  | { type: "settlement"; report: SettlementReport }
  | { type: "city_event_announced"; event: ActiveCityEvent }
  | { type: "city_event_resolved"; eventId: number; eventType: CityEventType; outcome: string }
  | { type: "city_event_responded"; eventId: number; eventType: CityEventType }
  | { type: "bankruptcy_warning"; recoveryNeeded: number }
  | { type: "election"; result: ElectionResult }
  | { type: "perk_options"; options: PerkId[] }
  | { type: "perk_chosen"; perkId: PerkId }
  | { type: "card_upgraded"; instanceId: number; defId: CardDefId }
  | { type: "card_removed"; instanceId: number; defId: CardDefId }
  | { type: "cards_unlocked"; defIds: CardDefId[] }
  | { type: "reward_offered"; options: CardDefId[] }
  | { type: "reward_chosen"; defId: CardDefId | null; instanceId: number | null }
  | { type: "run_ended"; reason: EndReason; turn: number };

export type CommandResult =
  | { ok: true; state: GameState; events: GameEvent[] }
  | { ok: false; state: GameState; events: []; error: string };

export interface NewRunConfig {
  seed: number | string;
  scenarioId?: ScenarioId;
  mayorId?: MayorId;
}

// ---------------------------------------------------------------------------
// Projection & preview
// ---------------------------------------------------------------------------

export interface TurnProjection {
  turn: number;
  funds: number;
  fundsDelta: number;
  fundsEnd: number;
  tax: number;
  districtTax: number;
  exportRevenue: number;
  policyIncome: number;
  upkeep: number;
  loanRepayment: number;
  food: number;
  foodDelta: number;
  foodEnd: number;
  foodShortage: number;
  powerSupply: number;
  powerDemand: number;
  powerShortfall: number;
  unpoweredIds: number[];
  pollution: number;
  pollutionNext: number;
  pollutionDelta: number;
  population: number;
  populationNext: number;
  housing: number;
  jobs: number;
  employed: number;
  exports: number;
  happinessNext: number;
  supportNext: number;
  districts: DistrictActivation[];
  /** Settlements until the election, including the upcoming one (1 = this settlement is an election). */
  electionCountdown: number;
  isElectionTurn: boolean;
  bankruptcyRisk: boolean;
}

export type PreviewAction =
  | { type: "play_card"; instanceId: number; target?: Coord }
  | { type: "build_road"; x: number; y: number }
  | { type: "sell_building"; buildingId: number }
  | { type: "toggle_pause"; buildingId: number }
  | { type: "build_floodwall"; x: number; y: number };

export interface AdjacentTileInfo {
  x: number;
  y: number;
  terrain: Terrain;
  hasRoad: boolean;
  building: { id: number; defId: BuildingDefId; name: string } | null;
}

export interface PlacementPreview {
  valid: boolean;
  error: string | null;
  cost: { funds: number; ap: number };
  before: TurnProjection;
  after: TurnProjection | null;
  diff: {
    powerSupply: number;
    powerDemand: number;
    upkeep: number;
    housing: number;
    jobs: number;
    employed: number;
    pollutionNext: number;
    foodDelta: number;
    netFinance: number;
    districtsAdded: DistrictId[];
    districtsRemoved: DistrictId[];
  } | null;
  activeDistrictsAfter: DistrictActivation[];
  adjacentTiles: AdjacentTileInfo[];
  /** Projected next-turn net finance (funds delta) after the action. */
  projectedNetFinance: number | null;
}
