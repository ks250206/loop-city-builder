/**
 * Loop City 3D renderer: Pixi.js 8 + `@pixi/3d`.
 *
 * A 12 × 12 tabletop diorama lit by a warm dusk sun, with an orbit/pan/zoom camera of its own
 * (so clicks and drags are told apart by a 6 px threshold) and exact tile picking: the pointer
 * ray from `View3D.screenToRay` is intersected with the board plane y = 0.
 */
import { Application, FillGradient, Graphics, RendererType } from "pixi.js";
import type { Ticker, WebGLRenderer } from "pixi.js";
import { Box, Container3D, DirectionalLight, FlatMaterial, Mesh3D, Plane, Ray, TorusGeometry, Vector3, View3D } from "@pixi/3d";
import type { BaseMaterial3D, Fog, Hemisphere } from "@pixi/3d";
import type { Coord, GameState, SettlementReport, Tile } from "../engine/types.ts";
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
import {
  CAR_COLORS,
  GHOST_INVALID,
  GHOST_VALID,
  MeshKit,
  PAL,
  PartBuilder,
  buildBoat,
  buildBuilding,
  buildCar,
  buildFloodwall,
  buildOreOutcrop,
  buildRoad,
  mixColor,
} from "./buildingMeshes.ts";
import type { PaintMode, RoadConnections } from "./buildingMeshes.ts";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const BACKGROUND = 0x0b1324;
const LAND_TOP = 0;
const SLAB_TOP = -0.14;
const WATER_TOP = -0.08;
const ORE_MAX = 24;
const FOV = 30;
const POLAR_MIN = 0.22;
const POLAR_MAX = 1.28;
const DEFAULT_AZIMUTH = Math.PI / 4;
const DEFAULT_POLAR = 0.93;
const MARGIN = 0.32;
const SEA_MARGIN = 1.5;
/** The orbit pivots on a point this far below the board plane, which centres the board on screen. */
const PIVOT_Y = -1.5;

const SKY = 0x88a4d6;
const SKY_SMOG = 0x8c8478;
const GROUND = 0x5c4a40;
const GROUND_SMOG = 0x4a4038;
const FOG_CLEAN = 0x2a3a55;
const FOG_SMOG = 0x6d6252;
const SUN = 0xffd49a;
const SUN_SMOG = 0xd9b48c;

interface CameraPose {
  azimuth: number;
  polar: number;
  distance: number;
  tx: number;
  tz: number;
}

interface TileNode {
  sig: string;
  node: Container3D;
}

interface BuildingEntry {
  id: number;
  sig: string;
  node: Container3D;
  x: number;
  y: number;
  height: number;
  beacon: Container3D | null;
  beaconPhase: number;
  pop: number; // 0..1 pop-in progress (1 = done)
  pulseDelay: number;
  pulseT: number; // < 0 idle
}

interface Car {
  node: Container3D;
  from: number;
  to: number;
  t: number;
  speed: number;
}

interface PortBoat {
  node: Container3D;
  portId: number;
  phase: number;
  ax: number; // axis along the coast
  cx: number;
  cz: number;
  span: number;
  heading: number;
}

interface Freighter {
  node: Container3D;
  t: number;
  sx: number;
  sz: number;
  dirX: number;
  dirZ: number;
  sideX: number;
  sideZ: number;
}

class MeshPool {
  private readonly items: Mesh3D[] = [];
  private used = 0;

  constructor(
    private readonly parent: Container3D,
    private readonly make: () => Mesh3D,
  ) {}

  begin(): void {
    this.used = 0;
  }

  next(): Mesh3D {
    let m = this.items[this.used];
    if (!m) {
      m = this.make();
      this.parent.addChild(m);
      this.items.push(m);
    }
    m.visible = true;
    this.used++;
    return m;
  }

  end(): void {
    for (let i = this.used; i < this.items.length; i++) this.items[i]!.visible = false;
  }

