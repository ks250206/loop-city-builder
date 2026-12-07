/**
 * Loop City 2D fallback renderer: crisp Pixi.js 8 vector isometric view.
 *
 * Used when the `@pixi/3d` pipeline can't start (no WebGL2/WebGPU, driver failure …). It keeps
 * the exact `CityRendererHandle` contract: orbit-style rotation, pan, zoom, overlays, status
 * beacons and light animation. Picking is exact: the projection is affine, so the board plane
 * y = 0 is inverted analytically from the pointer.
 */
import { Application, Container, FillGradient, Graphics } from "pixi.js";
import type { Ticker } from "pixi.js";
import type { BuildingDefId, Coord, GameState, SettlementReport, Tile } from "../engine/types.ts";
import {
  BOARD_HALF,
  BOARD_SIZE,
  DRAG_THRESHOLD_PX,
  EMPTY_OVERLAY,
  buildingStatusKey,
  carCountFor,
  coastVector,
  sameCoord,
  tileCenter,
  tileHash,
  worldToTile,
} from "./types.ts";
import type { CityRendererCallbacks, CityRendererHandle, CityRendererOptions, HighlightOverlay, RenderMode } from "./types.ts";
import { CAR_COLORS, GHOST_INVALID, GHOST_VALID, PAL, dimColor, mixColor } from "./palette.ts";

const BACKGROUND = 0x0b1324;
/** Local pixels per world unit at zoom 1 (the container is scaled for zoom). */
const S0 = 48;
/** Vertical squash of the ground plane (2:1 isometric). */
const SQ = 0.5;
/** Screen pixels per world unit of height. */
const HY = 0.82;
const WATER_Y = -0.08;
const LIGHT = normalize3([-9, 9.5, 6]);
const VIEW_POLAR = Math.acos(SQ); // ground squash ≈ cos(polar)

type V3 = [number, number, number];
type V2 = [number, number];

function normalize3(v: V3): V3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function wrapAngle(a: number): number {
  let r = a % (Math.PI * 2);
  if (r > Math.PI) r -= Math.PI * 2;
  if (r < -Math.PI) r += Math.PI * 2;
  return r;
}

function shade(color: number, k: number): number {
  const r = Math.min(255, Math.round(((color >> 16) & 255) * k));
  const g = Math.min(255, Math.round(((color >> 8) & 255) * k));
  const b = Math.min(255, Math.round((color & 255) * k));
  return (r << 16) | (g << 8) | b;
}

// ---------------------------------------------------------------------------
// 2D building primitives (local space: +Z = front, footprint within ±0.45)
// ---------------------------------------------------------------------------

type Prim =
  | { k: "box"; x: number; z: number; y0: number; w: number; d: number; h: number; c: number; glow?: boolean }
  | { k: "roof"; x: number; z: number; y0: number; w: number; d: number; h: number; c: number; ridge: "x" | "z" | "point" }
  | { k: "cyl"; x: number; z: number; y0: number; r: number; h: number; c: number; top?: number; glow?: boolean }
  | { k: "ball"; x: number; z: number; y: number; r: number; c: number; glow?: boolean };

function box(x: number, z: number, y0: number, w: number, d: number, h: number, c: number, glow = false): Prim {
  return { k: "box", x, z, y0, w, d, h, c, glow };
}
function roof(x: number, z: number, y0: number, w: number, d: number, h: number, c: number, ridge: "x" | "z" | "point" = "x"): Prim {
  return { k: "roof", x, z, y0, w, d, h, c, ridge };
}
function cyl(x: number, z: number, y0: number, r: number, h: number, c: number, top = 1, glow = false): Prim {
  return { k: "cyl", x, z, y0, r, h, c, top, glow };
}
function ball(x: number, z: number, y: number, r: number, c: number, glow = false): Prim {
  return { k: "ball", x, z, y, r, c, glow };
}

