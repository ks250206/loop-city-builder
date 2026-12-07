/**
 * Shared read-only helpers over GameState: tile access, connectivity BFS,
 * operational status / power allocation, districts, goal context.
 */
import {
  BUILDINGS,
  MAP_SIZE,
  TERM_LENGTH,
  buildingStats,
  cardParam,
} from "./content.ts";
import type { GoalContext } from "./content.ts";
import { orthNeighbors } from "./mapGen.ts";
import type {
  ActivePolicy,
  BuildingCategory,
  BuildingInstance,
  BuildingStats,
  BuildingStatus,
  CardInstance,
  DistrictActivation,
  GameState,
  PolicyId,
  Tile,
} from "./types.ts";

export function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function tileIndex(x: number, y: number): number {
  return y * MAP_SIZE + x;
}

export function tileAt(state: GameState, x: number, y: number): Tile | null {
  if (!Number.isInteger(x) || !Number.isInteger(y)) return null;
  if (x < 0 || y < 0 || x >= state.map.width || y >= state.map.height) return null;
  return state.map.tiles[tileIndex(x, y)] ?? null;
}

/** All buildings on the board, sorted by id ascending. */
export function listBuildings(state: GameState): BuildingInstance[] {
  const out: BuildingInstance[] = [];
  for (const t of state.map.tiles) if (t.building) out.push(t.building);
  out.sort((a, b) => a.id - b.id);
  return out;
}

export function findBuilding(state: GameState, id: number): BuildingInstance | null {
  for (const t of state.map.tiles) if (t.building && t.building.id === id) return t.building;
  return null;
}

export function categoryOf(b: BuildingInstance): BuildingCategory {
  return BUILDINGS[b.defId].category;
}

export function policyActive(state: GameState, id: PolicyId): ActivePolicy | null {
  return state.cards.activePolicies.find((p) => p.card.defId === id) ?? null;
}

export function hasTech(state: GameState, id: GameState["techBook"][number]): boolean {
  return state.techBook.includes(id);
}

export function effectiveStats(state: GameState, b: BuildingInstance): BuildingStats {
  const s = { ...buildingStats(b.defId, b.upgraded) };
  if (b.defId === "steel_mill" && hasTech(state, "low_power_furnace")) s.powerDemand = 1;
  return s;
}

/** Road tiles in the Town Hall road component (BFS from roads touching the Town Hall). */
export function roadComponent(state: GameState): Set<number> {
  const { x: tx, y: ty } = state.map.townHall;
  const seen = new Set<number>();
  const queue: number[] = [];
  for (const n of orthNeighbors(tx, ty, state.map.width)) {
    const t = tileAt(state, n.x, n.y);
    if (t && t.hasRoad) {
      const i = tileIndex(n.x, n.y);
      if (!seen.has(i)) {
        seen.add(i);
        queue.push(i);
      }
    }
  }
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head] as number;
    const cx = cur % state.map.width;
    const cy = Math.floor(cur / state.map.width);
    for (const n of orthNeighbors(cx, cy, state.map.width)) {
      const t = tileAt(state, n.x, n.y);
      const i = tileIndex(n.x, n.y);
      if (t && t.hasRoad && !seen.has(i)) {
        seen.add(i);
        queue.push(i);
      }
    }
  }
  return seen;
}

export function isConnected(state: GameState, b: BuildingInstance, component: Set<number>): boolean {
  if (b.defId === "town_hall") return true;
  return orthNeighbors(b.x, b.y, state.map.width).some((n) => component.has(tileIndex(n.x, n.y)));
}

export function adjacentToRoad(state: GameState, x: number, y: number): boolean {
  return orthNeighbors(x, y, state.map.width).some((n) => tileAt(state, n.x, n.y)?.hasRoad === true);
}

export function orthBuildings(state: GameState, x: number, y: number): BuildingInstance[] {
  const out: BuildingInstance[] = [];
  for (const n of orthNeighbors(x, y, state.map.width)) {
    const t = tileAt(state, n.x, n.y);
    if (t?.building) out.push(t.building);
  }
  return out;
}