  destroy(): void {
    for (const m of this.items) m.destroy();
    this.items.length = 0;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function idxOf(x: number, y: number): number {
  return y * BOARD_SIZE + x;
}

function wrapAngle(a: number): number {
  let r = a % (Math.PI * 2);
  if (r > Math.PI) r -= Math.PI * 2;
  if (r < -Math.PI) r += Math.PI * 2;
  return r;
}

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------

export class CityRenderer3D implements CityRendererHandle {
  /** Creates the Pixi application and 3D scene; throws when 3D can't run here. */
  static async create(options: CityRendererOptions): Promise<CityRenderer3D> {
    const { container } = options;
    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    const app = new Application();
    try {
      await app.init({
        preference: "webgl",
        background: BACKGROUND,
        antialias: true,
        autoDensity: true,
        resolution: Math.min(window.devicePixelRatio || 1, 2),
        width,
        height,
        powerPreference: "high-performance",
      });
      const r = app.renderer;
      if (r.type !== RendererType.WEBGL && r.type !== RendererType.WEBGPU) {
        throw new Error(`3D needs WebGL2 or WebGPU (got renderer type ${String(r.type)})`);
      }
      if (r.type === RendererType.WEBGL) {
        const gl = r as WebGLRenderer;
        if (gl.context.webGLVersion !== 2) throw new Error("WebGL2 is unavailable on this device");
        if (gl.gl.isContextLost()) throw new Error("WebGL context was lost during start-up");
      }
      const renderer = new CityRenderer3D(app, options);
      try {
        // Compile shaders and draw once now, so a driver that can't run the 3D pipeline fails here
        renderer.app.render();
        if (r.type === RendererType.WEBGL && (r as WebGLRenderer).gl.isContextLost()) {
          throw new Error("WebGL context lost while compiling the 3D scene");
        }
      } catch (err) {
        renderer.destroy();
        throw err;
      }
      return renderer;
    } catch (err) {
      try {
        if (app.renderer) app.destroy({ removeView: true }, { children: true });
      } catch {
        // already torn down
      }
      throw err;
    }
  }

  readonly app: Application;
  private readonly container: HTMLElement;
  private readonly callbacks: CityRendererCallbacks;
  private readonly canvas: HTMLCanvasElement;
  private readonly view: View3D;
  private readonly kit = new MeshKit();
  private readonly backdrop: Graphics;
  private backdropGradient: FillGradient | null = null;

  // scene graph
  private readonly world: Container3D;
  private readonly boardLayer: Container3D;
  private readonly terrainLayer: Container3D;
  private readonly roadLayer: Container3D;
  private readonly wallLayer: Container3D;
  private readonly buildingLayer: Container3D;
  private readonly overlayLayer: Container3D;
  private readonly ghostLayer: Container3D;
  private readonly fxLayer: Container3D;
  private readonly vehicleLayer: Container3D;

  // lighting & atmosphere
  private readonly sun: DirectionalLight;
  private readonly fill: DirectionalLight;
  private readonly hemisphere: Hemisphere = { skyColor: SKY, groundColor: GROUND, intensity: 0.8 };
  private readonly fog: Fog = { type: "exp2", color: FOG_CLEAN, density: 0.005 };
  private pollutionLevel = 0;

  // state
  private state: GameState | null = null;
  private overlay: HighlightOverlay = EMPTY_OVERLAY;
  private reducedMotion: boolean;
  private simSpeed = 1;
  private time = 0;
  private animTime = 0;
  private destroyed = false;
  private seed: number | null = null;
  private boardSig = "";
  private readonly terrainTiles = new Map<number, TileNode>();
  private readonly roadTiles = new Map<number, TileNode>();
  private readonly wallTiles = new Map<number, TileNode>();
  private readonly buildings = new Map<number, BuildingEntry>();

  // overlay visuals
  private readonly ownedMaterials: BaseMaterial3D[] = [];
  private readonly selectedMat: FlatMaterial;
  private readonly floodMat: FlatMaterial;
  private readonly floodPadMat: FlatMaterial;
  private readonly hoverMat: FlatMaterial;
  private readonly pulseMat: FlatMaterial;
  private readonly glintMats: FlatMaterial[];
  private readonly validPadPool: MeshPool;
  private readonly validFramePool: MeshPool;
  private readonly adjacentPadPool: MeshPool;
  private readonly adjacentFramePool: MeshPool;
  private readonly floodPadPool: MeshPool;
  private readonly floodFramePool: MeshPool;
  private readonly hoverFrame: Mesh3D;
  private readonly selectedFrame: Mesh3D;
  private readonly selectedBrackets: Mesh3D;
  private readonly ghostPad: Mesh3D;
  private ghostNode: Container3D | null = null;
  private ghostSig = "";
  private readonly glints: { mesh: Mesh3D }[] = [];
  private floodTiles: Coord[] = [];

  // effects
  private readonly pulseTorus = new TorusGeometry({ radius: 1, tube: 0.018, radialSegments: 4, tubularSegments: 96 });
  private pulseRing: Mesh3D | null = null;
  private pulseT = -1;
  private readonly cars: Car[] = [];
  private roadGraph = new Map<number, number[]>();
  private roadGraphSig = "";
  private readonly boats: PortBoat[] = [];
  private readonly freighters: Freighter[] = [];

  // camera
  private readonly cur: CameraPose;
  private readonly goal: CameraPose;
  private fitDistance = 22;
  private userZoomed = false;
  private cameraDirty = true;

  // input
  private readonly pointers = new Map<number, { x: number; y: number; sx: number; sy: number; button: number; type: string }>();
  private dragging = false;
  private pinchDist = 0;
  private pinchMid = { x: 0, y: 0 };
  private lastPointer: { x: number; y: number } | null = null;
  private hovered: Coord | null = null;
  private readonly ray = new Ray();
  private readonly hit = new Vector3();
  private readonly groundPlane = new Plane(new Vector3(0, 1, 0), 0);
  private readonly resizeObserver: ResizeObserver;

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
    canvas.setAttribute("aria-label", "Loop City 3D map");
    this.container.appendChild(canvas);

    // 2D backdrop: twilight gradient with a faint warm afterglow near the horizon
    this.backdrop = new Graphics();
    app.stage.addChild(this.backdrop);
    this.drawBackdrop();

    const w = app.screen.width;
    const h = app.screen.height;
    this.view = new View3D({
      autoResize: false,
      width: w,
      height: h,
      shadowQuality: "high",
      shadowFilter: "pcf",
      environment: this.hemisphere,
      toneMapping: "none",
      fog: this.fog,
    });
    app.stage.addChild(this.view);

    const camera = this.view.camera;
    camera.fov = FOV;
    camera.near = 0.5;
    camera.far = 260;

    this.world = new Container3D({ label: "world", parent: this.view.root });
    this.boardLayer = new Container3D({ label: "board", parent: this.world });
    this.terrainLayer = new Container3D({ label: "terrain", parent: this.world });
    this.roadLayer = new Container3D({ label: "roads", parent: this.world });
    this.wallLayer = new Container3D({ label: "floodwalls", parent: this.world });
    this.buildingLayer = new Container3D({ label: "buildings", parent: this.world });
    this.vehicleLayer = new Container3D({ label: "vehicles", parent: this.world });
    this.fxLayer = new Container3D({ label: "fx", parent: this.world });
    this.overlayLayer = new Container3D({ label: "overlay", parent: this.world });
    this.ghostLayer = new Container3D({ label: "ghost", parent: this.world });

    // Warm low dusk sun with a fixed shadow box around the board, plus a cool rim fill.
    this.sun = new DirectionalLight({
      color: SUN,
      intensity: 3.3,
      castShadow: true,
      shadow: { bounds: Box.fromCenterSize({ x: 0, y: 0.6, z: 0 }, { x: 17, y: 3.4, z: 17 }), bias: 0.0015, normalBias: 0.02 },
      position: { x: -9, y: 9.5, z: 6 },
      parent: this.view.root,
    });
    this.sun.lookAt({ x: 0, y: 0, z: 0 });
    this.fill = new DirectionalLight({ color: 0x9ab8ff, intensity: 0.55, position: { x: 8, y: 5, z: -7 }, parent: this.view.root });
    this.fill.lookAt({ x: 0, y: 0, z: 0 });

    // overlay materials (owned: animated per frame)
    const own = <T extends BaseMaterial3D>(m: T): T => {
      this.ownedMaterials.push(m);
      return m;
    };
    this.selectedMat = own(new FlatMaterial({ baseColor: 0xffb347, alphaMode: "blend", alpha: 0.95, fog: false }));
    this.hoverMat = own(new FlatMaterial({ baseColor: 0xffd166, alphaMode: "blend", alpha: 0.95, fog: false }));
    this.floodMat = own(new FlatMaterial({ baseColor: 0x22d3ee, alphaMode: "blend", alpha: 0.9, fog: false }));
    this.floodPadMat = own(new FlatMaterial({ baseColor: 0x22d3ee, alphaMode: "blend", alpha: 0.18, fog: false }));
    this.pulseMat = own(new FlatMaterial({ baseColor: 0xffd27a, alphaMode: "blend", alpha: 0.8, fog: false }));
    this.glintMats = [0, 1, 2].map(() => own(new FlatMaterial({ baseColor: 0xbff4ee, alphaMode: "blend", alpha: 0.14, fog: false })));

    const overlayMesh = (geometry: "pad" | "frame" | "frameThin" | "brackets", material: BaseMaterial3D): Mesh3D =>
      new Mesh3D({
        geometry: this.kit[geometry],
        material,
        castShadow: false,
        receiveShadow: false,
      });
    this.validPadPool = new MeshPool(this.overlayLayer, () => overlayMesh("pad", this.kit.flat(0x34d399, 0.2)));
    this.validFramePool = new MeshPool(this.overlayLayer, () => overlayMesh("frameThin", this.kit.flat(0x5eead4, 0.9)));
    this.adjacentPadPool = new MeshPool(this.overlayLayer, () => overlayMesh("pad", this.kit.flat(0x38bdf8, 0.16)));
    this.adjacentFramePool = new MeshPool(this.overlayLayer, () => overlayMesh("frameThin", this.kit.flat(0x7dd3fc, 0.75)));
    this.floodPadPool = new MeshPool(this.overlayLayer, () => overlayMesh("pad", this.floodPadMat));
    this.floodFramePool = new MeshPool(this.overlayLayer, () => overlayMesh("brackets", this.floodMat));
    this.hoverFrame = overlayMesh("frame", this.hoverMat);
    this.selectedFrame = overlayMesh("frameThin", this.selectedMat);
    this.selectedBrackets = overlayMesh("brackets", this.selectedMat);
    this.ghostPad = overlayMesh("pad", this.kit.flat(GHOST_VALID, 0.22));
    for (const m of [this.hoverFrame, this.selectedFrame, this.selectedBrackets, this.ghostPad]) {
      m.visible = false;
      this.overlayLayer.addChild(m);
    }

    // camera
    this.fitDistance = this.computeFitDistance();
    this.cur = { azimuth: DEFAULT_AZIMUTH, polar: DEFAULT_POLAR, distance: this.fitDistance, tx: 0, tz: 0 };
    this.goal = { ...this.cur };
    this.applyCamera();

    // a placeholder board until the first state arrives
    this.buildBoard("south");

    // input + resize
    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointercancel", this.onPointerCancel);
    canvas.addEventListener("pointerleave", this.onPointerLeave);
    canvas.addEventListener("wheel", this.onWheel, { passive: false });
    canvas.addEventListener("contextmenu", this.onContextMenu);
    canvas.addEventListener("webglcontextlost", this.onContextLost);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.container);

    app.ticker.add(this.tick);
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  getRenderMode(): RenderMode {
    return "3d";
  }

  updateState(state: GameState): void {
    if (this.destroyed) return;
    const newRun = this.seed !== state.seed;
    if (newRun) {
      this.seed = state.seed;
      this.clearBuildings();
    }
    const initial = newRun || this.state === null;
    this.state = state;
    const boardSig = `${state.map.coast}`;
    if (boardSig !== this.boardSig) this.buildBoard(state.map.coast);
    this.syncTerrain(state);
    this.syncRoads(state);
    this.syncFloodwalls(state);
    this.syncBuildings(state, initial);
    this.syncFloodWarnings(state);
    this.syncAtmosphere(state);
    this.syncVehicles(state);
    this.refreshOverlay();
  }

  updateOverlay(overlay: HighlightOverlay): void {
    if (this.destroyed) return;
    this.overlay = overlay;
    this.refreshOverlay();
  }

  playSettlementPulse(report: SettlementReport): void {
    if (this.destroyed || !this.motionEnabled()) return;
    // golden shockwave from the town hall + staggered building shimmer
    const th = this.state?.map.townHall ?? { x: 5, y: 5 };
    const c = tileCenter(th.x, th.y);
    if (!this.pulseRing) {
      this.pulseRing = new Mesh3D({ geometry: this.pulseTorus, material: this.pulseMat, castShadow: false, receiveShadow: false });
      this.fxLayer.addChild(this.pulseRing);
    }
    this.pulseRing.position.set(c.x, 0.08, c.z);
    this.pulseRing.visible = true;
    this.pulseT = 0;
    for (const e of this.buildings.values()) {
      const dc = tileCenter(e.x, e.y);
      e.pulseDelay = Math.hypot(dc.x - c.x, dc.z - c.z) * 0.07;
      e.pulseT = 0;
    }
    if (report.exports.sold > 0) this.launchFreighters(report.exports.sold);
  }

  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
    if (reduced) this.settleAnimations();
  }