function buildingPrims(defId: BuildingDefId, upgraded: boolean): Prim[] {
  switch (defId) {
    case "town_hall":
      return [
        box(0, 0, 0, 0.86, 0.86, 0.06, PAL.creamDark),
        box(0, -0.04, 0.06, 0.76, 0.5, 0.3, PAL.cream),
        roof(0, -0.04, 0.36, 0.84, 0.58, 0.16, PAL.terracotta, "x"),
        box(0, 0.27, 0.06, 0.42, 0.16, 0.28, PAL.cream),
        box(0, -0.06, 0.36, 0.2, 0.2, 0.5, PAL.cream),
        box(0, 0.045, 0.66, 0.012, 0.01, 0.08, 0xfff1cf, true),
        roof(0, -0.06, 0.86, 0.24, 0.24, 0.22, PAL.terracotta, "point"),
        ball(0, -0.06, 1.14, 0.035, PAL.gold, true),
      ];
    case "existing_house":
    case "house": {
      const wall = defId === "existing_house" ? PAL.plasterOld : PAL.plaster;
      const rc = defId === "existing_house" ? PAL.terracotta : PAL.amberRoof;
      const h = upgraded ? 0.5 : 0.22;
      const out: Prim[] = [
        box(0, 0, 0, 0.84, 0.84, 0.02, 0x78985a),
        box(-0.05, -0.02, 0.02, 0.44, 0.36, h, wall),
        roof(-0.05, -0.02, 0.02 + h, 0.5, 0.42, 0.17, rc, "x"),
        box(-0.05, 0.165, 0.09, 0.3, 0.01, 0.07, PAL.window, true),
        ball(0.3, -0.28, 0.15, 0.08, PAL.leaf2),
      ];
      if (defId === "house" && !upgraded) out.push(box(0.26, 0.14, 0.02, 0.16, 0.18, 0.14, wall), roof(0.26, 0.14, 0.16, 0.2, 0.22, 0.08, rc, "z"));
      return out;
    }
    case "public_housing": {
      const h = (upgraded ? 5 : 4) * 0.15;
      return [
        box(0, 0, 0, 0.84, 0.66, 0.03, PAL.concreteDark),
        box(0, 0, 0.03, 0.72, 0.48, h, 0xdccbb0),
        box(0, 0.25, 0.2, 0.66, 0.03, 0.02, PAL.amberRoof),
        box(0, 0.25, 0.35, 0.66, 0.03, 0.02, PAL.amberRoof),
        box(0, 0.245, 0.1, 0.6, 0.01, h - 0.15, PAL.window, true),
        box(-0.1, 0, 0.03 + h, 0.44, 0.36, 0.03, PAL.grass),
        ball(-0.24, 0.08, 0.1 + h, 0.05, PAL.leaf3),
      ];
    }
    case "existing_farm":
    case "farm": {
      const out: Prim[] = [box(0, 0, 0, 0.9, 0.9, 0.025, PAL.soil)];
      for (let i = 0; i < 6; i++) out.push(box(0.08, -0.38 + i * 0.1, 0.025, 0.68, 0.065, 0.04, i % 2 ? PAL.cropGreen : PAL.crop));
      out.push(
        box(-0.26, 0.22, 0.025, 0.3, 0.26, 0.19, defId === "existing_farm" ? PAL.brick : PAL.barn),
        roof(-0.26, 0.22, 0.215, 0.34, 0.3, 0.12, 0x5a2b22, "z"),
        cyl(0.3, 0.3, 0.025, 0.065, 0.38, PAL.silo),
        ball(0.3, 0.3, 0.405, 0.065, PAL.silo),
      );
      if (defId === "farm" || upgraded) out.push(cyl(0.16, 0.34, 0.025, 0.06, 0.34, PAL.silo), ball(0.16, 0.34, 0.365, 0.06, PAL.silo));
      return out;
    }
    case "existing_power":
    case "power_plant": {
      const existing = defId === "existing_power";
      const out: Prim[] = [
        box(0, 0, 0, 0.88, 0.88, 0.03, PAL.concreteDark),
        box(-0.1, 0.12, 0.03, 0.6, 0.36, 0.27, existing ? 0x7c7f86 : 0x8b95a3),
        roof(-0.1, 0.12, 0.3, 0.64, 0.4, 0.08, 0x5f6b7a, "x"),
        box(-0.1, 0.302, 0.17, 0.5, 0.01, 0.035, PAL.energy, true),
        ball(0.29, 0.22, 0.24, 0.07, 0xffb347, true),
      ];
      if (existing) out.push(cyl(-0.24, -0.25, 0.03, 0.06, 0.78, PAL.brick), cyl(0.04, -0.25, 0.03, 0.06, 0.78, PAL.brick));
      else out.push(cyl(-0.22, -0.22, 0.03, 0.14, 0.5, 0xd8d2c6, 0.68), cyl(0.12, -0.22, 0.03, 0.14, 0.5, 0xd8d2c6, 0.68));
      return out;
    }
    case "park":
      return [
        box(0, 0, 0, 0.9, 0.9, 0.035, PAL.grassDark),
        box(0, 0, 0.035, 0.78, 0.78, 0.03, PAL.grass),
        cyl(0, 0, 0.065, 0.13, 0.04, 0xcfc2a6),
        cyl(0, 0, 0.07, 0.105, 0.045, 0x3cc8c0, 1, true),
        cyl(-0.25, -0.25, 0.065, 0.02, 0.1, PAL.trunk),
        ball(-0.25, -0.25, 0.22, 0.1, PAL.leaf1),
        cyl(0.27, -0.22, 0.065, 0.02, 0.1, PAL.trunk),
        ball(0.27, -0.22, 0.2, 0.09, PAL.leaf2),
        cyl(-0.22, 0.27, 0.065, 0.02, 0.1, PAL.trunk),
        ball(-0.22, 0.27, 0.2, 0.09, PAL.leaf3),
        cyl(0.24, 0.26, 0.065, 0.02, 0.1, PAL.trunk),
        ball(0.24, 0.26, 0.23, 0.1, PAL.leaf2),
      ];
    case "workshop": {
      const out: Prim[] = [box(0, 0, 0, 0.88, 0.8, 0.03, PAL.concreteDark), box(0, -0.02, 0.03, 0.74, 0.56, 0.24, PAL.brick)];
      for (let i = 0; i < 3; i++) {
        const z = -0.02 - 0.28 + 0.187 * (i + 0.5);
        out.push(roof(0, z, 0.27, 0.74, 0.187, 0.12, PAL.slate, "x"), box(0, z + 0.09, 0.28, 0.68, 0.01, 0.07, PAL.window, true));
      }
      out.push(cyl(-0.28, -0.22, 0.27, 0.04, 0.32, PAL.brickDark));
      return out;
    }
    case "mine":
      return [
        box(0, 0, 0, 0.88, 0.88, 0.03, 0x4e4a46),
        box(-0.12, -0.08, 0.03, 0.2, 0.2, 0.62, upgraded ? PAL.coral : 0x8b5a2b),
        box(-0.12, -0.08, 0.66, 0.24, 0.24, 0.03, PAL.iron),
        cyl(-0.12, -0.08, 0.69, 0.09, 0.03, PAL.ironLight),
        box(0.24, -0.24, 0.03, 0.24, 0.2, 0.16, 0x9a8a74),
        roof(0.24, -0.24, 0.19, 0.27, 0.23, 0.08, PAL.slateDark, "x"),
        cyl(0.22, 0.2, 0.2, 0.17, 0.16, 0x8c5a35, 1.0),
        roof(-0.3, 0.3, 0.03, 0.16, 0.14, 0.08, PAL.oreBronze, "point"),
      ];
    case "steel_mill":
      return [
        box(0, 0, 0, 0.9, 0.9, 0.03, 0x3c3a39),
        box(0.12, 0.12, 0.03, 0.6, 0.4, 0.24, 0x4a4f58),
        roof(0.12, 0.12, 0.27, 0.64, 0.44, 0.1, 0x30343b, "x"),
        box(0.12, 0.322, 0.04, 0.36, 0.01, 0.09, PAL.molten, true),
        cyl(-0.24, -0.16, 0.03, 0.15, 0.46, PAL.iron),
        cyl(-0.24, -0.16, 0.03, 0.155, 0.05, PAL.molten, 1, true),
        cyl(0.06, -0.3, 0.03, 0.048, 0.98, 0x3f434a),
        cyl(0.24, -0.3, 0.03, 0.048, 0.98, 0x3f434a),
      ];
    case "port":
      return [
        box(0, -0.16, -0.1, 0.92, 0.6, 0.14, PAL.concrete),
        box(0.06, 0.4, -0.05, 0.26, 0.7, 0.05, 0x8b6a4a),
        box(-0.3, -0.3, 0.04, 0.03, 0.03, 0.5, PAL.coral),
        box(-0.1, -0.3, 0.04, 0.03, 0.03, 0.5, PAL.coral),
        box(-0.2, 0.06, 0.535, 0.06, 0.95, 0.035, PAL.coral),
        box(0.14, -0.28, 0.04, 0.16, 0.1, 0.12, PAL.teal),
        box(0.32, -0.28, 0.04, 0.16, 0.1, 0.18, 0xe0a030),
        box(0.22, -0.14, 0.04, 0.16, 0.1, 0.06, PAL.coral),
      ];
    case "university":
      return [
        box(0, 0, 0, 0.9, 0.9, 0.03, PAL.creamDark),
        box(0, 0.1, 0.03, 0.36, 0.44, 0.012, PAL.grass),
        box(0, -0.27, 0.03, 0.8, 0.24, 0.28, PAL.sandstone),
        roof(0, -0.27, 0.31, 0.84, 0.28, 0.1, 0x55648a, "x"),
        box(-0.3, 0.12, 0.03, 0.2, 0.5, 0.22, PAL.sandstone),
        box(0.3, 0.12, 0.03, 0.2, 0.5, 0.22, PAL.sandstone),
        cyl(0.12, -0.27, 0.41, 0.12, 0.12, 0xe8dcc4),
        ball(0.12, -0.27, 0.53, 0.12, PAL.indigo),
        cyl(-0.24, -0.27, 0.41, 0.06, 0.4, 0x55648a, 0),
      ];
    case "station":
      return [
        box(0, -0.24, 0, 0.98, 0.34, 0.03, 0x5e5853),
        box(0, 0, 0, 0.92, 0.16, 0.07, PAL.concrete),
        box(0, 0.26, 0, 0.6, 0.32, 0.2, PAL.cream),
        roof(0, 0.26, 0.2, 0.66, 0.36, 0.1, PAL.terracotta, "x"),
        box(-0.2, -0.24, 0.05, 0.36, 0.1, 0.09, 0xeadcc0),
        box(0, -0.22, 0.2, 0.95, 0.46, 0.04, 0x5fa8a0),
        box(0.4, 0.36, 0, 0.02, 0.02, 0.28, PAL.iron),
        box(0.4, 0.36, 0.26, 0.14, 0.03, 0.07, PAL.cyan, true),
      ];
    case "commercial": {
      const out: Prim[] = [
        box(0, 0, 0, 0.88, 0.82, 0.03, PAL.concreteDark),
        box(0, -0.02, 0.03, 0.78, 0.62, 0.16, 0xcab79a),
        box(0, 0.292, 0.04, 0.7, 0.01, 0.1, 0xffb347, true),
        box(0, -0.06, 0.19, 0.62, 0.46, 0.22, PAL.glass),
        box(0, -0.1, 0.41, 0.46, 0.34, 0.24, PAL.glass),
      ];
      if (upgraded) out.push(box(0, -0.14, 0.65, 0.36, 0.26, 0.24, PAL.glass));
      return out;
    }
  }
}

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------

