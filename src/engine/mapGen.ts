/**
 * 12×12 terrain generation with BFS validation (docs §2, §4).
 *
 * Generation happens in a canonical orientation (coast along the south edge,
 * y = 11) and is then rotated to the rolled coast side. Validation checks,
 * using only plains tiles for new roads, that:
 *  - at least MIN_BUILDABLE empty plains tiles touch the starting road,
 *  - at least MIN_ORE ore tiles can be served with <= MAX_ORE_ROADS new roads,
 *  - at least MIN_WATERFRONT waterfront tiles can be served with <= MAX_WATER_ROADS.
 * so the Port City chain (mine → steel mill → workshop → port) is always solvable.
 */
import { MAP_SIZE, ORE_DEPOSIT } from "./content.ts";
import type { RngCursor } from "./rng.ts";
import type { BuildingDefId, Coord, MapState, Terrain, Tile } from "./types.ts";

export const MIN_BUILDABLE = 5;
export const MIN_ORE = 2;
export const MAX_ORE_ROADS = 4;
export const MIN_WATERFRONT = 4;
export const MAX_WATER_ROADS = 5;

export interface InitialPlacement {
  defId: BuildingDefId;
  x: number;
  y: number;
}

export interface GeneratedMap {
  map: MapState;
  initialBuildings: InitialPlacement[];
  attempts: number;
}

const DIRS: readonly Coord[] = [
  { x: 1, y: 0 },
  { x: -1, y: 0 },
  { x: 0, y: 1 },
  { x: 0, y: -1 },
];

export function inBounds(x: number, y: number, size = MAP_SIZE): boolean {
  return x >= 0 && y >= 0 && x < size && y < size;
}

export function orthNeighbors(x: number, y: number, size = MAP_SIZE): Coord[] {
  const out: Coord[] = [];
  for (const d of DIRS) {
    const nx = x + d.x;
    const ny = y + d.y;
    if (inBounds(nx, ny, size)) out.push({ x: nx, y: ny });
  }
  return out;
}

interface CanonicalLayout {
  terrain: Terrain[];
  townHall: Coord;
  roads: Coord[];
  buildings: InitialPlacement[];
}

const idx = (x: number, y: number): number => y * MAP_SIZE + x;

function canonicalLayout(rng: RngCursor): CanonicalLayout {
  const terrain: Terrain[] = new Array<Terrain>(MAP_SIZE * MAP_SIZE).fill("plains");

  // Coastline: a contiguous waterfront segment along y = 11, with inland bumps.
  const segLen = rng.range(7, MAP_SIZE);
  const segStart = rng.range(0, MAP_SIZE - segLen);
  for (let x = segStart; x < segStart + segLen; x++) {
    terrain[idx(x, MAP_SIZE - 1)] = "waterfront";
    if (rng.chance(0.3)) terrain[idx(x, MAP_SIZE - 2)] = "waterfront";
  }

  // Town hall 4–5 rows inland, central columns.
  const tx = rng.range(3, 7);
  const ty = rng.range(5, 6);
  const townHall = { x: tx, y: ty };
  // Row ty:    [farm][TH][house][power]   Row ty+1: road ×4 (x = tx-1 .. tx+2)
  const buildings: InitialPlacement[] = [
    { defId: "town_hall", x: tx, y: ty },
    { defId: "existing_house", x: tx + 1, y: ty },
    { defId: "existing_farm", x: tx - 1, y: ty },
    { defId: "existing_power", x: tx + 2, y: ty },
  ];
  const roads: Coord[] = [
    { x: tx - 1, y: ty + 1 },
    { x: tx, y: ty + 1 },
    { x: tx + 1, y: ty + 1 },
    { x: tx + 2, y: ty + 1 },
  ];
  const reserved = new Set<number>([...buildings, ...roads].map((c) => idx(c.x, c.y)));
  for (const c of [...buildings, ...roads]) terrain[idx(c.x, c.y)] = "plains";

  // Ore clusters: 2–3 clusters of 2–3 tiles, 3–7 Manhattan steps from the town hall.
  const clusters = rng.range(2, 3);
  for (let c = 0; c < clusters; c++) {
    for (let tries = 0; tries < 30; tries++) {
      const cx = rng.range(0, MAP_SIZE - 1);
      const cy = rng.range(0, MAP_SIZE - 3);
      const dist = Math.abs(cx - tx) + Math.abs(cy - ty);
      if (dist < 3 || dist > 7) continue;
      if (reserved.has(idx(cx, cy)) || terrain[idx(cx, cy)] !== "plains") continue;
      terrain[idx(cx, cy)] = "ore";
      const extra = rng.range(1, 2);
      const nbs = rng.shuffle(orthNeighbors(cx, cy));
      let added = 0;
      for (const n of nbs) {
        if (added >= extra) break;
        if (reserved.has(idx(n.x, n.y)) || terrain[idx(n.x, n.y)] !== "plains" || n.y >= MAP_SIZE - 2) continue;
        terrain[idx(n.x, n.y)] = "ore";
        added++;
      }
      break;
    }
  }
  return { terrain, townHall, roads, buildings };
}