  setSimulationSpeed(speed: number): void {
    this.simSpeed = Number.isFinite(speed) ? Math.max(0, speed) : 1;
    if (this.simSpeed === 0) this.settleAnimations();
  }

  resetCamera(): void {
    this.fitDistance = this.computeFitDistance();
    this.userZoomed = false;
    Object.assign(this.goal, { azimuth: this.nearestAzimuth(DEFAULT_AZIMUTH), polar: DEFAULT_POLAR, distance: this.fitDistance, tx: 0, tz: 0 });
    this.cameraDirty = true;
  }

  zoomIn(): void {
    this.zoomBy(1 / 1.25);
  }

  zoomOut(): void {
    this.zoomBy(1.25);
  }

  rotateCamera(deltaRad: number): void {
    if (!Number.isFinite(deltaRad)) return;
    this.goal.azimuth += deltaRad;
    this.cameraDirty = true;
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
    canvas.removeEventListener("webglcontextlost", this.onContextLost);
    this.resizeObserver.disconnect();
    try {
      for (const pool of [
        this.validPadPool,
        this.validFramePool,
        this.adjacentPadPool,
        this.adjacentFramePool,
        this.floodPadPool,
        this.floodFramePool,
      ]) {
        pool.destroy();
      }
      this.world.destroy({ children: true });
      this.sun.destroy();
      this.fill.destroy();
      this.kit.destroy();
      for (const m of this.ownedMaterials) m.destroy();
      this.pulseTorus.destroy(true);
      this.backdropGradient?.destroy();
      this.backdropGradient = null;
    } catch {
      // GPU resources go with the renderer below either way
    }
    try {
      this.app.destroy({ removeView: true }, { children: true });
    } catch {
      // ignore teardown errors from a lost context
    }
    if (canvas.parentElement) canvas.parentElement.removeChild(canvas);
    this.terrainTiles.clear();
    this.roadTiles.clear();
    this.wallTiles.clear();
    this.buildings.clear();
    this.cars.length = 0;
    this.boats.length = 0;
    this.freighters.length = 0;
  }

  // -------------------------------------------------------------------------
  // Board + terrain
  // -------------------------------------------------------------------------

  private margins(coast: GameState["map"]["coast"]): { n: number; s: number; e: number; w: number } {
    return {
      n: coast === "north" ? SEA_MARGIN : MARGIN,
      s: coast === "south" ? SEA_MARGIN : MARGIN,
      e: coast === "east" ? SEA_MARGIN : MARGIN,
      w: coast === "west" ? SEA_MARGIN : MARGIN,
    };
  }

  private buildBoard(coast: GameState["map"]["coast"]): void {
    this.boardSig = coast;
    for (const n of this.boardLayer.removeChildren()) n.destroy({ children: true });
    const m = this.margins(coast);
    const minX = -BOARD_HALF - m.w;
    const maxX = BOARD_HALF + m.e;
    const minZ = -BOARD_HALF - m.n;
    const maxZ = BOARD_HALF + m.s;
    const cx = (minX + maxX) / 2;
    const cz = (minZ + maxZ) / 2;
    const hw = (maxX - minX) / 2;
    const hd = (maxZ - minZ) / 2;
    const b = new PartBuilder(this.kit, this.boardLayer, "normal");
    // board top slab (visible in the tile grooves) + brass bevel line + tapered walnut skirt
    b.box(PAL.boardTop, cx, -0.2, cz, hw * 2, 0.06, hd * 2, { rough: 0.95 });
    b.box(PAL.brass, cx, -0.235, cz, hw * 2 + 0.05, 0.035, hd * 2 + 0.05, { metal: 0.65, rough: 0.35, shadow: false });
    const skirtH = 0.75;
    b.part(this.kit.frustum(hw - 0.32, hd - 0.32, hw + 0.02, hd + 0.02), PAL.walnut, cx, -0.235 - skirtH, cz, 1, skirtH, 1, {
      rough: 0.7,
      shadow: false,
    });
    b.part(this.kit.frustum(hw - 0.42, hd - 0.42, hw - 0.32, hd - 0.32), PAL.walnutDark, cx, -0.235 - skirtH - 0.08, cz, 1, 0.08, 1, {
      rough: 0.8,
      shadow: false,
    });
    // open sea strip along the coast edge (outside the playable grid)
    const water = { rough: 0.2, metal: 0.12 };
    if (coast === "south") b.box(PAL.water, 0, SLAB_TOP, BOARD_HALF + m.s / 2, hw * 2, WATER_TOP - SLAB_TOP, m.s, water);
    if (coast === "north") b.box(PAL.water, 0, SLAB_TOP, -BOARD_HALF - m.n / 2, hw * 2, WATER_TOP - SLAB_TOP, m.n, water);
    if (coast === "east") b.box(PAL.water, BOARD_HALF + m.e / 2, SLAB_TOP, 0, m.e, WATER_TOP - SLAB_TOP, hd * 2, water);
    if (coast === "west") b.box(PAL.water, -BOARD_HALF - m.w / 2, SLAB_TOP, 0, m.w, WATER_TOP - SLAB_TOP, hd * 2, water);
    // tiny lighthouse on the sea strip corner
    const lh = this.seaCorner(coast);
    b.cyl(0xf3e6cc, lh.x, WATER_TOP, lh.z, 0.09, 0.5, { rough: 0.6 });
    b.cyl(PAL.coral, lh.x, WATER_TOP + 0.18, lh.z, 0.092, 0.08, { shadow: false });
    b.cyl(PAL.window, lh.x, WATER_TOP + 0.5, lh.z, 0.06, 0.08, { glow: 1.5, shadow: false });
    b.cone(PAL.coral, lh.x, WATER_TOP + 0.58, lh.z, 0.09, 0.1);
  }

  private seaCorner(coast: GameState["map"]["coast"]): { x: number; z: number } {
    const e = BOARD_HALF + 0.75;
    switch (coast) {
      case "south":
        return { x: BOARD_HALF - 0.4, z: e };
      case "north":
        return { x: -BOARD_HALF + 0.4, z: -e };
      case "east":
        return { x: e, z: -BOARD_HALF + 0.4 };
      case "west":
        return { x: -e, z: BOARD_HALF - 0.4 };
    }
  }

  private tileAt(state: GameState, x: number, y: number): Tile | null {
    if (x < 0 || y < 0 || x >= state.map.width || y >= state.map.height) return null;
    return state.map.tiles[y * state.map.width + x] ?? null;
  }