interface Face {
  pts: V3[];
  color: number;
  alpha: number;
  glow: boolean;
}

interface Car2D {
  from: number;
  to: number;
  t: number;
  speed: number;
  color: number;
}

interface Pose {
  azimuth: number;
  zoom: number;
  tx: number;
  tz: number;
}

export class CityRenderer2D implements CityRendererHandle {
  static async create(options: CityRendererOptions): Promise<CityRenderer2D> {
    const width = Math.max(1, options.container.clientWidth);
    const height = Math.max(1, options.container.clientHeight);
    const base = {
      background: BACKGROUND,
      antialias: true,
      autoDensity: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      width,
      height,
    };
    let lastError: unknown = null;
    // WebGL first (fast), then the Canvas 2D renderer when WebGL is missing or broken
    for (const preference of ["webgl", "canvas"] as const) {
      const app = new Application();
      try {
        await app.init({ ...base, preference });
        return new CityRenderer2D(app, options);
      } catch (err) {
        lastError = err;
        try {
          if (app.renderer) app.destroy({ removeView: true }, { children: true });
        } catch {
          // ignore
        }
      }
    }
    throw lastError instanceof Error ? lastError : new Error("No 2D renderer available");
  }

  private readonly app: Application;
  private readonly container: HTMLElement;
  private readonly callbacks: CityRendererCallbacks;
  private readonly canvas: HTMLCanvasElement;
  private readonly backdrop = new Graphics();
  private backdropGradient: FillGradient | null = null;
  private readonly scene = new Container();
  private readonly boardG = new Graphics();
  private readonly overlayG = new Graphics();
  private readonly carG = new Graphics();
  private readonly buildingG = new Graphics();
  private readonly ghostG = new Graphics();
  private readonly fxG = new Graphics();
  private readonly resizeObserver: ResizeObserver;

  private state: GameState | null = null;
  private overlay: HighlightOverlay = EMPTY_OVERLAY;
  private reducedMotion: boolean;
  private simSpeed = 1;
  private destroyed = false;
  private time = 0;
  private animTime = 0;

  private readonly cur: Pose;
  private readonly goal: Pose;
  private drawnAzimuth = Number.NaN;
  private staticDirty = true;
  private buildingsDirty = true;
  private overlayDirty = true;

  private readonly pops = new Map<number, number>();
  private knownBuildings = new Set<number>();
  private seed: number | null = null;
  private pulseT = -1;
  private pulseOrigin: Coord = { x: 5, y: 5 };

  private cars: Car2D[] = [];
  private roadGraph = new Map<number, number[]>();
  private roadSig = "";

  private readonly pointers = new Map<number, { x: number; y: number; sx: number; sy: number; button: number; type: string }>();
  private dragging = false;
  private pinchDist = 0;
  private pinchMid = { x: 0, y: 0 };
  private hovered: Coord | null = null;
  private lastPointer: { x: number; y: number } | null = null;

  private constructor(app: Application, options: CityRendererOptions) {
    this.app = app;
    this.container = options.container;
    this.callbacks = options.callbacks ?? {};
    this.reducedMotion = options.reducedMotion ?? false;
    this.canvas = app.canvas;
    const canvas = this.canvas;
    canvas.style.display = "block";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.touchAction = "none";
    canvas.style.cursor = "grab";
    canvas.setAttribute("aria-label", "Loop City map (2D)");
    this.container.appendChild(canvas);

    app.stage.addChild(this.backdrop, this.scene);
    this.scene.addChild(this.boardG, this.overlayG, this.carG, this.buildingG, this.ghostG, this.fxG);

    const fit = this.fitZoom(Math.PI / 4);
    this.cur = { azimuth: Math.PI / 4, zoom: fit, tx: 0, tz: 0.3 };
    this.goal = { ...this.cur };
    this.drawBackdrop(0);

    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointercancel", this.onPointerCancel);
    canvas.addEventListener("pointerleave", this.onPointerLeave);
    canvas.addEventListener("wheel", this.onWheel, { passive: false });
    canvas.addEventListener("contextmenu", this.onContextMenu);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.container);
    app.ticker.add(this.tick);
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  getRenderMode(): RenderMode {
    return "2d-fallback";
  }

  updateState(state: GameState): void {
    if (this.destroyed) return;
    const newRun = this.seed !== state.seed;
    const initial = newRun || this.state === null;
    if (newRun) {
      this.seed = state.seed;
      this.knownBuildings.clear();
      this.pops.clear();
    }
    const ids = new Set<number>();
    for (const t of state.map.tiles) {
      if (!t.building) continue;
      ids.add(t.building.id);
      if (!initial && !this.knownBuildings.has(t.building.id) && this.motionEnabled()) this.pops.set(t.building.id, 0);
    }
    this.knownBuildings = ids;
    this.state = state;
    this.syncCars(state);
    this.drawBackdrop(clamp(state.resources.pollution / 20, 0, 1));
    this.staticDirty = true;
    this.buildingsDirty = true;
    this.overlayDirty = true;
  }

  updateOverlay(overlay: HighlightOverlay): void {
    this.overlay = overlay;
    this.overlayDirty = true;
  }

