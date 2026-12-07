/**
 * Public contract shared by the 3D (`@pixi/3d`) renderer and the 2D isometric fallback.
 *
 * Board space: tile (x, y) has its centre at world (x - 5.5, 0, y - 5.5); the playable
 * top surface of the diorama is the plane y = 0 and every tile is 1 × 1 world unit.
 */
import type { BuildingDefId, Coord, GameState, SettlementReport } from "../engine/types.ts";

export interface HighlightOverlay {
  validTargets: Coord[];
  hoveredTile: Coord | null;
  selectedTile: Coord | null;
  ghostBuilding?: { x: number; y: number; defId: BuildingDefId; valid: boolean; upgraded?: boolean } | null;
  ghostRoad?: { x: number; y: number; valid: boolean } | null;
  ghostFloodwall?: { x: number; y: number; valid: boolean } | null;
  adjacentHighlight?: Coord[];
}

export type RenderMode = "3d" | "2d-fallback";

export interface CityRendererCallbacks {
  onTileHover?: (coord: Coord | null) => void;
  onTileClick?: (coord: Coord) => void;
  onModeChange?: (mode: RenderMode, reason?: string) => void;
}

export interface CityRendererOptions {
  container: HTMLElement;
  callbacks?: CityRendererCallbacks;
  reducedMotion?: boolean;
}

export interface CityRendererHandle {
  updateState(state: GameState): void;
  updateOverlay(overlay: HighlightOverlay): void;
  playSettlementPulse(report: SettlementReport): void;
  setReducedMotion(reduced: boolean): void;
  setSimulationSpeed(speed: number): void;
  resetCamera(): void;
  zoomIn(): void;
  zoomOut(): void;
  rotateCamera(deltaRad: number): void;
  getRenderMode(): RenderMode;
  destroy(): void;
}

/** Board constants shared by both renderers. */
export const BOARD_SIZE = 12;
export const BOARD_HALF = BOARD_SIZE / 2;
/** Pointer travel (CSS px) above which a press becomes a camera drag instead of a click. */
export const DRAG_THRESHOLD_PX = 6;

export const EMPTY_OVERLAY: HighlightOverlay = {
  validTargets: [],
  hoveredTile: null,
  selectedTile: null,
  ghostBuilding: null,
  ghostRoad: null,
  ghostFloodwall: null,
  adjacentHighlight: [],
};

/** World-space centre (x, z) of a tile. */
export function tileCenter(x: number, y: number): { x: number; z: number } {
  return { x: x - BOARD_HALF + 0.5, z: y - BOARD_HALF + 0.5 };
}

/** Tile under a world-space point on the board plane, or null when off the board. */
export function worldToTile(wx: number, wz: number): Coord | null {
  const x = Math.floor(wx + BOARD_HALF);
  const y = Math.floor(wz + BOARD_HALF);
  if (x < 0 || y < 0 || x >= BOARD_SIZE || y >= BOARD_SIZE) return null;
  return { x, y };
}

export function sameCoord(a: Coord | null | undefined, b: Coord | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return a.x === b.x && a.y === b.y;
}

/** Direction (unit step in tile space) that points out to sea for each coast side. */
export function coastVector(coast: GameState["map"]["coast"]): { dx: number; dy: number } {
  switch (coast) {
    case "north":
      return { dx: 0, dy: -1 };
    case "south":
      return { dx: 0, dy: 1 };
    case "east":
      return { dx: 1, dy: 0 };
    case "west":
      return { dx: -1, dy: 0 };
  }
}

export type StatusSeverity = "ok" | "warn" | "alert" | "depleted";

/** Compact visual status of a building, derived from its last settlement status/issue. */
export function buildingStatusKey(b: {
  lastStatus: string;
  lastIssue: string | null;
  paused: boolean;
}): { key: string; severity: StatusSeverity; color: number } {
  if (b.paused || b.lastStatus === "paused") return { key: "paused", severity: "warn", color: 0xf5b13d };
  switch (b.lastStatus) {
    case "no_power":
      return { key: "no_power", severity: "alert", color: 0xff4d4d };
    case "flooded":
      return { key: "flooded", severity: "alert", color: 0xff5470 };
    case "disconnected":
      return { key: "disconnected", severity: "warn", color: 0xff9f43 };
    default:
      break;
  }
  switch (b.lastIssue) {
    case "no_input":
      return { key: "no_input", severity: "warn", color: 0xfbbf24 };
    case "storage_full":
      return { key: "storage_full", severity: "warn", color: 0xfde047 };
    case "ore_depleted":
      return { key: "ore_depleted", severity: "depleted", color: 0xa78bfa };
    default:
      return { key: "ok", severity: "ok", color: 0x000000 };
  }
}

/** Number of tiny cars to animate for the current activity level. */
export function carCountFor(state: GameState, roadTiles: number): number {
  if (roadTiles < 2) return 0;
  const employed = state.lastReport?.employed ?? Math.floor(state.resources.population * 0.6);
  const byActivity = 2 + Math.floor(employed / 2);
  return Math.max(0, Math.min(28, byActivity, Math.floor(roadTiles * 0.8)));
}

/** Deterministic small hash for per-tile variation. */
export function tileHash(x: number, y: number, salt = 0): number {
  let h = (x * 374761393 + y * 668265263 + salt * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}