  private syncTerrain(state: GameState): void {
    const seen = new Set<number>();
    for (const tile of state.map.tiles) {
      const i = idxOf(tile.x, tile.y);
      seen.add(i);
      const oreBucket =
        tile.oreRemaining === undefined ? "" : tile.oreRemaining <= 0 ? "x" : String(Math.ceil(tile.oreRemaining / 3));
      const sig = `${tile.terrain}|${tile.building ? 1 : 0}|${tile.hasRoad ? 1 : 0}|${oreBucket}|${state.map.coast}`;
      const prev = this.terrainTiles.get(i);
      if (prev && prev.sig === sig) continue;
      if (prev) prev.node.destroy({ children: true });
      const node = this.buildTerrainTile(state, tile);
      this.terrainLayer.addChild(node);
      this.terrainTiles.set(i, { sig, node });
    }
    for (const [i, t] of this.terrainTiles) {
      if (!seen.has(i)) {
        t.node.destroy({ children: true });
        this.terrainTiles.delete(i);
      }
    }
    this.rebuildGlintList();
  }

  private buildTerrainTile(state: GameState, tile: Tile): Container3D {
    const c = tileCenter(tile.x, tile.y);
    const node = new Container3D({ label: `tile:${tile.x},${tile.y}`, position: { x: c.x, y: 0, z: c.z } });
    const b = new PartBuilder(this.kit, node, "normal");
    const h = tileHash(tile.x, tile.y);
    if (tile.terrain === "waterfront") {
      b.box(PAL.water, 0, SLAB_TOP, 0, 1.0, WATER_TOP - SLAB_TOP, 1.0, { rough: 0.2, metal: 0.12, shadow: false });
      // sandy/stone quay lips toward land
      const sides: [number, number][] = [
        [0, -1],
        [0, 1],
        [1, 0],
        [-1, 0],
      ];
      for (const [dx, dy] of sides) {
        const n = this.tileAt(state, tile.x + dx, tile.y + dy);
        if (!n || n.terrain === "waterfront") continue;
        const along = dx === 0;
        const ox = dx * 0.455;
        const oz = dy * 0.455;
        b.box(PAL.quay, ox, SLAB_TOP, oz, along ? 1.0 : 0.09, LAND_TOP - SLAB_TOP - 0.01, along ? 0.09 : 1.0, { rough: 0.9 });
        b.box(0xe0cfa6, ox - dx * 0.035, LAND_TOP - 0.01, oz - dy * 0.035, along ? 1.0 : 0.02, 0.012, along ? 0.02 : 1.0, {
          shadow: false,
        });
      }
      // shimmer glints
      const glints = h < 0.5 ? 1 : 2;
      for (let g = 0; g < glints; g++) {
        const gh = tileHash(tile.x, tile.y, g + 7);
        const mat = this.glintMats[Math.floor(gh * 3) % 3]!;
        const glint = new Mesh3D({
          geometry: this.kit.pad,
          material: mat,
          position: { x: (gh - 0.5) * 0.5, y: WATER_TOP + 0.004, z: (tileHash(tile.x, tile.y, g + 3) - 0.5) * 0.5 },
          scale: { x: 0.16, y: 1, z: 0.022 },
          rotation: { x: 0, y: gh * 0.6 - 0.3, z: 0 },
          castShadow: false,
          receiveShadow: false,
          parent: node,
        });
        glint.label = "glint";
      }
      return node;
    }
    if (tile.terrain === "ore") {
      const col = PAL.oreGround[(tile.x + tile.y) % 2]!;
      b.box(col, 0, SLAB_TOP, 0, 0.955, LAND_TOP - SLAB_TOP, 0.955, { rough: 0.95 });
      if (!tile.building) {
        const outcrop = buildOreOutcrop(this.kit, tile.oreRemaining ?? ORE_MAX, ORE_MAX, h);
        node.addChild(outcrop);
      }
      return node;
    }
    const checker = (tile.x + tile.y) % 2;
    const col = PAL.plains[checker * 2 + (h < 0.5 ? 0 : 1)]!;
    b.box(col, 0, SLAB_TOP, 0, 0.955, LAND_TOP - SLAB_TOP, 0.955, { rough: 0.95 });
    if (!tile.building && !tile.hasRoad) {
      // meadow details: tufts, flowers, a lone tree now and then
      if (h > 0.86) b.tree((h - 0.93) * 3, (tileHash(tile.x, tile.y, 2) - 0.5) * 0.5, 0.9, Math.floor(h * 100));
      else if (h > 0.55) {
        for (let k = 0; k < 3; k++) {
          const kx = (tileHash(tile.x, tile.y, k + 11) - 0.5) * 0.7;
          const kz = (tileHash(tile.x, tile.y, k + 21) - 0.5) * 0.7;
          b.sphere(k === 0 && h > 0.7 ? 0xf2c14e : 0x6c8f4c, kx, 0.012, kz, 0.03, { rough: 1, shadow: false });
        }
      }
    }
    return node;
  }

  private rebuildGlintList(): void {
    this.glints.length = 0;
    for (const t of this.terrainTiles.values()) {
      for (const child of t.node.children) {
        if (child instanceof Mesh3D && child.label === "glint") this.glints.push({ mesh: child });
      }
    }
  }

  // -------------------------------------------------------------------------
  // Roads + floodwalls
  // -------------------------------------------------------------------------

  private isRoadLike(state: GameState, x: number, y: number): boolean {
    const t = this.tileAt(state, x, y);
    if (!t) return false;
    if (t.hasRoad) return true;
    return state.map.townHall.x === x && state.map.townHall.y === y;
  }

  private roadConnections(state: GameState, x: number, y: number): RoadConnections {
    return {
      n: this.isRoadLike(state, x, y - 1),
      s: this.isRoadLike(state, x, y + 1),
      e: this.isRoadLike(state, x + 1, y),
      w: this.isRoadLike(state, x - 1, y),
    };
  }

  private syncRoads(state: GameState): void {
    const seen = new Set<number>();
    for (const tile of state.map.tiles) {
      if (!tile.hasRoad) continue;
      const i = idxOf(tile.x, tile.y);
      seen.add(i);
      const c = this.roadConnections(state, tile.x, tile.y);
      const causeway = tile.terrain === "waterfront";
      const lamp = tileHash(tile.x, tile.y, 5) < 0.3;
      const sig = `${Number(c.n)}${Number(c.s)}${Number(c.e)}${Number(c.w)}|${causeway ? 1 : 0}|${lamp ? 1 : 0}`;
      const prev = this.roadTiles.get(i);
      if (prev && prev.sig === sig) continue;
      if (prev) prev.node.destroy({ children: true });
      const node = buildRoad(this.kit, c, { causeway, lamp });
      const p = tileCenter(tile.x, tile.y);
      node.position.set(p.x, 0, p.z);
      this.roadLayer.addChild(node);
      this.roadTiles.set(i, { sig, node });
    }
    for (const [i, t] of this.roadTiles) {
      if (!seen.has(i)) {
        t.node.destroy({ children: true });
        this.roadTiles.delete(i);
      }
    }
  }