  playSettlementPulse(_report: SettlementReport): void {
    if (!this.motionEnabled()) return;
    this.pulseT = 0;
    this.pulseOrigin = this.state?.map.townHall ?? { x: 5, y: 5 };
  }

  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
    if (reduced) {
      this.pops.clear();
      this.pulseT = -1;
      this.buildingsDirty = true;
      this.overlayDirty = true;
    }
  }

  setSimulationSpeed(speed: number): void {
    this.simSpeed = Number.isFinite(speed) ? Math.max(0, speed) : 1;
  }

  resetCamera(): void {
    const az = this.cur.azimuth + wrapAngle(Math.PI / 4 - this.cur.azimuth);
    Object.assign(this.goal, { azimuth: az, zoom: this.fitZoom(Math.PI / 4), tx: 0, tz: 0.3 });
  }

  zoomIn(): void {
    this.goal.zoom = clamp(this.goal.zoom * 1.25, 0.3, 6);
  }

  zoomOut(): void {
    this.goal.zoom = clamp(this.goal.zoom / 1.25, 0.3, 6);
  }

  rotateCamera(deltaRad: number): void {
    if (Number.isFinite(deltaRad)) this.goal.azimuth += deltaRad;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.app.ticker.remove(this.tick);
    const canvas = this.canvas;
    canvas.removeEventListener("pointerdown", this.onPointerDown);
    canvas.removeEventListener("pointermove", this.onPointerMove);
    canvas.removeEventListener("pointerup", this.onPointerUp);
    canvas.removeEventListener("pointercancel", this.onPointerCancel);
    canvas.removeEventListener("pointerleave", this.onPointerLeave);
    canvas.removeEventListener("wheel", this.onWheel);
    canvas.removeEventListener("contextmenu", this.onContextMenu);
    this.resizeObserver.disconnect();
    try {
      this.backdropGradient?.destroy();
      this.app.destroy({ removeView: true }, { children: true });
    } catch {
      // ignore
    }
    if (canvas.parentElement) canvas.parentElement.removeChild(canvas);
  }

  // -------------------------------------------------------------------------
  // Projection
  // -------------------------------------------------------------------------

  /** World → scene-local pixels for the azimuth being drawn. */
  private proj(x: number, y: number, z: number): V2 {
    const a = this.drawnAzimuth;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const u = x * c - z * s;
    const v = x * s + z * c;
    return [u * S0, v * S0 * SQ - y * S0 * HY];
  }

  /** Depth key: larger = nearer the viewer (drawn later). */
  private depth(x: number, z: number): number {
    const a = this.drawnAzimuth;
    return x * Math.sin(a) + z * Math.cos(a);
  }

  private toViewer(): V3 {
    const a = this.drawnAzimuth;
    return [Math.sin(VIEW_POLAR) * Math.sin(a), Math.cos(VIEW_POLAR), Math.sin(VIEW_POLAR) * Math.cos(a)];
  }

  private placeScene(): void {
    const w = this.app.screen.width;
    const h = this.app.screen.height;
    const a = this.drawnAzimuth;
    const u = this.cur.tx * Math.cos(a) - this.cur.tz * Math.sin(a);
    const v = this.cur.tx * Math.sin(a) + this.cur.tz * Math.cos(a);
    const z = this.cur.zoom;
    this.scene.scale.set(z);
    this.scene.position.set(w / 2 - u * S0 * z, h * 0.53 - v * S0 * SQ * z);
  }

  /** Exact inverse at y = 0: pointer → board tile. */
  private pick(clientX: number, clientY: number): Coord | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || !Number.isFinite(this.drawnAzimuth)) return null;
    const gx = ((clientX - rect.left) / rect.width) * this.app.screen.width;
    const gy = ((clientY - rect.top) / rect.height) * this.app.screen.height;
    const z = this.scene.scale.x || 1;
    const lx = (gx - this.scene.position.x) / z;
    const ly = (gy - this.scene.position.y) / z;
    const u = lx / S0;
    const v = ly / (S0 * SQ);
    const a = this.drawnAzimuth;
    const c = Math.cos(a);
    const s = Math.sin(a);
    return worldToTile(c * u + s * v, -s * u + c * v);
  }

  private fitZoom(azimuth: number): number {
    const w = Math.max(1, this.app.screen.width);
    const h = Math.max(1, this.app.screen.height);
    const c = Math.cos(azimuth);
    const s = Math.sin(azimuth);
    let maxU = 0;
    let maxV = 0;
    for (const [x, z] of [
      [-7, -7],
      [7, -7],
      [7, 7],
      [-7, 7],
    ] as const) {
      maxU = Math.max(maxU, Math.abs(x * c - z * s));
      maxV = Math.max(maxV, Math.abs(x * s + z * c));
    }
    const needW = maxU * 2 * S0;
    const needH = maxV * 2 * S0 * SQ + 1.6 * S0 * HY;
    return clamp(Math.min(w / needW, h / needH) * 0.96, 0.3, 6);
  }

  // -------------------------------------------------------------------------
  // Drawing
  // -------------------------------------------------------------------------

  private drawBackdrop(pollution: number): void {
    const w = Math.max(1, this.app.screen.width);
    const h = Math.max(1, this.app.screen.height);
    const gradient = new FillGradient({
      type: "linear",
      start: { x: 0, y: 0 },
      end: { x: 0, y: 1 },
      textureSpace: "local",
      colorStops: [
        { offset: 0, color: BACKGROUND },
        { offset: 0.62, color: mixColor(0x16233a, 0x2a2a30, pollution * 0.6) },
        { offset: 1, color: mixColor(0x2e2a3c, 0x3a3430, pollution * 0.6) },
      ],
    });
    this.backdrop.clear().rect(0, 0, w, h).fill(gradient);
    this.backdropGradient?.destroy();
    this.backdropGradient = gradient;
  }

  private poly(g: Graphics, pts: V3[], color: number, alpha = 1, stroke?: { color: number; alpha: number; width: number }): void {
    const flat: number[] = [];
    for (const p of pts) {
      const q = this.proj(p[0], p[1], p[2]);
      flat.push(q[0], q[1]);
    }
    g.poly(flat).fill({ color, alpha });
    if (stroke) g.poly(flat).stroke({ color: stroke.color, alpha: stroke.alpha, width: stroke.width });
  }

  private tileQuad(x: number, y: number, inset: number, h: number): V3[] {
    const c = tileCenter(x, y);
    const r = 0.5 - inset;
    return [
      [c.x - r, h, c.z - r],
      [c.x + r, h, c.z - r],
      [c.x + r, h, c.z + r],
      [c.x - r, h, c.z + r],
    ];
  }

  /** Draws the visible faces of a convex solid, Lambert-shaded with the dusk sun. */
  private drawFaces(g: Graphics, faces: Face[]): void {
    const view = this.toViewer();
    for (const f of faces) {
      const n = newell(f.pts);
      if (!n) continue;
      if (n[0] * view[0] + n[1] * view[1] + n[2] * view[2] <= 0.001) continue;
      const lambert = Math.max(0, n[0] * LIGHT[0] + n[1] * LIGHT[1] + n[2] * LIGHT[2]);
      const k = f.glow ? 1.05 : 0.6 + 0.5 * lambert;
      this.poly(g, f.pts, shade(f.color, k), f.alpha);
    }
  }

  private tileTop(state: GameState, x: number, y: number): number {
    const t = state.map.tiles[y * state.map.width + x];
    return t?.terrain === "waterfront" ? WATER_Y : 0;
  }

  private drawBoard(state: GameState): void {
    const g = this.boardG.clear();
    const coast = state.map.coast;
    const m = {
      n: coast === "north" ? 1.5 : 0.32,
      s: coast === "south" ? 1.5 : 0.32,
      e: coast === "east" ? 1.5 : 0.32,
      w: coast === "west" ? 1.5 : 0.32,
    };
    const x0 = -BOARD_HALF - m.w;
    const x1 = BOARD_HALF + m.e;
    const z0 = -BOARD_HALF - m.n;
    const z1 = BOARD_HALF + m.s;
    const top = -0.14;
    const bot = -0.95;
    const inset = 0.3;
    // skirt (frustum) + top slab
    const T: V3[] = [
      [x0, top, z0],
      [x1, top, z0],
      [x1, top, z1],
      [x0, top, z1],
    ];
    const B: V3[] = [
      [x0 + inset, bot, z0 + inset],
      [x1 - inset, bot, z0 + inset],
      [x1 - inset, bot, z1 - inset],
      [x0 + inset, bot, z1 - inset],
    ];
    const faces: Face[] = [];
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      faces.push({ pts: orientOut([T[i]!, T[j]!, B[j]!, B[i]!], [0, -0.5, 0]), color: PAL.walnut, alpha: 1, glow: false });
    }
    this.drawFaces(g, faces);
    this.poly(g, T, PAL.boardTop);
    // brass bevel line
    this.poly(g, T, PAL.boardTop, 0, { color: PAL.brass, alpha: 0.9, width: 1.5 });
    // sea strip
    const sea: V3[] =
      coast === "south"
        ? [[x0, WATER_Y, BOARD_HALF], [x1, WATER_Y, BOARD_HALF], [x1, WATER_Y, z1], [x0, WATER_Y, z1]]
        : coast === "north"
          ? [[x0, WATER_Y, z0], [x1, WATER_Y, z0], [x1, WATER_Y, -BOARD_HALF], [x0, WATER_Y, -BOARD_HALF]]
          : coast === "east"
            ? [[BOARD_HALF, WATER_Y, z0], [x1, WATER_Y, z0], [x1, WATER_Y, z1], [BOARD_HALF, WATER_Y, z1]]
            : [[x0, WATER_Y, z0], [-BOARD_HALF, WATER_Y, z0], [-BOARD_HALF, WATER_Y, z1], [x0, WATER_Y, z1]];
    this.poly(g, sea, shade(PAL.water, 0.95));

    // tiles
    for (const t of state.map.tiles) {
      if (t.terrain === "waterfront") {
        this.poly(g, this.tileQuad(t.x, t.y, 0, WATER_Y), shade(PAL.water, 0.95 + tileHash(t.x, t.y) * 0.1));
        // quay lips toward land
        for (const [dx, dy] of [
          [0, -1],
          [0, 1],
          [1, 0],
          [-1, 0],
        ] as const) {
          const n = this.tileAt(state, t.x + dx, t.y + dy);
          if (!n || n.terrain === "waterfront") continue;
          const c = tileCenter(t.x, t.y);
          const ex = c.x + dx * 0.455;
          const ez = c.z + dy * 0.455;
          const hw = dx === 0 ? 0.5 : 0.045;
          const hd = dx === 0 ? 0.045 : 0.5;
          this.drawFaces(g, boxFaces(ex, ez, WATER_Y - 0.02, hw * 2, hd * 2, 0.1, PAL.quay));
        }
        continue;
      }
      const h = tileHash(t.x, t.y);
      const col =
        t.terrain === "ore"
          ? PAL.oreGround[(t.x + t.y) % 2]!
          : PAL.plains[((t.x + t.y) % 2) * 2 + (h < 0.5 ? 0 : 1)]!;
      this.poly(g, this.tileQuad(t.x, t.y, 0.0225, 0), shade(col, 1.02));
      if (t.terrain === "ore" && !t.building) {
        const c = tileCenter(t.x, t.y);
        const remaining = t.oreRemaining ?? 24;
        const spent = remaining <= 0;
        const k = spent ? 0.35 : 0.45 + 0.55 * clamp(remaining / 24, 0, 1);
        for (const [ox, oz, hh] of [
          [0.05, -0.02, 0.22],
          [-0.04, 0.08, 0.15],
          [0.14, 0.12, 0.12],
        ] as const) {
          const color = spent ? PAL.oreSpent : PAL.oreBronze;
          this.drawFaces(g, prismFaces(ngon(c.x + ox, c.z + oz, 0.04, 4, 0.4), ngon(c.x + ox, c.z + oz, 0, 4, 0.4), 0, hh * k, color));
        }
      }
    }

    // roads
    for (const t of state.map.tiles) {
      if (!t.hasRoad) continue;
      const c = tileCenter(t.x, t.y);
      const y = t.terrain === "waterfront" ? -0.02 : 0.02;
      const conn = {
        n: this.isRoadLike(state, t.x, t.y - 1),
        s: this.isRoadLike(state, t.x, t.y + 1),
        e: this.isRoadLike(state, t.x + 1, t.y),
        w: this.isRoadLike(state, t.x - 1, t.y),
      };
      const rx0 = conn.w ? -0.5 : -0.4775;
      const rx1 = conn.e ? 0.5 : 0.4775;
      const rz0 = conn.n ? -0.5 : -0.4775;
      const rz1 = conn.s ? 0.5 : 0.4775;
      this.poly(g, rect(c.x + rx0, c.z + rz0, c.x + rx1, c.z + rz1, y), PAL.sidewalk);
      const a = 0.25;
      this.poly(g, rect(c.x - a, c.z - a, c.x + a, c.z + a, y + 0.01), PAL.asphalt);
      if (conn.n) this.poly(g, rect(c.x - a, c.z - 0.5, c.x + a, c.z - a, y + 0.01), PAL.asphalt);
      if (conn.s) this.poly(g, rect(c.x - a, c.z + a, c.x + a, c.z + 0.5, y + 0.01), PAL.asphalt);
      if (conn.e) this.poly(g, rect(c.x + a, c.z - a, c.x + 0.5, c.z + a, y + 0.01), PAL.asphalt);
      if (conn.w) this.poly(g, rect(c.x - 0.5, c.z - a, c.x - a, c.z + a, y + 0.01), PAL.asphalt);
      if (conn.n || conn.s) this.poly(g, rect(c.x - 0.01, c.z - 0.4, c.x + 0.01, c.z + 0.4, y + 0.012), PAL.laneDash, 0.8);
      if (conn.e || conn.w) this.poly(g, rect(c.x - 0.4, c.z - 0.01, c.x + 0.4, c.z + 0.01, y + 0.012), PAL.laneDash, 0.8);
    }

    // floodwalls
    const sea2 = coastVector(state.map.coast);
    for (const t of state.map.tiles) {
      if (!t.hasFloodwall) continue;
      const c = tileCenter(t.x, t.y);
      const ex = c.x + sea2.dx * 0.43;
      const ez = c.z + sea2.dy * 0.43;
      const alongX = sea2.dx === 0;
      this.drawFaces(g, boxFaces(ex, ez, -0.1, alongX ? 1 : 0.1, alongX ? 0.1 : 1, 0.3, PAL.concrete));
    }
  }

  private isRoadLike(state: GameState, x: number, y: number): boolean {
    const t = this.tileAt(state, x, y);
    if (!t) return false;
    return t.hasRoad || (state.map.townHall.x === x && state.map.townHall.y === y);
  }

  private tileAt(state: GameState, x: number, y: number): Tile | null {
    if (x < 0 || y < 0 || x >= state.map.width || y >= state.map.height) return null;
    return state.map.tiles[y * state.map.width + x] ?? null;
  }

  private facing(state: GameState, t: Tile, defId: BuildingDefId): number {
    if (defId === "port") {
      const sea = coastVector(state.map.coast);
      return Math.atan2(sea.dx, sea.dy);
    }
    for (const [dx, dy] of [
      [0, 1],
      [1, 0],
      [0, -1],
      [-1, 0],
    ] as const) {
      if (this.isRoadLike(state, t.x + dx, t.y + dy)) return Math.atan2(dx, dy);
    }
    return 0;
  }

  /** Faces for a building at a tile (rotation + pop scale applied), sorted far → near. */
  private buildingFaces(
    defId: BuildingDefId,
    upgraded: boolean,
    cx: number,
    cz: number,
    rot: number,
    scale: number,
    mode: "normal" | "dim" | "ghost-valid" | "ghost-invalid",
  ): Face[][] {
    const prims = buildingPrims(defId, upgraded);
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    const tf = (x: number, y: number, z: number): V3 => [cx + (x * c + z * s) * scale, y * scale, cz + (-x * s + z * c) * scale];
    const ghost = mode === "ghost-valid" || mode === "ghost-invalid";
    const tint = (col: number, glow: boolean): { color: number; alpha: number; glow: boolean } => {
      if (ghost) return { color: mode === "ghost-valid" ? GHOST_VALID : GHOST_INVALID, alpha: 0.5, glow: false };
      if (mode === "dim") return { color: glow ? 0x2a3340 : dimColor(col), alpha: 1, glow: false };
      return { color: col, alpha: 1, glow };
    };
    const groups: { depth: number; y: number; faces: Face[] }[] = [];
    for (const p of prims) {
      let faces: Face[] = [];
      let px = 0;
      let pz = 0;
      let py = 0;
      if (p.k === "box" || p.k === "roof") {
        const hw = p.w / 2;
        const hd = p.d / 2;
        const bottom: V3[] = [
          tf(p.x - hw, p.y0, p.z - hd),
          tf(p.x + hw, p.y0, p.z - hd),
          tf(p.x + hw, p.y0, p.z + hd),
          tf(p.x - hw, p.y0, p.z + hd),
        ];
        let tw = hw;
        let td = hd;
        if (p.k === "roof") {
          if (p.ridge === "x") td = 0;
          else if (p.ridge === "z") tw = 0;
          else {
            tw = 0;
            td = 0;
          }
        }
        const yt = p.y0 + p.h;
        const top: V3[] = [
          tf(p.x - tw, yt, p.z - td),
          tf(p.x + tw, yt, p.z - td),
          tf(p.x + tw, yt, p.z + td),
          tf(p.x - tw, yt, p.z + td),
        ];
        const t = tint(p.c, p.k === "box" && !!p.glow);
        faces = solidFaces(bottom, top, t.color, t.alpha, t.glow);
        px = p.x;
        pz = p.z;
        py = p.y0;
      } else if (p.k === "cyl") {
        const n = 10;
        const bottom: V3[] = [];
        const top: V3[] = [];
        const tr = p.r * (p.top ?? 1);
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2;
          bottom.push(tf(p.x + Math.cos(a) * p.r, p.y0, p.z + Math.sin(a) * p.r));
          top.push(tf(p.x + Math.cos(a) * tr, p.y0 + p.h, p.z + Math.sin(a) * tr));
        }
        const t = tint(p.c, !!p.glow);
        faces = solidFaces(bottom, top, t.color, t.alpha, t.glow);
        px = p.x;
        pz = p.z;
        py = p.y0;
      } else {
        // ball: low-poly bipyramid
        const n = 8;
        const ring: V3[] = [];
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2;
          ring.push(tf(p.x + Math.cos(a) * p.r, p.y, p.z + Math.sin(a) * p.r));
        }
        const up = tf(p.x, p.y + p.r, p.z);
        const dn = tf(p.x, p.y - p.r, p.z);
        const t = tint(p.c, !!p.glow);
        const centre = tf(p.x, p.y, p.z);
        for (let i = 0; i < n; i++) {
          const a = ring[i]!;
          const b = ring[(i + 1) % n]!;
          faces.push({ pts: orientOut([a, b, up], centre), color: t.color, alpha: t.alpha, glow: t.glow });
          faces.push({ pts: orientOut([a, b, dn], centre), color: t.color, alpha: t.alpha, glow: t.glow });
        }
        px = p.x;
        pz = p.z;
        py = p.y - p.r;
      }
      const w = tf(px, 0, pz);
      groups.push({ depth: this.depth(w[0], w[2]), y: py, faces });
    }
    groups.sort((a, b) => a.y - b.y || a.depth - b.depth);
    return groups.map((g2) => g2.faces);
  }

  private drawBuildings(state: GameState): void {
    const g = this.buildingG.clear();
    const fx = this.fxG.clear();
    const list = state.map.tiles
      .filter((t) => t.building)
      .map((t) => ({ t, c: tileCenter(t.x, t.y) }))
      .sort((a, b) => this.depth(a.c.x, a.c.z) - this.depth(b.c.x, b.c.z));
    for (const { t, c } of list) {
      const b = t.building!;
      const status = buildingStatusKey(b);
      const pop = this.pops.get(b.id);
      const scale = pop === undefined ? 1 : 1 - 0.85 * Math.exp(-6.5 * pop) * Math.cos(9 * pop);
      const mode = status.severity === "ok" ? "normal" : "dim";
      for (const faces of this.buildingFaces(b.defId, b.upgraded, c.x, c.z, this.facing(state, t, b.defId), scale, mode)) {
        this.drawFaces(g, faces);
      }
      if (status.severity !== "ok") {
        const bob = this.motionEnabled() ? Math.sin(this.animTime * 2.4 + tileHash(t.x, t.y, 4) * 6) * 0.04 : 0;
        const [bx, by] = this.proj(c.x, 1.05 + bob, c.z);
        const r = 7;
        fx.circle(bx, by, r * 1.8).fill({ color: status.color, alpha: 0.18 });
        fx.poly([bx, by - r * 1.3, bx + r, by, bx, by + r * 1.3, bx - r, by]).fill({ color: status.color });
        fx.poly([bx, by - r * 1.3, bx + r, by, bx, by + r * 1.3, bx - r, by]).stroke({ color: 0xffffff, alpha: 0.6, width: 1 });
      }
    }
  }

  private drawOverlay(state: GameState | null): void {
    const g = this.overlayG.clear();
    const o = this.overlay;
    const pulse = this.reducedMotion ? 1 : 0.5 + 0.5 * Math.sin(this.time * 4.2);
    const top = (c: Coord): number => (state ? this.tileTop(state, c.x, c.y) + 0.01 : 0.01);
    for (const c of o.validTargets ?? []) {
      this.poly(g, this.tileQuad(c.x, c.y, 0.04, top(c)), 0x34d399, 0.22, { color: 0x5eead4, alpha: 0.9, width: 1.5 });
    }
    for (const c of o.adjacentHighlight ?? []) {
      this.poly(g, this.tileQuad(c.x, c.y, 0.06, top(c)), 0x38bdf8, 0.16, { color: 0x7dd3fc, alpha: 0.75, width: 1.2 });
    }
    if (state) {
      const f = this.reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin(this.time * 3.1);
      const col = mixColor(0x22d3ee, 0xfbbf24, f);
      for (const ev of state.events.active) {
        if (ev.type !== "flood") continue;
        for (const c of ev.tiles) this.poly(g, this.tileQuad(c.x, c.y, 0.01, top(c)), col, 0.14 + 0.12 * f, { color: col, alpha: 0.9, width: 2 });
      }
    }
    if (o.hoveredTile) this.poly(g, this.tileQuad(o.hoveredTile.x, o.hoveredTile.y, 0, top(o.hoveredTile) + 0.01), 0xffd166, 0.12, { color: 0xffd166, alpha: 1, width: 2.5 });
    if (o.selectedTile) {
      this.poly(g, this.tileQuad(o.selectedTile.x, o.selectedTile.y, -0.03, top(o.selectedTile) + 0.012), 0xffb347, 0.1 + 0.1 * pulse, {
        color: 0xffb347,
        alpha: 0.55 + 0.45 * pulse,
        width: 3,
      });
    }
    // settlement pulse ring
    if (this.pulseT >= 0) {
      const c = tileCenter(this.pulseOrigin.x, this.pulseOrigin.y);
      const r = 0.6 + this.pulseT * 9.5;
      const pts: number[] = [];
      for (let i = 0; i < 48; i++) {
        const a = (i / 48) * Math.PI * 2;
        const p = this.proj(c.x + Math.cos(a) * r, 0.05, c.z + Math.sin(a) * r);
        pts.push(p[0], p[1]);
      }
      g.poly(pts).stroke({ color: 0xffd27a, alpha: 0.85 * (1 - this.pulseT) ** 1.4, width: 3 });
    }
  }

  private drawGhost(state: GameState | null): void {
    const g = this.ghostG.clear();
    const o = this.overlay;
    const at = o.ghostBuilding ?? o.ghostRoad ?? o.ghostFloodwall ?? null;
    if (!at || at.x < 0 || at.y < 0 || at.x >= BOARD_SIZE || at.y >= BOARD_SIZE) return;
    const valid = at.valid;
    const color = valid ? GHOST_VALID : GHOST_INVALID;
    const c = tileCenter(at.x, at.y);
    const base = state ? this.tileTop(state, at.x, at.y) : 0;
    this.poly(g, this.tileQuad(at.x, at.y, 0.02, base + 0.015), color, 0.25, { color, alpha: 0.9, width: 2 });
    if (o.ghostBuilding) {
      const tile = state ? this.tileAt(state, at.x, at.y) : null;
      const rot = state && tile ? this.facing(state, tile, o.ghostBuilding.defId) : 0;
      for (const faces of this.buildingFaces(o.ghostBuilding.defId, Boolean(o.ghostBuilding.upgraded), c.x, c.z, rot, 1, valid ? "ghost-valid" : "ghost-invalid")) {
        this.drawFaces(g, faces);
      }
    } else if (o.ghostRoad) {
      this.poly(g, rect(c.x - 0.25, c.z - 0.25, c.x + 0.25, c.z + 0.25, base + 0.03), color, 0.55);
    } else if (o.ghostFloodwall && state) {
      const sea = coastVector(state.map.coast);
      const alongX = sea.dx === 0;
      const faces = boxFaces(c.x + sea.dx * 0.43, c.z + sea.dy * 0.43, -0.1, alongX ? 1 : 0.1, alongX ? 0.1 : 1, 0.3, color);
      for (const f of faces) f.alpha = 0.55;
      this.drawFaces(g, faces);
    }
  }

  // -------------------------------------------------------------------------
  // Cars
  // -------------------------------------------------------------------------

  private syncCars(state: GameState): void {
    const graph = new Map<number, number[]>();
    const keys: number[] = [];
    for (const t of state.map.tiles) {
      if (!t.hasRoad) continue;
      const nbrs: number[] = [];
      for (const [dx, dy] of [
        [0, -1],
        [0, 1],
        [1, 0],
        [-1, 0],
      ] as const) {
        const n = this.tileAt(state, t.x + dx, t.y + dy);
        if (n?.hasRoad) nbrs.push(n.y * BOARD_SIZE + n.x);
      }
      if (nbrs.length > 0) {
        graph.set(t.y * BOARD_SIZE + t.x, nbrs);
        keys.push(t.y * BOARD_SIZE + t.x);
      }
    }
    const sig = keys.join(",");
    if (sig !== this.roadSig) {
      this.roadSig = sig;
      this.roadGraph = graph;
      this.cars = [];
    }
    const target = graph.size >= 2 ? carCountFor(state, graph.size) : 0;
    while (this.cars.length > target) this.cars.pop();
    while (this.cars.length < target && keys.length > 0) {
      const from = keys[Math.floor(Math.random() * keys.length)]!;
      const nbrs = graph.get(from)!;
      this.cars.push({
        from,
        to: nbrs[Math.floor(Math.random() * nbrs.length)]!,
        t: Math.random(),
        speed: 0.75 + Math.random() * 0.5,
        color: CAR_COLORS[this.cars.length % CAR_COLORS.length]!,
      });
    }
  }

  private drawCars(dt: number): void {
    const g = this.carG.clear();
    for (const car of this.cars) {
      car.t += dt * car.speed;
      while (car.t >= 1) {
        car.t -= 1;
        const nbrs = this.roadGraph.get(car.to) ?? [];
        const options = nbrs.length > 1 ? nbrs.filter((n) => n !== car.from) : nbrs;
        if (options.length === 0) {
          [car.from, car.to] = [car.to, car.from];
          continue;
        }
        car.from = car.to;
        car.to = options[Math.floor(Math.random() * options.length)]!;
      }
      const ax = (car.from % BOARD_SIZE) - BOARD_HALF + 0.5;
      const az = Math.floor(car.from / BOARD_SIZE) - BOARD_HALF + 0.5;
      const bx = (car.to % BOARD_SIZE) - BOARD_HALF + 0.5;
      const bz = Math.floor(car.to / BOARD_SIZE) - BOARD_HALF + 0.5;
      const dx = bx - ax;
      const dz = bz - az;
      const x = ax + dx * car.t + dz * 0.11;
      const z = az + dz * car.t - dx * 0.11;
      const [px, py] = this.proj(x, 0.06, z);
      g.circle(px, py, 2.6).fill({ color: car.color });
    }
  }

  // -------------------------------------------------------------------------
  // Loop
  // -------------------------------------------------------------------------

  private motionEnabled(): boolean {
    return !this.reducedMotion && this.simSpeed > 0;
  }

  private readonly tick = (ticker: Ticker): void => {
    if (this.destroyed) return;
    const dt = Math.min(0.1, ticker.deltaMS / 1000);
    this.time += dt;
    const motion = this.motionEnabled();
    const simDt = motion ? dt * this.simSpeed : 0;
    this.animTime += simDt;

    // camera smoothing (rotation forces a redraw; pan/zoom only move the scene container)
    const k = this.reducedMotion ? 1 : 1 - Math.exp(-dt * 11);
    const g = this.goal;
    const c = this.cur;
    g.tx = clamp(g.tx, -BOARD_HALF, BOARD_HALF);
    g.tz = clamp(g.tz, -BOARD_HALF, BOARD_HALF);
    c.azimuth += (g.azimuth - c.azimuth) * k;
    c.zoom += (g.zoom - c.zoom) * k;
    c.tx += (g.tx - c.tx) * k;
    c.tz += (g.tz - c.tz) * k;
    if (Math.abs(g.azimuth - c.azimuth) < 1e-4) c.azimuth = g.azimuth;
    const rotated = Math.abs(c.azimuth - this.drawnAzimuth) > 1e-4 || !Number.isFinite(this.drawnAzimuth);
    if (rotated) {
      this.drawnAzimuth = c.azimuth;
      this.staticDirty = true;
      this.buildingsDirty = true;
      this.overlayDirty = true;
    }
    this.placeScene();

    // animation state
    if (this.pops.size > 0) {
      for (const [id, p] of this.pops) {
        const n = motion ? p + dt / 0.6 : 1;
        if (n >= 1) this.pops.delete(id);
        else this.pops.set(id, n);
      }
      this.buildingsDirty = true;
    }
    if (this.pulseT >= 0) {
      this.pulseT += dt / 1.6;
      if (this.pulseT >= 1 || !motion) this.pulseT = -1;
      this.overlayDirty = true;
    }
    const st = this.state;
    if (st) {
      const hasBeacons = motion && st.map.tiles.some((t) => t.building && buildingStatusKey(t.building).severity !== "ok");
      if (hasBeacons) this.buildingsDirty = true;
      if (!this.reducedMotion && (this.overlay.selectedTile || st.events.active.some((e) => e.type === "flood"))) this.overlayDirty = true;
      if (this.staticDirty) this.drawBoard(st);
      if (this.buildingsDirty) this.drawBuildings(st);
      this.drawCars(simDt);
    }
    if (this.overlayDirty) {
      this.drawOverlay(st);
      this.drawGhost(st);
    }
    this.staticDirty = false;
    this.buildingsDirty = false;
    this.overlayDirty = false;
    if (rotated && this.lastPointer && this.pointers.size === 0) this.updateHover(this.lastPointer.x, this.lastPointer.y);
  };

  private resize(): void {
    if (this.destroyed) return;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    if (w === this.app.screen.width && h === this.app.screen.height) return;
    this.app.renderer.resize(w, h);
    this.drawBackdrop(this.state ? clamp(this.state.resources.pollution / 20, 0, 1) : 0);
  }

  // -------------------------------------------------------------------------
  // Input
  // -------------------------------------------------------------------------

  private updateHover(clientX: number, clientY: number): void {
    const coord = this.pick(clientX, clientY);
    if (sameCoord(coord, this.hovered)) return;
    this.hovered = coord;
    this.callbacks.onTileHover?.(coord);
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // synthetic or already-released pointer: capture is a nicety, not a requirement
    }
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, button: e.button, type: e.pointerType });
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      this.pinchDist = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      this.pinchMid = { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 };
      this.dragging = true;
    } else this.dragging = false;
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    this.lastPointer = { x: e.clientX, y: e.clientY };
    const p = this.pointers.get(e.pointerId);
    if (!p) {
      if (e.pointerType === "mouse" || e.pointerType === "pen") this.updateHover(e.clientX, e.clientY);
      return;
    }
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    if (this.pointers.size >= 2) {
      const [a, b] = [...this.pointers.values()];
      const dist = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      const mid = { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 };
      if (this.pinchDist > 0 && dist > 0) this.goal.zoom = clamp(this.goal.zoom * (dist / this.pinchDist), 0.3, 6);
      this.pan(mid.x - this.pinchMid.x, mid.y - this.pinchMid.y);
      this.pinchDist = dist;
      this.pinchMid = mid;
      return;
    }
    if (!this.dragging) {
      if (Math.hypot(e.clientX - p.sx, e.clientY - p.sy) <= DRAG_THRESHOLD_PX) return;
      this.dragging = true;
      this.canvas.style.cursor = "grabbing";
      this.dragBy(p, e.clientX - p.sx, e.clientY - p.sy, e.shiftKey);
      return;
    }
    this.dragBy(p, dx, dy, e.shiftKey);
  };

  private dragBy(p: { button: number; type: string }, dx: number, dy: number, shift: boolean): void {
    // 2D: left drag pans (the natural map gesture); right/middle drag or shift rotates
    const rotate = p.type === "mouse" && (p.button === 1 || p.button === 2 || shift);
    if (rotate) this.goal.azimuth -= dx * 0.0085;
    else this.pan(dx, dy);
  }

  private pan(dx: number, dy: number): void {
    const z = this.cur.zoom || 1;
    const du = -dx / (S0 * z);
    const dv = -dy / (S0 * SQ * z);
    const a = this.cur.azimuth;
    const c = Math.cos(a);
    const s = Math.sin(a);
    this.goal.tx += c * du + s * dv;
    this.goal.tz += -s * du + c * dv;
  }

  private readonly onPointerUp = (e: PointerEvent): void => {
    const p = this.pointers.get(e.pointerId);
    this.pointers.delete(e.pointerId);
    try {
      if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (!p) return;
    const wasDrag = this.dragging;
    if (this.pointers.size === 0) {
      this.dragging = false;
      this.canvas.style.cursor = "grab";
    }
    if (wasDrag) return;
    const primary = p.type !== "mouse" || p.button === 0;
    if (primary && Math.hypot(e.clientX - p.sx, e.clientY - p.sy) <= DRAG_THRESHOLD_PX) {
      const coord = this.pick(e.clientX, e.clientY);
      if (p.type !== "mouse" && !sameCoord(coord, this.hovered)) {
        this.hovered = coord;
        this.callbacks.onTileHover?.(coord);
      }
      if (coord) this.callbacks.onTileClick?.(coord);
    }
  };

  private readonly onPointerCancel = (e: PointerEvent): void => {
    this.pointers.delete(e.pointerId);
    if (this.pointers.size === 0) {
      this.dragging = false;
      this.canvas.style.cursor = "grab";
    }
  };

  private readonly onPointerLeave = (e: PointerEvent): void => {
    if (this.pointers.has(e.pointerId)) return;
    this.lastPointer = null;
    if (this.hovered) {
      this.hovered = null;
      this.callbacks.onTileHover?.(null);
    }
  };

  private readonly onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    this.goal.zoom = clamp(this.goal.zoom * Math.exp(-clamp(e.deltaY * unit, -400, 400) * 0.0015), 0.3, 6);
  };

  private readonly onContextMenu = (e: Event): void => {
    e.preventDefault();
  };
}

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