/**
 * Minimal number of new plains roads needed so that each tile has an
 * orthogonally adjacent road (Infinity if unreachable through plains).
 */
export function roadCostField(
  terrain: readonly Terrain[],
  roads: readonly Coord[],
  blocked: ReadonlySet<number>,
): number[] {
  const n = MAP_SIZE * MAP_SIZE;
  const dist = new Array<number>(n).fill(Number.POSITIVE_INFINITY);
  const queue: number[] = [];
  for (const r of roads) {
    dist[idx(r.x, r.y)] = 0;
    queue.push(idx(r.x, r.y));
  }
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head] as number;
    const cx = cur % MAP_SIZE;
    const cy = Math.floor(cur / MAP_SIZE);
    for (const nb of orthNeighbors(cx, cy)) {
      const ni = idx(nb.x, nb.y);
      if (blocked.has(ni) || terrain[ni] !== "plains") continue;
      const nd = (dist[cur] as number) + 1;
      if (nd < (dist[ni] as number)) {
        dist[ni] = nd;
        queue.push(ni);
      }
    }
  }
  // cost to serve tile t = min over neighbours of dist(neighbour)
  const serve = new Array<number>(n).fill(Number.POSITIVE_INFINITY);
  for (let i = 0; i < n; i++) {
    const x = i % MAP_SIZE;
    const y = Math.floor(i / MAP_SIZE);
    let best = Number.POSITIVE_INFINITY;
    for (const nb of orthNeighbors(x, y)) {
      const d = dist[idx(nb.x, nb.y)] as number;
      if (d < best) best = d;
    }
    serve[i] = best;
  }
  return serve;
}

export interface MapValidation {
  ok: boolean;
  buildablePlains: number;
  reachableOre: number;
  reachableWaterfront: number;
}

function validateCanonical(layout: CanonicalLayout): MapValidation {
  const blocked = new Set<number>([...layout.buildings, ...layout.roads].map((c) => idx(c.x, c.y)));
  const roadSet = new Set(layout.roads.map((c) => idx(c.x, c.y)));
  const serve = roadCostField(layout.terrain, layout.roads, blocked);
  let buildablePlains = 0;
  let reachableOre = 0;
  let reachableWaterfront = 0;
  for (let i = 0; i < serve.length; i++) {
    if (blocked.has(i) || roadSet.has(i)) continue;
    const t = layout.terrain[i];
    const cost = serve[i] as number;
    if (t === "plains" && cost === 0) buildablePlains++;
    if (t === "ore" && cost <= MAX_ORE_ROADS) reachableOre++;
    if (t === "waterfront" && cost <= MAX_WATER_ROADS) reachableWaterfront++;
  }
  return {
    ok: buildablePlains >= MIN_BUILDABLE && reachableOre >= MIN_ORE && reachableWaterfront >= MIN_WATERFRONT,
    buildablePlains,
    reachableOre,
    reachableWaterfront,
  };
}