  private syncFloodwalls(state: GameState): void {
    const seen = new Set<number>();
    const sea = coastVector(state.map.coast);
    for (const tile of state.map.tiles) {
      if (!tile.hasFloodwall) continue;
      const i = idxOf(tile.x, tile.y);
      seen.add(i);
      const sig = state.map.coast;
      const prev = this.wallTiles.get(i);
      if (prev && prev.sig === sig) continue;
      if (prev) prev.node.destroy({ children: true });
      const node = buildFloodwall(this.kit, sea);
      const p = tileCenter(tile.x, tile.y);
      node.position.set(p.x, 0, p.z);
      this.wallLayer.addChild(node);
      this.wallTiles.set(i, { sig, node });
    }
    for (const [i, t] of this.wallTiles) {
      if (!seen.has(i)) {
        t.node.destroy({ children: true });
        this.wallTiles.delete(i);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Buildings
  // -------------------------------------------------------------------------

  private facingFor(state: GameState, tile: Tile, defId: string): number {
    if (defId === "port") {
      const sea = coastVector(state.map.coast);
      return Math.atan2(sea.dx, sea.dy);
    }
    const dirs: [number, number][] = [
      [0, 1],
      [1, 0],
      [0, -1],
      [-1, 0],
    ];
    for (const [dx, dy] of dirs) {
      const n = this.tileAt(state, tile.x + dx, tile.y + dy);
      if (n && (n.hasRoad || (state.map.townHall.x === n.x && state.map.townHall.y === n.y))) return Math.atan2(dx, dy);
    }
    return 0;
  }

  private pierReach(state: GameState, tile: Tile): number {
    const sea = coastVector(state.map.coast);
    const n = this.tileAt(state, tile.x + sea.dx, tile.y + sea.dy);
    if (!n) return 0.55;
    return n.terrain === "waterfront" && !n.building ? 0.35 : 0;
  }

  private clearBuildings(): void {
    for (const e of this.buildings.values()) {
      e.node.destroy({ children: true });
      e.beacon?.destroy({ children: true });
    }
    this.buildings.clear();
  }

  private syncBuildings(state: GameState, initial: boolean): void {
    const seen = new Set<number>();
    for (const tile of state.map.tiles) {
      const bld = tile.building;
      if (!bld) continue;
      seen.add(bld.id);
      const status = buildingStatusKey(bld);
      const rotY = this.facingFor(state, tile, bld.defId);
      const reach = bld.defId === "port" ? this.pierReach(state, tile) : 0;
      const sig = `${bld.defId}|${bld.upgraded ? 1 : 0}|${status.key}|${tile.x},${tile.y}|${rotY.toFixed(2)}|${reach}`;
      const prev = this.buildings.get(bld.id);
      if (prev && prev.sig === sig) continue;
      const isNew = !prev;
      if (prev) {
        prev.node.destroy({ children: true });
        prev.beacon?.destroy({ children: true });
      }
      const mode: PaintMode = status.severity === "ok" ? "normal" : "dim";
      const node = buildBuilding(this.kit, {
        defId: bld.defId,
        upgraded: bld.upgraded,
        mode,
        variant: tileHash(tile.x, tile.y, 9),
        pierReach: reach,
      });
      const c = tileCenter(tile.x, tile.y);
      node.position.set(c.x, 0, c.z);
      node.rotation.y = rotY;
      this.buildingLayer.addChild(node);
      const bounds = node.getLocalBounds();
      const height = Number.isFinite(bounds.max.y) ? bounds.max.y : 0.5;
      let beacon: Container3D | null = null;
      if (status.severity !== "ok") {
        beacon = this.makeBeacon(status.color);
        beacon.position.set(c.x, height + 0.26, c.z);
        this.fxLayer.addChild(beacon);
      }
      const animatePop = isNew && !initial && this.motionEnabled();
      const entry: BuildingEntry = {
        id: bld.id,
        sig,
        node,
        x: tile.x,
        y: tile.y,
        height,
        beacon,
        beaconPhase: tileHash(tile.x, tile.y, 4) * Math.PI * 2,
        pop: animatePop ? 0 : 1,
        pulseDelay: 0,
        pulseT: -1,
      };
      if (animatePop) node.scale.set(0.15, 0.15, 0.15);
      this.buildings.set(bld.id, entry);
    }
    for (const [id, e] of this.buildings) {
      if (!seen.has(id)) {
        e.node.destroy({ children: true });
        e.beacon?.destroy({ children: true });
        this.buildings.delete(id);
      }
    }
  }

  private makeBeacon(color: number): Container3D {
    const root = new Container3D({ label: "beacon" });
    const b = new PartBuilder(this.kit, root, "normal");
    b.part(this.kit.octa, color, 0, 0, 0, 0.16, 0.24, 0.16, { glow: 1.35, glowColor: color, rough: 0.35, shadow: false });
    b.cyl(color, 0, -0.24, 0, 0.006, 0.1, { glow: 0.8, glowColor: color, shadow: false });
    return root;
  }

  // -------------------------------------------------------------------------
  // Atmosphere + events
  // -------------------------------------------------------------------------

  private syncAtmosphere(state: GameState): void {
    const p = clamp(state.resources.pollution / 20, 0, 1);
    this.pollutionLevel = p;
    this.hemisphere.skyColor = mixColor(SKY, SKY_SMOG, p * 0.65);
    this.hemisphere.groundColor = mixColor(GROUND, GROUND_SMOG, p * 0.5);
    this.hemisphere.intensity = 0.8 - p * 0.1;
    this.fog.color = mixColor(FOG_CLEAN, FOG_SMOG, p);
    this.fog.density = 0.005 + p * 0.012;
    this.sun.color = mixColor(SUN, SUN_SMOG, p * 0.55);
    this.sun.intensity = 3.3 - p * 0.4;
    this.drawBackdrop();
  }

  private syncFloodWarnings(state: GameState): void {
    const tiles: Coord[] = [];
    for (const ev of state.events.active) {
      if (ev.type !== "flood") continue;
      for (const t of ev.tiles) tiles.push({ x: t.x, y: t.y });
    }
    this.floodTiles = tiles;
  }

  // -------------------------------------------------------------------------
  // Overlay
  // -------------------------------------------------------------------------

  private overlayY(x: number, y: number): number {
    const t = this.state ? this.tileAt(this.state, x, y) : null;
    return t?.terrain === "waterfront" ? WATER_TOP + 0.012 : LAND_TOP + 0.012;
  }

  private placeTileMesh(m: Mesh3D, c: Coord, lift: number, scale = 1): void {
    const p = tileCenter(c.x, c.y);
    m.position.set(p.x, this.overlayY(c.x, c.y) + lift, p.z);
    m.scale.set(scale, 1, scale);
  }

  private refreshOverlay(): void {
    const o = this.overlay;
    const valid = o.validTargets ?? [];
    this.validPadPool.begin();
    this.validFramePool.begin();
    for (const c of valid) {
      this.placeTileMesh(this.validPadPool.next(), c, 0.001, 0.94);
      this.placeTileMesh(this.validFramePool.next(), c, 0.004, 0.94);
    }
    this.validPadPool.end();
    this.validFramePool.end();

    this.adjacentPadPool.begin();
    this.adjacentFramePool.begin();
    for (const c of o.adjacentHighlight ?? []) {
      this.placeTileMesh(this.adjacentPadPool.next(), c, 0.002, 0.9);
      this.placeTileMesh(this.adjacentFramePool.next(), c, 0.005, 0.9);
    }
    this.adjacentPadPool.end();
    this.adjacentFramePool.end();

    this.floodPadPool.begin();
    this.floodFramePool.begin();
    for (const c of this.floodTiles) {
      this.placeTileMesh(this.floodPadPool.next(), c, 0.003, 0.98);
      this.placeTileMesh(this.floodFramePool.next(), c, 0.007, 1.0);
    }
    this.floodPadPool.end();
    this.floodFramePool.end();

    if (o.hoveredTile) {
      this.hoverFrame.visible = true;
      this.placeTileMesh(this.hoverFrame, o.hoveredTile, 0.03, 1.0);
    } else this.hoverFrame.visible = false;

    if (o.selectedTile) {
      this.selectedFrame.visible = true;
      this.selectedBrackets.visible = true;
      this.placeTileMesh(this.selectedFrame, o.selectedTile, 0.034, 1.0);
      this.placeTileMesh(this.selectedBrackets, o.selectedTile, 0.036, 1.08);
    } else {
      this.selectedFrame.visible = false;
      this.selectedBrackets.visible = false;
    }

    this.refreshGhost();
  }

  private refreshGhost(): void {
    const o = this.overlay;
    let sig = "";
    let at: Coord | null = null;
    let valid = true;
    if (o.ghostBuilding) {
      sig = `b|${o.ghostBuilding.defId}|${o.ghostBuilding.valid}|${o.ghostBuilding.x},${o.ghostBuilding.y}`;
      at = o.ghostBuilding;
      valid = o.ghostBuilding.valid;
    } else if (o.ghostRoad) {
      sig = `r|${o.ghostRoad.valid}|${o.ghostRoad.x},${o.ghostRoad.y}`;
      at = o.ghostRoad;
      valid = o.ghostRoad.valid;
    } else if (o.ghostFloodwall) {
      sig = `f|${o.ghostFloodwall.valid}|${o.ghostFloodwall.x},${o.ghostFloodwall.y}`;
      at = o.ghostFloodwall;
      valid = o.ghostFloodwall.valid;
    }
    if (this.state) sig += `|${this.state.seq}`;
    if (sig === this.ghostSig) return;
    this.ghostSig = sig;
    if (this.ghostNode) {
      this.ghostNode.destroy({ children: true });
      this.ghostNode = null;
    }
    if (!at || at.x < 0 || at.y < 0 || at.x >= BOARD_SIZE || at.y >= BOARD_SIZE) {
      this.ghostPad.visible = false;
      return;
    }
    const mode: PaintMode = valid ? "ghost-valid" : "ghost-invalid";
    const c = tileCenter(at.x, at.y);
    let node: Container3D;
    if (o.ghostBuilding) {
      const tile = this.state ? this.tileAt(this.state, at.x, at.y) : null;
      node = buildBuilding(this.kit, {
        defId: o.ghostBuilding.defId,
        upgraded: Boolean(o.ghostBuilding.upgraded),
        mode,
        variant: tileHash(at.x, at.y, 9),
        pierReach: tile && this.state ? this.pierReach(this.state, tile) : 0,
      });
      node.rotation.y = tile && this.state ? this.facingFor(this.state, tile, o.ghostBuilding.defId) : 0;
    } else if (o.ghostRoad) {
      const conn = this.state ? this.roadConnections(this.state, at.x, at.y) : { n: false, s: false, e: false, w: false };
      const tile = this.state ? this.tileAt(this.state, at.x, at.y) : null;
      node = buildRoad(this.kit, conn, { mode, causeway: tile?.terrain === "waterfront" });
    } else {
      node = buildFloodwall(this.kit, coastVector(this.state?.map.coast ?? "south"), mode);
    }
    node.position.set(c.x, 0.01, c.z);
    this.ghostLayer.addChild(node);
    this.ghostNode = node;
    this.ghostPad.material = this.kit.flat(valid ? GHOST_VALID : GHOST_INVALID, 0.24);
    this.ghostPad.visible = true;
    this.placeTileMesh(this.ghostPad, at, 0.006, 0.96);
  }

  // -------------------------------------------------------------------------
  // Vehicles
  // -------------------------------------------------------------------------

  private syncVehicles(state: GameState): void {
    // road graph (road tiles only; cars never drive through the town hall)
    const sigParts: string[] = [];
    const graph = new Map<number, number[]>();
    for (const t of state.map.tiles) {
      if (!t.hasRoad) continue;
      const i = idxOf(t.x, t.y);
      sigParts.push(String(i));
      const nbrs: number[] = [];
      for (const [dx, dy] of [
        [0, -1],
        [0, 1],
        [1, 0],
        [-1, 0],
      ] as const) {
        const n = this.tileAt(state, t.x + dx, t.y + dy);
        if (n?.hasRoad) nbrs.push(idxOf(n.x, n.y));
      }
      if (nbrs.length > 0) graph.set(i, nbrs);
    }
    const sig = sigParts.join(",");
    if (sig !== this.roadGraphSig) {
      this.roadGraphSig = sig;
      this.roadGraph = graph;
      for (const car of this.cars) car.node.destroy({ children: true });
      this.cars.length = 0;
    }
    const target = this.roadGraph.size >= 2 ? carCountFor(state, this.roadGraph.size) : 0;
    while (this.cars.length > target) this.cars.pop()!.node.destroy({ children: true });
    const nodes = [...this.roadGraph.keys()];
    while (this.cars.length < target && nodes.length > 0) {
      const from = nodes[Math.floor(Math.random() * nodes.length)]!;
      const nbrs = this.roadGraph.get(from)!;
      const to = nbrs[Math.floor(Math.random() * nbrs.length)]!;
      const node = buildCar(this.kit, CAR_COLORS[this.cars.length % CAR_COLORS.length]!);
      this.vehicleLayer.addChild(node);
      const car: Car = { node, from, to, t: Math.random(), speed: 0.75 + Math.random() * 0.5 };
      this.cars.push(car);
      this.placeCar(car);
    }

    // patrol boats near active ports after exports
    const exported = (state.lastReport?.exports.sold ?? 0) > 0;
    const activePorts: { id: number; x: number; y: number }[] = [];
    if (exported) {
      for (const t of state.map.tiles) {
        if (t.building?.defId === "port" && buildingStatusKey(t.building).severity === "ok") {
          activePorts.push({ id: t.building.id, x: t.x, y: t.y });
        }
      }
    }
    for (let i = this.boats.length - 1; i >= 0; i--) {
      const boat = this.boats[i]!;
      if (!activePorts.some((p) => p.id === boat.portId)) {
        boat.node.destroy({ children: true });
        this.boats.splice(i, 1);
      }
    }
    const sea = coastVector(state.map.coast);
    for (const p of activePorts) {
      if (this.boats.some((b) => b.portId === p.id)) continue;
      const node = buildBoat(this.kit, false);
      this.vehicleLayer.addChild(node);
      const lane = this.seaLane(state.map.coast);
      const pc = tileCenter(p.x, p.y);
      const alongX = sea.dx === 0;
      this.boats.push({
        node,
        portId: p.id,
        phase: tileHash(p.x, p.y, 13) * Math.PI * 2,
        ax: alongX ? 1 : 0,
        cx: alongX ? pc.x : lane,
        cz: alongX ? lane : pc.z,
        span: 1.4,
        heading: 0,
      });
    }
    this.placeBoats(0);
  }

  /** World coordinate of the shipping lane in the sea strip (across the coast axis). */
  private seaLane(coast: GameState["map"]["coast"]): number {
    const off = BOARD_HALF + SEA_MARGIN * 0.55;
    return coast === "south" || coast === "east" ? off : -off;
  }

  private placeCar(car: Car): void {
    const a = car.from;
    const b = car.to;
    const ax = (a % BOARD_SIZE) - BOARD_HALF + 0.5;
    const az = Math.floor(a / BOARD_SIZE) - BOARD_HALF + 0.5;
    const bx = (b % BOARD_SIZE) - BOARD_HALF + 0.5;
    const bz = Math.floor(b / BOARD_SIZE) - BOARD_HALF + 0.5;
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz) || 1;
    // keep left (Japanese traffic)
    const lx = (dz / len) * 0.11;
    const lz = (-dx / len) * 0.11;
    const t = car.t;
    const waterA = this.state ? this.tileAt(this.state, a % BOARD_SIZE, Math.floor(a / BOARD_SIZE))?.terrain === "waterfront" : false;
    const waterB = this.state ? this.tileAt(this.state, b % BOARD_SIZE, Math.floor(b / BOARD_SIZE))?.terrain === "waterfront" : false;
    const ya = waterA ? -0.003 : 0.037;
    const yb = waterB ? -0.003 : 0.037;
    car.node.position.set(ax + dx * t + lx, ya + (yb - ya) * t, az + dz * t + lz);
    car.node.rotation.y = Math.atan2(dx, dz);
  }

  private advanceCars(dt: number): void {
    for (const car of this.cars) {
      car.t += dt * car.speed;
      while (car.t >= 1) {
        car.t -= 1;
        const nbrs = this.roadGraph.get(car.to);
        if (!nbrs || nbrs.length === 0) {
          [car.from, car.to] = [car.to, car.from];
          continue;
        }
        const options = nbrs.length > 1 ? nbrs.filter((n) => n !== car.from) : nbrs;
        const next = options[Math.floor(Math.random() * options.length)]!;
        car.from = car.to;
        car.to = next;
      }
      this.placeCar(car);
    }
  }

  private placeBoats(dt: number): void {
    for (const boat of this.boats) {
      boat.phase += dt * 0.32;
      const s = Math.sin(boat.phase);
      const v = Math.cos(boat.phase);
      const along = clamp(s * boat.span, -BOARD_HALF + 0.6 - (boat.ax ? boat.cx : boat.cz), BOARD_HALF - 0.6 - (boat.ax ? boat.cx : boat.cz));
      const x = boat.ax ? boat.cx + along : boat.cx;
      const z = boat.ax ? boat.cz : boat.cz + along;
      boat.node.position.set(x, WATER_TOP + 0.02 + Math.sin(boat.phase * 6) * 0.006, z);
      const targetHeading = boat.ax ? (v >= 0 ? Math.PI / 2 : -Math.PI / 2) : v >= 0 ? 0 : Math.PI;
      boat.heading += wrapAngle(targetHeading - boat.heading) * Math.min(1, dt * 2.5 + (dt === 0 ? 1 : 0));
      boat.node.rotation.y = boat.heading;
    }
  }

  private launchFreighters(sold: number): void {
    const state = this.state;
    if (!state) return;
    const sea = coastVector(state.map.coast);
    const lane = this.seaLane(state.map.coast);
    let launched = 0;
    for (const t of state.map.tiles) {
      if (t.building?.defId !== "port" || launched >= Math.min(3, sold)) continue;
      const pc = tileCenter(t.x, t.y);
      const node = buildBoat(this.kit, true);
      this.vehicleLayer.addChild(node);
      const alongX = sea.dx === 0;
      const side = tileHash(t.x, t.y, launched) < 0.5 ? -1 : 1;
      this.freighters.push({
        node,
        t: 0,
        sx: alongX ? pc.x : lane,
        sz: alongX ? lane : pc.z,
        dirX: sea.dx,
        dirZ: sea.dy,
        sideX: alongX ? side : 0,
        sideZ: alongX ? 0 : side,
      });
      launched++;
    }
  }

  private advanceFreighters(dt: number): void {
    for (let i = this.freighters.length - 1; i >= 0; i--) {
      const f = this.freighters[i]!;
      f.t += dt / 6;
      if (f.t >= 1) {
        f.node.destroy({ children: true });
        this.freighters.splice(i, 1);
        continue;
      }
      const e = f.t * f.t;
      const x = f.sx + f.sideX * f.t * 3.2 + f.dirX * e * 2.6;
      const z = f.sz + f.sideZ * f.t * 3.2 + f.dirZ * e * 2.6;
      f.node.position.set(x, WATER_TOP + 0.02, z);
      const vx = f.sideX * 3.2 + f.dirX * 2 * f.t * 2.6;
      const vz = f.sideZ * 3.2 + f.dirZ * 2 * f.t * 2.6;
      f.node.rotation.y = Math.atan2(vx, vz);
      const fade = f.t > 0.75 ? 1 - (f.t - 0.75) / 0.25 : Math.min(1, f.t * 6);
      f.node.scale.set(fade, fade, fade);
    }
  }

  // -------------------------------------------------------------------------
  // Animation loop
  // -------------------------------------------------------------------------

  private motionEnabled(): boolean {
    return !this.reducedMotion && this.simSpeed > 0;
  }

  private settleAnimations(): void {
    for (const e of this.buildings.values()) {
      e.pop = 1;
      e.pulseT = -1;
      e.node.scale.set(1, 1, 1);
    }
    this.pulseT = -1;
    if (this.pulseRing) this.pulseRing.visible = false;
    for (const f of this.freighters) f.node.destroy({ children: true });
    this.freighters.length = 0;
  }

  private readonly tick = (ticker: Ticker): void => {
    if (this.destroyed) return;
    const dt = Math.min(0.1, ticker.deltaMS / 1000);
    this.time += dt;
    this.updateCamera(dt);

    const motion = this.motionEnabled();
    const simDt = motion ? dt * this.simSpeed : 0;
    this.animTime += simDt;

    if (motion) {
      this.advanceCars(simDt);
      this.placeBoats(simDt);
      this.advanceFreighters(simDt);
    }

    // buildings: pop-in springs + settlement shimmer
    for (const e of this.buildings.values()) {
      if (e.pop < 1) {
        if (!motion) e.pop = 1;
        else e.pop = Math.min(1, e.pop + dt / 0.6);
        const t = e.pop;
        const s = t >= 1 ? 1 : 1 - 0.85 * Math.exp(-6.5 * t) * Math.cos(9 * t);
        e.node.scale.set(s, s, s);
      } else if (e.pulseT >= 0) {
        e.pulseT += dt;
        const local = e.pulseT - e.pulseDelay;
        if (local >= 0.7 || !motion) {
          e.pulseT = -1;
          e.node.scale.set(1, 1, 1);
        } else if (local > 0) {
          const k = Math.sin((local / 0.7) * Math.PI) * 0.09;
          e.node.scale.set(1 - k * 0.3, 1 + k, 1 - k * 0.3);
        }
      }
      if (e.beacon) {
        const bob = motion ? Math.sin(this.animTime * 2.4 + e.beaconPhase) * 0.04 : 0;
        e.beacon.position.y = e.height * (e.node.scale.y || 1) + 0.26 + bob;
        if (motion) e.beacon.rotation.y = this.animTime * 1.6 + e.beaconPhase;
      }
    }

    // settlement shockwave
    if (this.pulseT >= 0 && this.pulseRing) {
      this.pulseT += dt / 1.6;
      if (this.pulseT >= 1 || !motion) {
        this.pulseT = -1;
        this.pulseRing.visible = false;
      } else {
        const r = 0.6 + this.pulseT * 9.5;
        this.pulseRing.scale.set(r, 1, r);
        this.pulseMat.alpha = 0.85 * (1 - this.pulseT) ** 1.4;
      }
    }

    // water shimmer
    if (motion) {
      for (let i = 0; i < this.glintMats.length; i++) {
        this.glintMats[i]!.alpha = 0.04 + 0.22 * (0.5 + 0.5 * Math.sin(this.animTime * 1.7 + i * 2.1));
      }
    }

    // UI pulses (selection + flood hazard) follow reduced motion only
    if (!this.reducedMotion) {
      const s = 0.5 + 0.5 * Math.sin(this.time * 4.2);
      this.selectedMat.alpha = 0.55 + 0.45 * s;
      const f = 0.5 + 0.5 * Math.sin(this.time * 3.1);
      this.floodMat.baseColor = mixColor(0x22d3ee, 0xfbbf24, f);
      this.floodMat.alpha = 0.65 + 0.35 * f;
      this.floodPadMat.baseColor = mixColor(0x22d3ee, 0xfbbf24, f);
      this.floodPadMat.alpha = 0.12 + 0.12 * f;
      if (this.ghostNode) this.ghostNode.position.y = 0.012 + Math.sin(this.time * 3) * 0.012;
    } else {
      this.selectedMat.alpha = 0.95;
      this.floodMat.alpha = 0.95;
      this.floodPadMat.alpha = 0.2;
    }
  };

  // -------------------------------------------------------------------------
  // Camera
  // -------------------------------------------------------------------------

  private computeFitDistance(): number {
    const w = Math.max(1, this.app.screen.width);
    const h = Math.max(1, this.app.screen.height);
    const aspect = w / h;
    const halfV = ((FOV * Math.PI) / 180) / 2;
    const tanV = Math.tan(halfV);
    const tanH = tanV * aspect;
    // half extents of the diorama (board diagonal + skirt) as seen from the default pose
    const radiusW = 10.5;
    const radiusH = 10.4 * Math.cos(DEFAULT_POLAR) + 0.5;
    return clamp(Math.max(radiusW / tanH, radiusH / tanV), 10, 90);
  }

  private distanceLimits(): { min: number; max: number } {
    return { min: 5, max: Math.max(this.fitDistance * 1.9, 30) };
  }

  private zoomBy(f: number): void {
    const lim = this.distanceLimits();
    this.goal.distance = clamp(this.goal.distance * f, lim.min, lim.max);
    this.userZoomed = true;
    this.cameraDirty = true;
  }

  private nearestAzimuth(target: number): number {
    // reset to the default angle along the shortest turn from where the camera is now
    return this.cur.azimuth + wrapAngle(target - this.cur.azimuth);
  }

  private updateCamera(dt: number): void {
    const g = this.goal;
    const c = this.cur;
    g.polar = clamp(g.polar, POLAR_MIN, POLAR_MAX);
    const lim = this.distanceLimits();
    g.distance = clamp(g.distance, lim.min, lim.max);
    g.tx = clamp(g.tx, -BOARD_HALF, BOARD_HALF);
    g.tz = clamp(g.tz, -BOARD_HALF, BOARD_HALF);
    const k = this.reducedMotion ? 1 : 1 - Math.exp(-dt * 11);
    const moved =
      Math.abs(g.azimuth - c.azimuth) > 1e-5 ||
      Math.abs(g.polar - c.polar) > 1e-5 ||
      Math.abs(g.distance - c.distance) > 1e-4 ||
      Math.abs(g.tx - c.tx) > 1e-5 ||
      Math.abs(g.tz - c.tz) > 1e-5;
    if (!moved && !this.cameraDirty) return;
    c.azimuth += (g.azimuth - c.azimuth) * k;
    c.polar += (g.polar - c.polar) * k;
    c.distance += (g.distance - c.distance) * k;
    c.tx += (g.tx - c.tx) * k;
    c.tz += (g.tz - c.tz) * k;
    if (!moved) Object.assign(c, g);
    this.cameraDirty = false;
    this.applyCamera();
    // the tile under a resting pointer changes as the camera glides
    if (this.lastPointer && !this.dragging && this.pointers.size === 0) this.updateHover(this.lastPointer.x, this.lastPointer.y);
  }

  private applyCamera(): void {
    const c = this.cur;
    const sp = Math.sin(c.polar);
    const camera = this.view.camera;
    camera.position.set(
      c.tx + c.distance * sp * Math.sin(c.azimuth),
      PIVOT_Y + c.distance * Math.cos(c.polar),
      c.tz + c.distance * sp * Math.cos(c.azimuth),
    );
    camera.lookAt({ x: c.tx, y: PIVOT_Y, z: c.tz });
    camera.far = c.distance + 60;
  }

  private resize(): void {
    if (this.destroyed) return;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    if (w === this.app.screen.width && h === this.app.screen.height) return;
    this.app.renderer.resize(w, h);
    this.view.setSize(w, h);
    this.drawBackdrop();
    this.fitDistance = this.computeFitDistance();
    if (!this.userZoomed) this.goal.distance = this.fitDistance;
    this.cameraDirty = true;
  }

  private drawBackdrop(): void {
    const w = Math.max(1, this.app.screen.width);
    const h = Math.max(1, this.app.screen.height);
    const p = this.pollutionLevel;
    const gradient = new FillGradient({
      type: "linear",
      start: { x: 0, y: 0 },
      end: { x: 0, y: 1 },
      textureSpace: "local",
      colorStops: [
        { offset: 0, color: BACKGROUND },
        { offset: 0.62, color: mixColor(0x16233a, 0x2a2a30, p * 0.6) },
        { offset: 1, color: mixColor(0x2e2a3c, 0x3a3430, p * 0.6) },
      ],
    });
    this.backdrop.clear().rect(0, 0, w, h).fill(gradient);
    // the previous gradient is no longer referenced by the cleared context
    this.backdropGradient?.destroy();
    this.backdropGradient = gradient;
  }

  // -------------------------------------------------------------------------
  // Picking + input
  // -------------------------------------------------------------------------

  /** Exact pick: pointer ray (camera projection) ∩ board plane y = 0 → tile coords. */
  private pick(clientX: number, clientY: number): Coord | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const gx = ((clientX - rect.left) / rect.width) * this.app.screen.width;
    const gy = ((clientY - rect.top) / rect.height) * this.app.screen.height;
    const ray = this.view.screenToRay({ x: gx, y: gy }, this.ray);
    const hit = ray.intersectPlane(this.groundPlane, this.hit);
    if (!hit) return null;
    return worldToTile(hit.x, hit.z);
  }

  private updateHover(clientX: number, clientY: number): void {
    const coord = this.pick(clientX, clientY);
    if (sameCoord(coord, this.hovered)) return;
    this.hovered = coord;
    this.callbacks.onTileHover?.(coord);
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (this.destroyed) return;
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
    } else {
      this.dragging = false;
    }
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (this.destroyed) return;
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
      if (this.pinchDist > 0 && dist > 0) this.zoomBy(this.pinchDist / dist);
      this.pan(mid.x - this.pinchMid.x, mid.y - this.pinchMid.y);
      this.pinchDist = dist;
      this.pinchMid = mid;
      return;
    }

