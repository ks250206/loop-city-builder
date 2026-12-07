/**
 * Read-only queries for UI / bots / tests: next-turn projection (次期見込み),
 * placement preview, state hash, invariants. Nothing here mutates the input
 * state or advances its RNG.
 */
import { BUILDINGS, CARDS, TERM_LENGTH } from "./content.ts";
import { allCardInstances, deepClone, effectiveStats, isElectionTurn, listBuildings, tileAt } from "./helpers.ts";
import { orthNeighbors } from "./mapGen.ts";
import { computeSettlement } from "./settlement.ts";
import { applyCommand, effectivePlayCost } from "./simulation.ts";
import type {
  AdjacentTileInfo,
  DistrictId,
  GameCommand,
  GameState,
  PlacementPreview,
  PreviewAction,
  TurnProjection,
} from "./types.ts";

// ---------------------------------------------------------------------------
// Hash
// ---------------------------------------------------------------------------

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : stableStringify(v))).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

function cyrb53(text: string, seed: number): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** Deterministic hash of the full state (key-order independent). */
export function computeStateHash(state: GameState): string {
  const text = stableStringify(state);
  const a = cyrb53(text, 0x1234).toString(16).padStart(14, "0");
  const b = cyrb53(text, 0x9e37).toString(16).padStart(14, "0");
  return `${a}${b}`;
}

// ---------------------------------------------------------------------------
// Invariants
// ---------------------------------------------------------------------------

/** Returns a list of invariant violations (empty when the state is sound). */
export function checkInvariants(state: GameState): string[] {
  const problems: string[] = [];
  const seen = new Map<number, string>();
  for (const { zone, card } of allCardInstances(state)) {
    const prev = seen.get(card.instanceId);
    if (prev) problems.push(`card ${card.instanceId} in both ${prev} and ${zone}`);
    seen.set(card.instanceId, zone);
    if (!CARDS[card.defId]) problems.push(`card ${card.instanceId} has unknown def ${card.defId}`);
  }
  const r = state.resources;
  for (const key of ["food", "ore", "steel", "goods", "research", "population", "pollution"] as const) {
    if (r[key] < 0) problems.push(`resource ${key} negative (${r[key]})`);
  }
  for (const key of ["food", "ore", "steel", "goods"] as const) {
    if (r[key] > 12) problems.push(`resource ${key} above storage cap (${r[key]})`);
  }
  if (r.pollution > 20) problems.push("pollution above 20");
  if (state.ap < 0) problems.push("AP negative");
  const ids = new Set<number>();
  for (const t of state.map.tiles) {
    if (t.hasRoad && t.building) problems.push(`tile ${t.x},${t.y} has both road and building`);
    if (t.building) {
      if (ids.has(t.building.id)) problems.push(`duplicate building id ${t.building.id}`);
      ids.add(t.building.id);
      if (t.building.x !== t.x || t.building.y !== t.y) problems.push(`building ${t.building.id} coord mismatch`);
    }
    if (t.oreRemaining !== undefined && t.oreRemaining < 0) problems.push(`ore deposit negative at ${t.x},${t.y}`);
  }
  if (new Set(state.techBook).size !== state.techBook.length) problems.push("duplicate tech in techBook");
  const policyIds = state.cards.activePolicies.map((p) => p.card.defId);
  if (new Set(policyIds).size !== policyIds.length) problems.push("stacked policy");
  return problems;
}

// ---------------------------------------------------------------------------
// Projection (次期見込み)
// ---------------------------------------------------------------------------

/** Projects the upcoming settlement on the current state (pure, no RNG). */
export function computeNextTurnProjection(state: GameState): TurnProjection {
  const o = computeSettlement(state);
  const rep = o.report;
  const upkeep = rep.finance.upkeep;
  const countdown = TERM_LENGTH - ((state.turn - 1) % TERM_LENGTH);
  return {
    turn: state.turn,
    funds: state.resources.funds,
    fundsDelta: rep.finance.delta,
    fundsEnd: rep.finance.fundsEnd,
    tax: rep.finance.tax,
    districtTax: rep.finance.districtTax,
    exportRevenue: rep.finance.exportRevenue,
    policyIncome: rep.finance.policyIncome,
    upkeep,
    loanRepayment: rep.finance.loanRepayment,
    food: state.resources.food,
    foodDelta: rep.food.end - state.resources.food,
    foodEnd: rep.food.end,
    foodShortage: rep.food.shortage,
    powerSupply: rep.power.supply,
    powerDemand: rep.power.demand,
    powerShortfall: Math.max(0, rep.power.demand - rep.power.supply),
    unpoweredIds: rep.power.unpoweredIds,
    pollution: state.resources.pollution,
    pollutionNext: rep.pollution.next,
    pollutionDelta: rep.pollution.next - state.resources.pollution,
    population: state.resources.population,
    populationNext: rep.populationEnd,
    housing: rep.housing,
    jobs: rep.jobs,
    employed: rep.employed,
    exports: rep.exports.sold,
    happinessNext: rep.happiness,
    supportNext: rep.supportDisplay,
    districts: rep.districts,
    electionCountdown: countdown,
    isElectionTurn: isElectionTurn(state.turn),
    bankruptcyRisk: rep.finance.fundsEnd < -10,
  };
}