function fallbackLayout(): CanonicalLayout {
  const terrain: Terrain[] = new Array<Terrain>(MAP_SIZE * MAP_SIZE).fill("plains");
  for (let x = 2; x < 10; x++) terrain[idx(x, MAP_SIZE - 1)] = "waterfront";
  const tx = 5;
  const ty = 5;
  for (const c of [
    { x: 2, y: 8 },
    { x: 2, y: 9 },
    { x: 8, y: 3 },
    { x: 9, y: 3 },
  ]) {
    terrain[idx(c.x, c.y)] = "ore";
  }
  return {
    terrain,
    townHall: { x: tx, y: ty },
    roads: [
      { x: tx - 1, y: ty + 1 },
      { x: tx, y: ty + 1 },
      { x: tx + 1, y: ty + 1 },
      { x: tx + 2, y: ty + 1 },
    ],
    buildings: [
      { defId: "town_hall", x: tx, y: ty },
      { defId: "existing_house", x: tx + 1, y: ty },
      { defId: "existing_farm", x: tx - 1, y: ty },
      { defId: "existing_power", x: tx + 2, y: ty },
    ],
  };
}

type Coast = MapState["coast"];

function rotate(c: Coord, coast: Coast): Coord {
  const max = MAP_SIZE - 1;
  switch (coast) {
    case "south":
      return { x: c.x, y: c.y };
    case "north":
      return { x: c.x, y: max - c.y };
    case "east":
      return { x: c.y, y: c.x };
    case "west":
      return { x: max - c.y, y: c.x };
  }
}

/** Generates a validated map. Consumes only the `terrain` stream passed in. */
export function generateMap(rng: RngCursor): GeneratedMap {
  const coasts: Coast[] = ["south", "north", "east", "west"];
  const coast = rng.pick(coasts);
  let layout: CanonicalLayout | null = null;
  let attempts = 0;
  for (attempts = 1; attempts <= 60; attempts++) {
    const candidate = canonicalLayout(rng);
    if (validateCanonical(candidate).ok) {
      layout = candidate;
      break;
    }
  }
  if (!layout) layout = fallbackLayout();

  const tiles: Tile[] = new Array<Tile>(MAP_SIZE * MAP_SIZE);
  for (let cy = 0; cy < MAP_SIZE; cy++) {
    for (let cx = 0; cx < MAP_SIZE; cx++) {
      const terrain = layout.terrain[idx(cx, cy)] as Terrain;
      const p = rotate({ x: cx, y: cy }, coast);
      const tile: Tile = {
        x: p.x,
        y: p.y,
        terrain,
        hasRoad: false,
        building: null,
        hasFloodwall: false,
      };
      if (terrain === "ore") tile.oreRemaining = ORE_DEPOSIT;
      tiles[idx(p.x, p.y)] = tile;
    }
  }
  for (const r of layout.roads) {
    const p = rotate(r, coast);
    (tiles[idx(p.x, p.y)] as Tile).hasRoad = true;
  }
  const initialBuildings = layout.buildings.map((b) => {
    const p = rotate(b, coast);
    return { defId: b.defId, x: p.x, y: p.y };
  });
  const th = rotate(layout.townHall, coast);
  return {
    map: { width: MAP_SIZE, height: MAP_SIZE, tiles, townHall: th, coast },
    initialBuildings,
    attempts,
  };
}

/** Validates an already-built map state (used by tests). */
export function validateMapState(map: MapState): MapValidation {
  const terrain = map.tiles.map((t) => t.terrain);
  const roads = map.tiles.filter((t) => t.hasRoad).map((t) => ({ x: t.x, y: t.y }));
  const blocked = new Set<number>();
  map.tiles.forEach((t, i) => {
    if (t.building || t.hasRoad) blocked.add(i);
  });
  const serve = roadCostField(terrain, roads, blocked);
  let buildablePlains = 0;
  let reachableOre = 0;
  let reachableWaterfront = 0;
  map.tiles.forEach((t, i) => {
    if (blocked.has(i)) return;
    const cost = serve[i] as number;
    if (t.terrain === "plains" && cost === 0) buildablePlains++;
    if (t.terrain === "ore" && cost <= MAX_ORE_ROADS) reachableOre++;
    if (t.terrain === "waterfront" && cost <= MAX_WATER_ROADS) reachableWaterfront++;
  });
  return {
    ok: buildablePlains >= MIN_BUILDABLE && reachableOre >= MIN_ORE && reachableWaterfront >= MIN_WATERFRONT,
    buildablePlains,
    reachableOre,
    reachableWaterfront,
  };
}