export interface OperationsEval {
  status: Map<number, BuildingStatus>;
  connectedIds: number[];
  isolatedIds: number[];
  powerSupply: number;
  powerDemand: number;
  powerAllocated: number;
  unpoweredIds: number[];
  /** demand per building (0 when it needs none) */
  demandById: Map<number, number>;
}

/** Floodwall-free building tiles struck by a flood at the given settlement turn. */
export function floodedTiles(state: GameState, turn: number): Set<number> {
  const out = new Set<number>();
  for (const ev of state.events.active) {
    if (ev.type !== "flood" || ev.startTurn !== turn) continue;
    for (const c of ev.tiles) {
      const t = tileAt(state, c.x, c.y);
      if (t && !t.hasFloodwall) out.add(tileIndex(c.x, c.y));
    }
  }
  return out;
}

function priorityOrder(a: BuildingInstance, b: BuildingInstance): number {
  return a.priority - b.priority || a.id - b.id;
}

/**
 * Settlement steps 1–2: connectivity BFS and power allocation.
 * Power plants self-start; houses and farms are served first, then the rest,
 * each group in (priority, id) order. Insufficient power stops the facility.
 */
export function evaluateOperations(state: GameState, flooded: Set<number>): OperationsEval {
  const component = roadComponent(state);
  const buildings = listBuildings(state);
  const status = new Map<number, BuildingStatus>();
  const connectedIds: number[] = [];
  const isolatedIds: number[] = [];
  const candidates: BuildingInstance[] = [];
  const demandById = new Map<number, number>();

  for (const b of buildings) {
    const connected = isConnected(state, b, component);
    if (connected) connectedIds.push(b.id);
    else isolatedIds.push(b.id);
    if (!connected) status.set(b.id, "disconnected");
    else if (b.paused) status.set(b.id, "paused");
    else if (flooded.has(tileIndex(b.x, b.y))) status.set(b.id, "flooded");
    else candidates.push(b);
  }

  let supply = 0;
  for (const b of candidates) {
    const s = effectiveStats(state, b);
    if (s.powerSupply > 0) {
      supply += s.powerSupply;
    }
  }
  if (hasTech(state, "battery_grid")) supply += cardParam("battery_grid", false, "power");

  const first: BuildingInstance[] = [];
  const rest: BuildingInstance[] = [];
  for (const b of candidates) {
    const s = effectiveStats(state, b);
    demandById.set(b.id, s.powerDemand);
    if (s.powerDemand <= 0) {
      status.set(b.id, "active");
      continue;
    }
    const cat = categoryOf(b);
    if (cat === "residential" || cat === "farm") first.push(b);
    else rest.push(b);
  }
  first.sort(priorityOrder);
  rest.sort(priorityOrder);
  let remaining = supply;
  let demand = 0;
  let allocated = 0;
  const unpoweredIds: number[] = [];
  for (const b of [...first, ...rest]) {
    const d = demandById.get(b.id) ?? 0;
    demand += d;
    if (remaining >= d) {
      remaining -= d;
      allocated += d;
      status.set(b.id, "active");
    } else {
      status.set(b.id, "no_power");
      unpoweredIds.push(b.id);
    }
  }
  return {
    status,
    connectedIds,
    isolatedIds,
    powerSupply: supply,
    powerDemand: demand,
    powerAllocated: allocated,
    unpoweredIds,
    demandById,
  };
}

export function isActive(ops: OperationsEval, b: BuildingInstance): boolean {
  return ops.status.get(b.id) === "active";
}