// ---------------------------------------------------------------------------
// Placement preview
// ---------------------------------------------------------------------------

function previewTarget(state: GameState, action: PreviewAction): { x: number; y: number } | null {
  switch (action.type) {
    case "play_card":
      return action.target ?? null;
    case "build_road":
    case "build_floodwall":
      return { x: action.x, y: action.y };
    case "sell_building":
    case "toggle_pause": {
      const b = listBuildings(state).find((x) => x.id === action.buildingId);
      return b ? { x: b.x, y: b.y } : null;
    }
  }
}

function adjacentInfo(state: GameState, x: number, y: number): AdjacentTileInfo[] {
  return orthNeighbors(x, y, state.map.width).map((n) => {
    const t = tileAt(state, n.x, n.y);
    const b = t?.building ?? null;
    return {
      x: n.x,
      y: n.y,
      terrain: t?.terrain ?? "plains",
      hasRoad: t?.hasRoad ?? false,
      building: b ? { id: b.id, defId: b.defId, name: BUILDINGS[b.defId].name } : null,
    };
  });
}

function previewCost(state: GameState, action: PreviewAction): { funds: number; ap: number } {
  switch (action.type) {
    case "play_card": {
      const card = state.cards.hand.find((c) => c.instanceId === action.instanceId);
      if (!card) return { funds: 0, ap: 0 };
      const c = effectivePlayCost(state, card);
      return { funds: c.funds, ap: c.ap };
    }
    case "build_road":
      return { funds: 1, ap: 1 };
    case "build_floodwall":
      return { funds: 4, ap: 1 };
    case "sell_building": {
      const b = listBuildings(state).find((x) => x.id === action.buildingId);
      return { funds: b ? -Math.floor(BUILDINGS[b.defId].buildCost / 2) : 0, ap: 1 };
    }
    case "toggle_pause":
      return { funds: 0, ap: 1 };
  }
}

/**
 * Evaluates `action` on a deep copy without touching the real state or its
 * RNG and returns before/after projections and diffs.
 */
export function computePlacementPreview(state: GameState, action: PreviewAction): PlacementPreview {
  const before = computeNextTurnProjection(state);
  const target = previewTarget(state, action);
  const adjacentTiles = target ? adjacentInfo(state, target.x, target.y) : [];
  const cost = previewCost(state, action);
  const result = applyCommand(deepClone(state), action as GameCommand);
  if (!result.ok) {
    return {
      valid: false,
      error: result.error,
      cost,
      before,
      after: null,
      diff: null,
      activeDistrictsAfter: before.districts,
      adjacentTiles,
      projectedNetFinance: null,
    };
  }
  const after = computeNextTurnProjection(result.state);
  const ids = (p: TurnProjection) => new Set<DistrictId>(p.districts.map((d) => d.id));
  const b = ids(before);
  const a = ids(after);
  return {
    valid: true,
    error: null,
    cost,
    before,
    after,
    diff: {
      powerSupply: after.powerSupply - before.powerSupply,
      powerDemand: after.powerDemand - before.powerDemand,
      upkeep: after.upkeep - before.upkeep,
      housing: after.housing - before.housing,
      jobs: after.jobs - before.jobs,
      employed: after.employed - before.employed,
      pollutionNext: after.pollutionNext - before.pollutionNext,
      foodDelta: after.foodDelta - before.foodDelta,
      netFinance: after.fundsDelta - before.fundsDelta,
      districtsAdded: [...a].filter((d) => !b.has(d)),
      districtsRemoved: [...b].filter((d) => !a.has(d)),
    },
    activeDistrictsAfter: after.districts,
    adjacentTiles,
    projectedNetFinance: after.fundsDelta,
  };
}

/** Total fixed upkeep currently on the board (before policies/perks). */
export function boardUpkeep(state: GameState): number {
  return listBuildings(state).reduce((a, b) => a + effectiveStats(state, b).upkeep, 0);
}