function newell(pts: V3[]): V3 | null {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  const l = Math.hypot(nx, ny, nz);
  if (l < 1e-9) return null;
  return [nx / l, ny / l, nz / l];
}

/** Orders a face so its Newell normal points away from `interior`. */
function orientOut(pts: V3[], interior: V3): V3[] {
  const n = newell(pts);
  if (!n) return pts;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const p of pts) {
    cx += p[0];
    cy += p[1];
    cz += p[2];
  }
  cx /= pts.length;
  cy /= pts.length;
  cz /= pts.length;
  const d = n[0] * (cx - interior[0]) + n[1] * (cy - interior[1]) + n[2] * (cz - interior[2]);
  return d < 0 ? [...pts].reverse() : pts;
}

function centroid(pts: V3[]): V3 {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const p of pts) {
    x += p[0];
    y += p[1];
    z += p[2];
  }
  return [x / pts.length, y / pts.length, z / pts.length];
}

/** Side faces + top of a convex prism between a bottom and a top ring (same vertex count). */
function solidFaces(bottom: V3[], top: V3[], color: number, alpha: number, glow: boolean): Face[] {
  const n = bottom.length;
  const cb = centroid(bottom);
  const ct = centroid(top);
  const interior: V3 = [(cb[0] + ct[0]) / 2, (cb[1] + ct[1]) / 2, (cb[2] + ct[2]) / 2];
  const faces: Face[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    faces.push({ pts: orientOut([bottom[i]!, bottom[j]!, top[j]!, top[i]!], interior), color, alpha, glow });
  }
  faces.push({ pts: orientOut([...top], interior), color, alpha, glow });
  return faces;
}