    if (!this.dragging) {
      if (Math.hypot(e.clientX - p.sx, e.clientY - p.sy) <= DRAG_THRESHOLD_PX) return;
      this.dragging = true;
      this.canvas.style.cursor = "grabbing";
      // apply the travel so far so the drag doesn't lag the pointer
      const tx = e.clientX - p.sx;
      const ty = e.clientY - p.sy;
      this.dragBy(p, tx, ty, e.shiftKey);
      return;
    }
    this.dragBy(p, dx, dy, e.shiftKey);
  };

  private dragBy(p: { button: number; type: string }, dx: number, dy: number, shift: boolean): void {
    const panMode = p.type === "mouse" && (p.button === 1 || p.button === 2 || shift);
    if (panMode) {
      this.pan(dx, dy);
    } else {
      this.goal.azimuth -= dx * 0.0085;
      this.goal.polar = clamp(this.goal.polar - dy * 0.006, POLAR_MIN, POLAR_MAX);
      this.cameraDirty = true;
    }
  }

  /** Drag the board under the pointer: screen motion → ground-plane motion of the orbit target. */
  private pan(dx: number, dy: number): void {
    const h = Math.max(1, this.app.screen.height);
    const worldPerPx = (2 * this.cur.distance * Math.tan(((FOV * Math.PI) / 180) / 2)) / h;
    const az = this.cur.azimuth;
    // camera right and ground-projected forward (camera → target)
    const rightX = Math.cos(az);
    const rightZ = -Math.sin(az);
    const fwdX = -Math.sin(az);
    const fwdZ = -Math.cos(az);
    // a vertical screen pixel covers more ground the flatter the view
    const vScale = 1 / Math.max(0.35, Math.cos(this.cur.polar));
    this.goal.tx += -rightX * dx * worldPerPx + fwdX * dy * worldPerPx * vScale;
    this.goal.tz += -rightZ * dx * worldPerPx + fwdZ * dy * worldPerPx * vScale;
    this.cameraDirty = true;
  }

  private readonly onPointerUp = (e: PointerEvent): void => {
    if (this.destroyed) return;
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
    const moved = Math.hypot(e.clientX - p.sx, e.clientY - p.sy);
    const primary = p.type !== "mouse" || p.button === 0;
    if (moved <= DRAG_THRESHOLD_PX && primary) {
      const coord = this.pick(e.clientX, e.clientY);
      if (p.type !== "mouse") {
        // touch has no hover: report the tapped tile as hovered too
        if (!sameCoord(coord, this.hovered)) {
          this.hovered = coord;
          this.callbacks.onTileHover?.(coord);
        }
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
    const delta = clamp(e.deltaY * unit, -400, 400);
    this.zoomBy(Math.exp(delta * 0.0015));
  };

  private readonly onContextMenu = (e: Event): void => {
    e.preventDefault();
  };

  private readonly onContextLost = (e: Event): void => {
    // let the browser restore the context; Pixi re-uploads GPU resources on restore
    e.preventDefault();
  };
}