/** Settlement step 3: district formation (operational → district → bonus). */
export function evaluateDistricts(state: GameState, ops: OperationsEval): DistrictActivation[] {
  const out: DistrictActivation[] = [];
  const buildings = listBuildings(state);
  const activeOf = (cat: BuildingCategory) => buildings.filter((b) => categoryOf(b) === cat && isActive(ops, b));

  for (const st of activeOf("station")) {
    const nbs = orthBuildings(state, st.x, st.y).filter((b) => isActive(ops, b));
    const hasHome = nbs.some((b) => categoryOf(b) === "residential");
    const hasShop = nbs.some((b) => categoryOf(b) === "commercial");
    if (hasHome && hasShop) out.push({ id: "station_district", anchorId: st.id, taxBonus: 2, researchBonus: 0 });
  }

  const ports = activeOf("port");
  if (
    activeOf("mine").length > 0 &&
    activeOf("steel_mill").length > 0 &&
    activeOf("workshop").length > 0 &&
    ports.length > 0
  ) {
    out.push({ id: "auto_industry", anchorId: (ports[0] as BuildingInstance).id, taxBonus: 0, researchBonus: 0 });
  }

  if (policyActive(state, "research_subsidy")) {
    for (const u of activeOf("university")) {
      const nbs = orthBuildings(state, u.x, u.y);
      if (nbs.some((b) => categoryOf(b) === "workshop" && isActive(ops, b))) {
        out.push({ id: "research_district", anchorId: u.id, taxBonus: 0, researchBonus: 1 });
      }
    }
  }
  return out;
}

export function countActiveByCategory(state: GameState, ops: OperationsEval): Record<BuildingCategory, number> {
  const counts: Record<BuildingCategory, number> = {
    civic: 0,
    residential: 0,
    farm: 0,
    power: 0,
    park: 0,
    workshop: 0,
    mine: 0,
    steel_mill: 0,
    port: 0,
    university: 0,
    station: 0,
    commercial: 0,
  };
  for (const b of listBuildings(state)) if (isActive(ops, b)) counts[categoryOf(b)]++;
  return counts;
}

/** Status as last evaluated at settlement-time rules on the current state (no flood). */
export function currentOperations(state: GameState): OperationsEval {
  return evaluateOperations(state, floodedTiles(state, state.turn));
}

export function termOfTurn(turn: number): number {
  return Math.floor((turn - 1) / TERM_LENGTH) + 1;
}

export function isElectionTurn(turn: number): boolean {
  return turn % TERM_LENGTH === 0;
}

export function goalContext(state: GameState): GoalContext {
  const ops = currentOperations(state);
  return {
    turn: state.turn,
    term: state.term.index,
    population: state.resources.population,
    funds: state.resources.funds,
    food: state.resources.food,
    pollution: state.resources.pollution,
    research: state.resources.research,
    cumulativeResearch: state.cumulativeResearch,
    cumulativeExports: state.cumulativeExports,
    electionsWon: state.electionsWon,
    everFormedDistricts: state.everFormedDistricts,
    techCount: state.techBook.length,
    activeCounts: countActiveByCategory(state, ops),
    snapshots: state.term.snapshots,
    termStartPopulation: state.term.startPopulation,
    loansTaken: state.term.loansTaken,
  };
}

/** Every card instance across all zones (board included), for invariant checks. */
export function allCardInstances(state: GameState): { zone: string; card: CardInstance }[] {
  const out: { zone: string; card: CardInstance }[] = [];
  const z = state.cards;
  for (const c of z.drawPile) out.push({ zone: "drawPile", card: c });
  for (const c of z.hand) out.push({ zone: "hand", card: c });
  for (const c of z.playedTemp) out.push({ zone: "playedTemp", card: c });
  for (const c of z.discardPile) out.push({ zone: "discardPile", card: c });
  for (const p of z.activePolicies) out.push({ zone: "activePolicies", card: p.card });
  for (const c of z.removedPile) out.push({ zone: "removedPile", card: c });
  for (const b of listBuildings(state)) if (b.card) out.push({ zone: "board", card: b.card });
  return out;
}

/** Cards in circulation (draw + hand + discard + temp): the deck size for analytics. */
export function deckSize(state: GameState): number {
  const z = state.cards;
  return z.drawPile.length + z.hand.length + z.playedTemp.length + z.discardPile.length + z.activePolicies.length;
}