function boxFaces(cx: number, cz: number, y0: number, w: number, d: number, h: number, color: number): Face[] {
  const hw = w / 2;
  const hd = d / 2;
  const bottom: V3[] = [
    [cx - hw, y0, cz - hd],
    [cx + hw, y0, cz - hd],
    [cx + hw, y0, cz + hd],
    [cx - hw, y0, cz + hd],
  ];
  const top = bottom.map((p) => [p[0], y0 + h, p[2]] as V3);
  return solidFaces(bottom, top, color, 1, false);
}

function ngon(cx: number, cz: number, r: number, n: number, rot: number): V2[] {
  const out: V2[] = [];
  for (let i = 0; i < n; i++) {
    const a = rot + (i / n) * Math.PI * 2;
    out.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r]);
  }
  return out;
}

function prismFaces(bottom: V2[], top: V2[], y0: number, y1: number, color: number): Face[] {
  return solidFaces(
    bottom.map(([x, z]) => [x, y0, z] as V3),
    top.map(([x, z]) => [x, y1, z] as V3),
    color,
    1,
    false,
  );
}

function rect(x0: number, z0: number, x1: number, z1: number, y: number): V3[] {
  return [
    [x0, y, z0],
    [x1, y, z0],
    [x1, y, z1],
    [x0, y, z1],
  ];
}
