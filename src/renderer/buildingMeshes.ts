/**
 * Procedural low-poly miniature meshes for Loop City (`@pixi/3d`).
 *
 * Every part is a shared unit geometry (cube, cylinder, cone, sphere, frustum, prism …)
 * scaled and placed by its `Mesh3D` transform, with materials cached per colour. Meshes that
 * share a geometry and material kind are instanced by `@pixi/3d` automatically, so a dense
 * board stays cheap to draw.
 *
 * Local building space: origin at the tile centre on the board plane (y = 0), footprint
 * within ±0.45, "front" (doors, shopfronts, pier) facing local +Z.
 */
import {
  Container3D,
  ConeGeometry,
  CubeGeometry,
  CylinderGeometry,
  FlatMaterial,
  Geometry3D,
  Material3D,
  Mesh3D,
  SphereGeometry,
  TorusGeometry,
} from "@pixi/3d";
import type { BaseMaterial3D } from "@pixi/3d";
import type { BuildingDefId } from "../engine/types.ts";
import { GHOST_INVALID, GHOST_VALID, PAL, dimColor, mixColor } from "./palette.ts";

export { PAL, CAR_COLORS, GHOST_INVALID, GHOST_VALID, dimColor, mixColor } from "./palette.ts";

// ---------------------------------------------------------------------------
// Custom geometry
// ---------------------------------------------------------------------------

type V3 = readonly [number, number, number];

class GeoBuilder {
  private readonly pos: number[] = [];
  private readonly nor: number[] = [];
  private readonly idx: number[] = [];

  /** Adds a convex polygon whose front faces away from `interior` (flat normal). */
  poly(pts: readonly V3[], interior: V3): void {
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
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-9) return;
    nx /= len;
    ny /= len;
    nz /= len;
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
    let ordered = pts;
    if (nx * (cx - interior[0]) + ny * (cy - interior[1]) + nz * (cz - interior[2]) < 0) {
      ordered = [...pts].reverse();
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    const base = this.pos.length / 3;
    for (const p of ordered) {
      this.pos.push(p[0], p[1], p[2]);
      this.nor.push(nx, ny, nz);
    }
    for (let i = 1; i < ordered.length - 1; i++) this.idx.push(base, base + i, base + i + 1);
  }

  /** Adds a convex polygon facing +Y (or any explicit outward normal direction). */
  polyFacing(pts: readonly V3[], normal: V3): void {
    const c = pts.reduce<[number, number, number]>((acc, p) => [acc[0] + p[0], acc[1] + p[1], acc[2] + p[2]], [0, 0, 0]);
    const n = pts.length;
    this.poly(pts, [c[0] / n - normal[0], c[1] / n - normal[1], c[2] / n - normal[2]]);
  }

  build(): Geometry3D {
    const vertexCount = this.pos.length / 3;
    return new Geometry3D({
      positions: new Float32Array(this.pos),
      normals: new Float32Array(this.nor),
      uvs: new Float32Array(vertexCount * 2),
      indices: vertexCount > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx),
    });
  }
}

/**
 * A convex "frustum" block: bottom rectangle (half extents bw, bd) at y = 0, top rectangle
 * (tw, td) at y = 1 offset by (ox, oz). Covers hip roofs, gables, pyramids, sawtooth teeth,
 * hulls and the bevelled diorama skirt.
 */
export function frustumGeometry(bw: number, bd: number, tw: number, td: number, ox = 0, oz = 0): Geometry3D {
  const g = new GeoBuilder();
  const B: V3[] = [
    [-bw, 0, -bd],
    [bw, 0, -bd],
    [bw, 0, bd],
    [-bw, 0, bd],
  ];
  const T: V3[] = [
    [ox - tw, 1, oz - td],
    [ox + tw, 1, oz - td],
    [ox + tw, 1, oz + td],
    [ox - tw, 1, oz + td],
  ];
  const interior: V3 = [ox * 0.5, 0.5, oz * 0.5];
  g.poly([B[3]!, B[2]!, T[2]!, T[3]!], interior);
  g.poly([B[1]!, B[0]!, T[0]!, T[1]!], interior);
  g.poly([B[2]!, B[1]!, T[1]!, T[2]!], interior);
  g.poly([B[0]!, B[3]!, T[3]!, T[0]!], interior);
  g.poly([T[0]!, T[1]!, T[2]!, T[3]!], interior);
  g.poly([B[0]!, B[1]!, B[2]!, B[3]!], interior);
  return g.build();
}

/** Regular octahedron of "radius" 0.5: the floating status diamond and ore crystals. */
export function octahedronGeometry(): Geometry3D {
  const g = new GeoBuilder();
  const px: V3 = [0.5, 0, 0];
  const nx: V3 = [-0.5, 0, 0];
  const py: V3 = [0, 0.5, 0];
  const ny: V3 = [0, -0.5, 0];
  const pz: V3 = [0, 0, 0.5];
  const nz: V3 = [0, 0, -0.5];
  const o: V3 = [0, 0, 0];
  for (const top of [py, ny]) {
    g.poly([px, pz, top], o);
    g.poly([pz, nx, top], o);
    g.poly([nx, nz, top], o);
    g.poly([nz, px, top], o);
  }
  return g.build();
}

/** Flat square ring in XZ (outer half 0.5, inner half `inner`), facing +Y. */
export function frameGeometry(inner: number): Geometry3D {
  const g = new GeoBuilder();
  const o = 0.5;
  const i = inner;
  const up: V3 = [0, 1, 0];
  g.polyFacing([[-o, 0, -o], [o, 0, -o], [i, 0, -i], [-i, 0, -i]], up);
  g.polyFacing([[o, 0, -o], [o, 0, o], [i, 0, i], [i, 0, -i]], up);
  g.polyFacing([[o, 0, o], [-o, 0, o], [-i, 0, i], [i, 0, i]], up);
  g.polyFacing([[-o, 0, o], [-o, 0, -o], [-i, 0, -i], [-i, 0, i]], up);
  return g.build();
}

/** 1 × 1 quad in XZ facing +Y. */
export function padGeometry(): Geometry3D {
  const g = new GeoBuilder();
  g.polyFacing([[-0.5, 0, -0.5], [0.5, 0, -0.5], [0.5, 0, 0.5], [-0.5, 0, 0.5]], [0, 1, 0]);
  return g.build();
}

/** Hazard frame: four chevron-cut corner brackets (outer 0.5), facing +Y. */
export function cornerBracketGeometry(): Geometry3D {
  const g = new GeoBuilder();
  const o = 0.5;
  const w = 0.07;
  const l = 0.26;
  const up: V3 = [0, 1, 0];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      // horizontal arm
      g.polyFacing(
        [
          [sx * o, 0, sz * o],
          [sx * (o - l), 0, sz * o],
          [sx * (o - l), 0, sz * (o - w)],
          [sx * o, 0, sz * (o - w)],
        ],
        up,
      );
      // vertical arm
      g.polyFacing(
        [
          [sx * o, 0, sz * (o - w)],
          [sx * (o - w), 0, sz * (o - w)],
          [sx * (o - w), 0, sz * (o - l)],
          [sx * o, 0, sz * (o - l)],
        ],
        up,
      );
    }
  }
  return g.build();
}

// ---------------------------------------------------------------------------
// Mesh kit: shared geometries + cached materials
// ---------------------------------------------------------------------------

export type PaintMode = "normal" | "dim" | "ghost-valid" | "ghost-invalid";

export interface PaintOptions {
  rough?: number;
  metal?: number;
  /** Emissive strength (0 = none). The glow colour defaults to the base colour. */
  glow?: number;
  glowColor?: number;
  /** Glow survives the dimmed look (beacons, overlays). */
  keepGlow?: boolean;
}

export interface PartOptions extends PaintOptions {
  rx?: number;
  ry?: number;
  rz?: number;
  shadow?: boolean;
}


export class MeshKit {
  readonly box = new CubeGeometry({ width: 1, height: 1, depth: 1 });
  readonly cyl = new CylinderGeometry({ radiusTop: 0.5, radiusBottom: 0.5, height: 1, radialSegments: 18 });
  readonly cylLow = new CylinderGeometry({ radiusTop: 0.5, radiusBottom: 0.5, height: 1, radialSegments: 8 });
  readonly tower = new CylinderGeometry({ radiusTop: 0.34, radiusBottom: 0.5, height: 1, radialSegments: 18 });
  readonly cone = new ConeGeometry({ radius: 0.5, height: 1, radialSegments: 14 });
  readonly sphere = new SphereGeometry({ radius: 0.5, widthSegments: 16, heightSegments: 10 });
  readonly torus = new TorusGeometry({ radius: 0.5, tube: 0.04, radialSegments: 6, tubularSegments: 48 });
  readonly octa = octahedronGeometry();
  /** Gable prism, ridge along X, base 1 × 1, height 1. */
  readonly gable = frustumGeometry(0.5, 0.5, 0.5, 0);
  /** Hip roof, ridge along X. */
  readonly hip = frustumGeometry(0.5, 0.5, 0.26, 0);
  readonly pyramid = frustumGeometry(0.5, 0.5, 0, 0);
  /** Sawtooth tooth: vertical glazed face at +Z. */
  readonly sawtooth = frustumGeometry(0.5, 0.5, 0.5, 0, 0, 0.5);
  /** Ore hopper: an inverted pyramid frustum (wide top). */
  readonly hopper = frustumGeometry(0.22, 0.22, 0.5, 0.5);
  /** Boat hull: narrow keel, wide deck, pointed bow at +Z. */
  readonly hull = frustumGeometry(0.32, 0.4, 0.5, 0.5, 0, 0);
  readonly pad = padGeometry();
  readonly frame = frameGeometry(0.42);
  readonly frameThin = frameGeometry(0.455);
  readonly brackets = cornerBracketGeometry();

  private readonly materials = new Map<string, BaseMaterial3D>();
  private readonly extraGeometries: Geometry3D[] = [];
  private readonly frustums = new Map<string, Geometry3D>();

  frustum(bw: number, bd: number, tw: number, td: number, ox = 0, oz = 0): Geometry3D {
    const key = [bw, bd, tw, td, ox, oz].map((n) => n.toFixed(4)).join(",");
    let g = this.frustums.get(key);
    if (!g) {
      g = frustumGeometry(bw, bd, tw, td, ox, oz);
      this.frustums.set(key, g);
      this.extraGeometries.push(g);
    }
    return g;
  }

  /** Cached lit material for a colour in a paint mode. */
  mat(color: number, mode: PaintMode = "normal", o: PaintOptions = {}): BaseMaterial3D {
    if (mode === "ghost-valid" || mode === "ghost-invalid") {
      const c = mode === "ghost-valid" ? GHOST_VALID : GHOST_INVALID;
      const key = `ghost|${c}`;
      let m = this.materials.get(key);
      if (!m) {
        m = new Material3D({
          baseColor: c,
          roughness: 0.55,
          alphaMode: "blend",
          alpha: 0.5,
          fog: false,
          emissive: { color: c, strength: 0.55 },
        });
        this.materials.set(key, m);
      }
      return m;
    }
    const dim = mode === "dim";
    const rough = o.rough ?? 0.78;
    const metal = o.metal ?? 0;
    let glow = o.glow ?? 0;
    let base = color;
    if (dim) {
      base = dimColor(color);
      if (!o.keepGlow) glow = 0;
    }
    const glowColor = o.glowColor ?? color;
    const key = `${base}|${rough}|${metal}|${glow}|${glow > 0 ? glowColor : 0}`;
    let m = this.materials.get(key);
    if (!m) {
      m =
        glow > 0
          ? new Material3D({ baseColor: base, roughness: rough, metallic: metal, emissive: { color: glowColor, strength: glow } })
          : new Material3D({ baseColor: base, roughness: rough, metallic: metal });
      this.materials.set(key, m);
    }
    return m;
  }

  /** Cached unlit overlay material (blend, fog-free). */
  flat(color: number, alpha: number): BaseMaterial3D {
    const key = `flat|${color}|${alpha}`;
    let m = this.materials.get(key);
    if (!m) {
      m = new FlatMaterial({ baseColor: color, alphaMode: alpha < 1 ? "blend" : "opaque", alpha, fog: false });
      this.materials.set(key, m);
    }
    return m;
  }

  destroy(): void {
    for (const m of this.materials.values()) m.destroy();
    this.materials.clear();
    const geos: Geometry3D[] = [
      this.box,
      this.cyl,
      this.cylLow,
      this.tower,
      this.cone,
      this.sphere,
      this.torus,
      this.octa,
      this.gable,
      this.hip,
      this.pyramid,
      this.sawtooth,
      this.hopper,
      this.hull,
      this.pad,
      this.frame,
      this.frameThin,
      this.brackets,
      ...this.extraGeometries,
    ];
    for (const g of geos) g.destroy(true);
    this.extraGeometries.length = 0;
    this.frustums.clear();
  }
}

// ---------------------------------------------------------------------------
// Part builder
// ---------------------------------------------------------------------------

export class PartBuilder {
  constructor(
    readonly kit: MeshKit,
    readonly root: Container3D,
    readonly mode: PaintMode = "normal",
  ) {}

  get ghost(): boolean {
    return this.mode === "ghost-valid" || this.mode === "ghost-invalid";
  }

  /** Generic part: geometry scaled to (sx, sy, sz), bottom at y0 for "base" geometries. */
  part(
    geometry: Geometry3D,
    color: number,
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    o: PartOptions = {},
  ): Mesh3D {
    const mesh = new Mesh3D({
      geometry,
      material: this.kit.mat(color, this.mode, o),
      position: { x, y, z },
      scale: { x: sx, y: sy, z: sz },
      rotation: { x: o.rx ?? 0, y: o.ry ?? 0, z: o.rz ?? 0 },
      castShadow: !this.ghost && (o.shadow ?? true),
      receiveShadow: !this.ghost,
      parent: this.root,
    });
    return mesh;
  }

  /** Child group turned about Y, for parts that need a compound rotation. */
  group(x: number, y: number, z: number, ry: number): PartBuilder {
    const g = new Container3D({ position: { x, y, z }, rotation: { x: 0, y: ry, z: 0 }, parent: this.root });
    return new PartBuilder(this.kit, g, this.mode);
  }

  /** Box with its bottom face at y0. */
  box(color: number, x: number, y0: number, z: number, w: number, h: number, d: number, o: PartOptions = {}): Mesh3D {
    return this.part(this.kit.box, color, x, y0 + h / 2, z, w, h, d, o);
  }

  /** Vertical cylinder of radius r with its bottom at y0. */
  cyl(color: number, x: number, y0: number, z: number, r: number, h: number, o: PartOptions = {}): Mesh3D {
    const g = r < 0.05 ? this.kit.cylLow : this.kit.cyl;
    return this.part(g, color, x, y0 + h / 2, z, r * 2, h, r * 2, o);
  }

  tower(color: number, x: number, y0: number, z: number, r: number, h: number, o: PartOptions = {}): Mesh3D {
    return this.part(this.kit.tower, color, x, y0 + h / 2, z, r * 2, h, r * 2, o);
  }

  cone(color: number, x: number, y0: number, z: number, r: number, h: number, o: PartOptions = {}): Mesh3D {
    return this.part(this.kit.cone, color, x, y0 + h / 2, z, r * 2, h, r * 2, o);
  }

  sphere(color: number, x: number, cy: number, z: number, r: number, o: PartOptions = {}): Mesh3D {
    return this.part(this.kit.sphere, color, x, cy, z, r * 2, r * 2, r * 2, o);
  }

  /** Frustum-family roof/prism with its base at y0 (geometry spans y 0..1). */
  roof(
    geometry: Geometry3D,
    color: number,
    x: number,
    y0: number,
    z: number,
    w: number,
    h: number,
    d: number,
    o: PartOptions = {},
  ): Mesh3D {
    return this.part(geometry, color, x, y0, z, w, h, d, o);
  }

  /** Warm lit window pane (dark glass when dimmed). */
  win(x: number, y0: number, z: number, w: number, h: number, d: number, strength = 0.9): Mesh3D {
    if (this.mode === "dim") return this.box(PAL.windowDim, x, y0, z, w, h, d, { rough: 0.3, shadow: false });
    return this.box(PAL.window, x, y0, z, w, h, d, { glow: strength, rough: 0.4, shadow: false });
  }

  /** Windows on the ±Z faces of a block: `cols` per floor, `floors` rows. */
  windowGrid(
    cx: number,
    cz: number,
    w: number,
    d: number,
    y0: number,
    floorH: number,
    floors: number,
    cols: number,
    faces: ("+z" | "-z" | "+x" | "-x")[] = ["+z", "-z"],
  ): void {
    const ww = Math.min(0.07, (w / cols) * 0.5);
    const wh = floorH * 0.42;
    for (let f = 0; f < floors; f++) {
      const y = y0 + f * floorH + floorH * 0.32;
      for (const face of faces) {
        const alongX = face === "+z" || face === "-z";
        const span = alongX ? w : d;
        for (let c = 0; c < cols; c++) {
          const t = (c + 0.5) / cols - 0.5;
          if (face === "+z") this.win(cx + t * span, y, cz + d / 2 + 0.004, ww, wh, 0.012);
          else if (face === "-z") this.win(cx + t * span, y, cz - d / 2 - 0.004, ww, wh, 0.012);
          else if (face === "+x") this.win(cx + w / 2 + 0.004, y, cz + t * span, 0.012, wh, ww);
          else this.win(cx - w / 2 - 0.004, y, cz + t * span, 0.012, wh, ww);
        }
      }
    }
  }

  tree(x: number, z: number, s: number, variant: number): void {
    const leaf = [PAL.leaf1, PAL.leaf2, PAL.leaf3][variant % 3]!;
    this.cyl(PAL.trunk, x, 0, z, 0.018 * s, 0.1 * s, { shadow: true });
    if (variant % 2 === 0) {
      this.sphere(leaf, x, 0.15 * s, z, 0.075 * s);
      this.sphere(leaf, x + 0.02 * s, 0.21 * s, z - 0.01 * s, 0.05 * s);
    } else {
      this.cone(leaf, x, 0.06 * s, z, 0.07 * s, 0.22 * s);
    }
  }
}

// ---------------------------------------------------------------------------
// Buildings
// ---------------------------------------------------------------------------

export interface BuildingVisualOptions {
  defId: BuildingDefId;
  upgraded: boolean;
  mode: PaintMode;
  /** Deterministic per-tile variation 0..1. */
  variant: number;
  /** For ports on the board edge, how far the pier may extend beyond the tile. */
  pierReach?: number;
}

export function buildBuilding(kit: MeshKit, opts: BuildingVisualOptions): Container3D {
  const root = new Container3D({ label: `building:${opts.defId}` });
  const b = new PartBuilder(kit, root, opts.mode);
  switch (opts.defId) {
    case "town_hall":
      townHall(b);
      break;
    case "existing_house":
      cottage(b, opts.upgraded, true, opts.variant);
      break;
    case "house":
      cottage(b, opts.upgraded, false, opts.variant);
      break;
    case "public_housing":
      publicHousing(b, opts.upgraded);
      break;
    case "existing_farm":
      farm(b, opts.upgraded, true);
      break;
    case "farm":
      farm(b, opts.upgraded, false);
      break;
    case "existing_power":
      powerPlant(b, opts.upgraded, true);
      break;
    case "power_plant":
      powerPlant(b, opts.upgraded, false);
      break;
    case "park":
      park(b, opts.upgraded, opts.variant);
      break;
    case "workshop":
      workshop(b, opts.upgraded);
      break;
    case "mine":
      mine(b, opts.upgraded);
      break;
    case "steel_mill":
      steelMill(b, opts.upgraded);
      break;
    case "port":
      port(b, opts.upgraded, opts.pierReach ?? 0);
      break;
    case "university":
      university(b, opts.upgraded);
      break;
    case "station":
      station(b, opts.upgraded);
      break;
    case "commercial":
      commercial(b, opts.upgraded);
      break;
  }
  return root;
}

function upgradeBadge(b: PartBuilder, x: number, y0: number, z: number): void {
  b.cyl(PAL.steel, x, y0, z, 0.008, 0.12, { shadow: false });
  b.box(PAL.gold, x + 0.035, y0 + 0.08, z, 0.06, 0.035, 0.006, { glow: 0.5, metal: 0.4, rough: 0.4, shadow: false });
}

function townHall(b: PartBuilder): void {
  // stepped stone plinth
  b.box(PAL.creamDark, 0, 0, 0, 0.88, 0.05, 0.88, { rough: 0.9 });
  b.box(PAL.cream, 0, 0.05, 0.02, 0.8, 0.03, 0.74, { rough: 0.9 });
  // main hall
  b.box(PAL.cream, 0, 0.08, -0.04, 0.76, 0.3, 0.5, { rough: 0.85 });
  b.roof(b.kit.hip, PAL.terracotta, 0, 0.38, -0.04, 0.84, 0.17, 0.58, { rough: 0.7 });
  // portico with columns + pediment at the front (+Z)
  b.box(PAL.creamDark, 0, 0.08, 0.27, 0.4, 0.02, 0.14);
  for (const x of [-0.16, -0.055, 0.055, 0.16]) b.cyl(PAL.cream, x, 0.1, 0.31, 0.02, 0.22, { rough: 0.6 });
  b.box(PAL.cream, 0, 0.32, 0.27, 0.44, 0.04, 0.16);
  b.roof(b.kit.gable, PAL.terracottaDark, 0, 0.36, 0.27, 0.46, 0.08, 0.18, { ry: Math.PI / 2 });
  // warm windows on the hall
  b.windowGrid(0, -0.04, 0.76, 0.5, 0.1, 0.14, 2, 4, ["-z", "+x", "-x"]);
  b.win(-0.27, 0.13, 0.215, 0.06, 0.1, 0.012);
  b.win(0.27, 0.13, 0.215, 0.06, 0.1, 0.012);
  // clocktower
  b.box(PAL.cream, 0, 0.38, -0.06, 0.2, 0.48, 0.2, { rough: 0.8 });
  b.box(PAL.creamDark, 0, 0.86, -0.06, 0.24, 0.03, 0.24);
  for (const [dx, dz, alongX] of [
    [0, 0.041, false],
    [0, -0.161, false],
    [0.101, -0.06, true],
    [-0.101, -0.06, true],
  ] as const) {
    b.part(b.kit.cyl, 0xfff1cf, dx, 0.72, dz, 0.12, 0.012, 0.12, {
      rx: alongX ? 0 : Math.PI / 2,
      rz: alongX ? Math.PI / 2 : 0,
      glow: 0.55,
      glowColor: 0xffe1a4,
      shadow: false,
    });
  }
  b.box(PAL.terracottaDark, 0, 0.89, -0.06, 0.16, 0.06, 0.16);
  b.roof(b.kit.pyramid, PAL.terracotta, 0, 0.95, -0.06, 0.24, 0.2, 0.24, { rough: 0.7 });
  // golden finial
  b.cyl(PAL.gold, 0, 1.13, -0.06, 0.008, 0.08, { metal: 0.9, rough: 0.3, shadow: false });
  b.sphere(PAL.gold, 0, 1.22, -0.06, 0.03, { metal: 0.9, rough: 0.25, glow: 0.35, keepGlow: true });
  // flagpoles + lamps at the steps
  b.sphere(PAL.window, -0.36, 0.12, 0.38, 0.025, { glow: 1.1 });
  b.sphere(PAL.window, 0.36, 0.12, 0.38, 0.025, { glow: 1.1 });
  b.cyl(PAL.iron, -0.36, 0, 0.38, 0.008, 0.1, { shadow: false });
  b.cyl(PAL.iron, 0.36, 0, 0.38, 0.008, 0.1, { shadow: false });
}

function cottage(b: PartBuilder, upgraded: boolean, existing: boolean, variant: number): void {
  const wall = existing ? PAL.plasterOld : PAL.plaster;
  const roof = existing ? PAL.terracotta : PAL.amberRoof;
  // small garden lot
  b.box(existing ? 0x6f8f52 : 0x78985a, 0, 0, 0, 0.84, 0.02, 0.84, { rough: 1 });
  if (upgraded) {
    // taller townhouse, 3 floors
    const h = 0.5;
    b.box(wall, -0.06, 0.02, -0.04, 0.46, h, 0.4);
    b.roof(b.kit.gable, roof, -0.06, 0.02 + h, -0.04, 0.52, 0.18, 0.46);
    b.windowGrid(-0.06, -0.04, 0.46, 0.4, 0.04, 0.155, 3, 3);
    b.box(PAL.brickDark, 0.08, 0.5, -0.1, 0.05, 0.2, 0.05);
    // bay window + door
    b.box(0x8a5a3a, -0.06, 0.02, 0.165, 0.08, 0.12, 0.012);
    b.box(wall, 0.25, 0.02, 0.1, 0.16, 0.2, 0.22);
    b.roof(b.kit.gable, roof, 0.25, 0.22, 0.1, 0.2, 0.08, 0.25, { ry: Math.PI / 2 });
    b.win(0.25, 0.08, 0.215, 0.06, 0.07, 0.012);
    b.tree(0.3, -0.3, 0.9, variant > 0.5 ? 1 : 0);
    return;
  }
  // cosy cottage
  b.box(wall, -0.05, 0.02, -0.02, 0.44, 0.22, 0.36);
  b.roof(b.kit.gable, roof, -0.05, 0.24, -0.02, 0.5, 0.17, 0.42);
  b.box(PAL.brickDark, 0.08, 0.3, -0.1, 0.05, 0.14, 0.05);
  b.box(0x8a5a3a, -0.05, 0.02, 0.165, 0.07, 0.12, 0.012);
  b.win(-0.17, 0.09, 0.165, 0.065, 0.07, 0.012);
  b.win(0.07, 0.09, 0.165, 0.065, 0.07, 0.012);
  b.win(-0.17, 0.09, -0.205, 0.065, 0.07, 0.012);
  b.win(0.07, 0.09, -0.205, 0.065, 0.07, 0.012);
  if (!existing) {
    // annex + picket hedge
    b.box(wall, 0.26, 0.02, 0.14, 0.16, 0.14, 0.18);
    b.roof(b.kit.gable, roof, 0.26, 0.16, 0.14, 0.2, 0.08, 0.22, { ry: Math.PI / 2 });
    b.box(PAL.leaf2, -0.1, 0.02, 0.36, 0.5, 0.05, 0.04);
  } else {
    b.box(0x6b4a32, 0.22, 0.02, 0.3, 0.3, 0.04, 0.012);
  }
  b.tree(0.3, -0.28, 0.85, Math.floor(variant * 10));
}

function publicHousing(b: PartBuilder, upgraded: boolean): void {
  const floors = upgraded ? 5 : 4;
  const fh = 0.15;
  const h = floors * fh;
  b.box(PAL.concreteDark, 0, 0, 0, 0.84, 0.03, 0.66, { rough: 0.95 });
  b.box(0xdccbb0, 0, 0.03, 0, 0.72, h, 0.48);
  b.box(0xc9b598, -0.37, 0.03, 0, 0.04, h, 0.5);
  b.box(0xc9b598, 0.37, 0.03, 0, 0.04, h, 0.5);
  b.windowGrid(0, 0, 0.72, 0.48, 0.03, fh, floors, 5, ["+z", "-z"]);
  // warm terracotta balconies on the front face, every floor above ground
  for (let f = 1; f < floors; f++) {
    b.box(PAL.amberRoof, 0, 0.03 + f * fh - 0.004, 0.27, 0.66, 0.018, 0.07, { rough: 0.6 });
    b.box(0xe7d3b0, 0, 0.03 + f * fh + 0.014, 0.302, 0.66, 0.035, 0.008, { shadow: false });
  }
  // entrance canopy
  b.box(PAL.terracotta, 0, 0.12, 0.29, 0.18, 0.015, 0.1);
  // rooftop garden
  const top = 0.03 + h;
  b.box(0xb9a98e, 0, top, 0, 0.74, 0.03, 0.5);
  b.box(PAL.grass, -0.1, top + 0.03, 0, 0.44, 0.025, 0.36, { rough: 1 });
  b.sphere(PAL.leaf3, -0.24, top + 0.09, 0.08, 0.05);
  b.sphere(PAL.leaf2, -0.02, top + 0.085, -0.1, 0.045);
  b.sphere(PAL.leaf1, 0.06, top + 0.09, 0.1, 0.04);
  b.box(PAL.concrete, 0.25, top + 0.03, -0.05, 0.14, 0.08, 0.16);
}

function farm(b: PartBuilder, upgraded: boolean, existing: boolean): void {
  b.box(PAL.soil, 0, 0, 0, 0.9, 0.025, 0.9, { rough: 1 });
  // crop rows (golden / green alternate)
  for (let i = 0; i < 6; i++) {
    const z = -0.38 + i * 0.1;
    const c = i % 2 === 0 ? PAL.crop : PAL.cropGreen;
    b.box(c, 0.08, 0.025, z, 0.68, 0.05, 0.065, { rough: 0.95 });
  }
  // barn
  const barnX = -0.26;
  const barnZ = 0.22;
  b.box(existing ? PAL.brick : PAL.barn, barnX, 0.025, barnZ, 0.3, 0.19, 0.26);
  b.roof(b.kit.gable, 0x5a2b22, barnX, 0.215, barnZ, 0.34, 0.12, 0.3, { ry: Math.PI / 2 });
  b.box(0xf3e6cc, barnX, 0.025, barnZ + 0.131, 0.12, 0.13, 0.008, { shadow: false });
  b.box(existing ? PAL.brickDark : 0x8e3324, barnX, 0.03, barnZ + 0.136, 0.1, 0.11, 0.006, { shadow: false });
  // silo(s)
  const silos: [number, number][] = existing ? [[0.32, 0.3]] : [[0.3, 0.3], [0.16, 0.34]];
  if (upgraded) silos.push([0.36, 0.14]);
  for (const [x, z] of silos) {
    b.cyl(PAL.silo, x, 0.025, z, 0.065, 0.38, { metal: 0.5, rough: 0.45 });
    b.sphere(PAL.silo, x, 0.405, z, 0.065, { metal: 0.5, rough: 0.45 });
    b.cyl(PAL.steel, x, 0.12, z, 0.068, 0.012, { metal: 0.6, rough: 0.4, shadow: false });
  }
  if (upgraded) {
    // greenhouse
    b.box(0xcfeee5, -0.2, 0.025, -0.28, 0.32, 0.1, 0.2, { rough: 0.15, metal: 0.2 });
    b.roof(b.kit.gable, 0xbfe6dc, -0.2, 0.125, -0.28, 0.32, 0.07, 0.2, { rough: 0.15 });
  }
}

function powerPlant(b: PartBuilder, upgraded: boolean, existing: boolean): void {
  b.box(PAL.concreteDark, 0, 0, 0, 0.88, 0.03, 0.88, { rough: 0.95 });
  // turbine hall
  const hall = existing ? 0x7c7f86 : 0x8b95a3;
  b.box(hall, -0.1, 0.03, 0.12, 0.6, 0.27, 0.36, { rough: 0.7 });
  b.roof(b.kit.hip, existing ? 0x4f545c : 0x5f6b7a, -0.1, 0.3, 0.12, 0.64, 0.08, 0.4);
  // glowing energy band + core
  b.box(PAL.energy, -0.1, 0.17, 0.302, 0.5, 0.035, 0.008, { glow: 1.25, glowColor: 0xffb347, shadow: false });
  b.box(PAL.iron, 0.29, 0.03, 0.22, 0.16, 0.16, 0.16, { metal: 0.6, rough: 0.4 });
  b.sphere(0xffb347, 0.29, 0.24, 0.22, 0.06, { glow: 1.5, glowColor: 0xffa63d });
  b.cyl(PAL.steel, 0.29, 0.19, 0.22, 0.07, 0.02, { metal: 0.7, rough: 0.35 });
  // twin stacks / cooling towers
  if (existing) {
    for (const x of [-0.24, 0.04]) {
      b.cyl(PAL.brick, x, 0.03, -0.25, 0.06, 0.78, { rough: 0.8 });
      b.cyl(0xe9e2d6, x, 0.65, -0.25, 0.062, 0.05, { shadow: false });
      b.cyl(PAL.coral, x, 0.75, -0.25, 0.063, 0.04, { glow: 0.4, keepGlow: false, shadow: false });
    }
  } else {
    for (const x of [-0.22, 0.12]) {
      b.tower(0xd8d2c6, x, 0.03, -0.22, 0.14, 0.5, { rough: 0.85 });
      b.cyl(0xb8b0a2, x, 0.53, -0.22, 0.096, 0.02, { shadow: false });
    }
  }
  if (upgraded) {
    // battery bank
    for (let i = 0; i < 3; i++) b.box(0x2f6b74, 0.3 + (i - 1) * 0.0, 0.03, -0.12 - i * 0.1, 0.14, 0.08, 0.07, { metal: 0.4, rough: 0.4 });
    b.box(PAL.cyan, 0.3, 0.115, -0.22, 0.1, 0.01, 0.24, { glow: 0.9, shadow: false });
  }
  // pylons
  b.box(PAL.steel, 0.38, 0.03, -0.36, 0.02, 0.3, 0.02, { metal: 0.6 });
  b.box(PAL.steel, 0.38, 0.28, -0.36, 0.12, 0.012, 0.012, { metal: 0.6, shadow: false });
}

function park(b: PartBuilder, upgraded: boolean, variant: number): void {
  b.box(PAL.grassDark, 0, 0, 0, 0.9, 0.035, 0.9, { rough: 1 });
  b.box(PAL.grass, 0, 0.035, 0, 0.78, 0.03, 0.78, { rough: 1 });
  // cross paths
  b.box(0xd9c7a0, 0, 0.065, 0, 0.78, 0.006, 0.08, { rough: 1, shadow: false });
  b.box(0xd9c7a0, 0, 0.065, 0, 0.08, 0.006, 0.78, { rough: 1, shadow: false });
  // fountain / pond
  b.cyl(0xcfc2a6, 0, 0.065, 0, 0.13, 0.04, { rough: 0.8 });
  b.cyl(0x3cc8c0, 0, 0.07, 0, 0.105, 0.04, { rough: 0.15, metal: 0.1, glow: 0.35, glowColor: 0x6ad1c2 });
  b.cyl(0xe8f6f3, 0, 0.1, 0, 0.012, 0.08, { glow: 0.6, glowColor: 0xbff4ee, shadow: false });
  b.sphere(0xbff4ee, 0, 0.19, 0, 0.025, { glow: 0.7, rough: 0.2, shadow: false });
  // trees in the four quadrants
  const spots: [number, number, number][] = [
    [-0.25, -0.25, 1.15],
    [0.27, -0.22, 1.0],
    [-0.22, 0.27, 0.95],
    [0.24, 0.26, 1.2],
    [-0.33, 0.02, 0.75],
    [0.02, -0.33, 0.7],
  ];
  const v = Math.floor(variant * 7);
  spots.forEach(([x, z, s], i) => b.tree(x, z, s * 1.2, i + v));
  // benches + lamp
  b.box(0x8a6a4a, 0.12, 0.065, 0.2, 0.1, 0.025, 0.03, { shadow: false });
  b.cyl(PAL.iron, -0.12, 0.065, -0.14, 0.007, 0.13, { shadow: false });
  b.sphere(PAL.window, -0.12, 0.2, -0.14, 0.022, { glow: 1.1 });
  if (upgraded) {
    b.cyl(0xe8dcc4, 0.3, 0.065, 0.05, 0.08, 0.02);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      b.cyl(0xe8dcc4, 0.3 + Math.cos(a) * 0.065, 0.085, 0.05 + Math.sin(a) * 0.065, 0.008, 0.1, { shadow: false });
    }
    b.roof(b.kit.pyramid, PAL.terracotta, 0.3, 0.185, 0.05, 0.17, 0.07, 0.17, { ry: Math.PI / 4 });
  }
}

function workshop(b: PartBuilder, upgraded: boolean): void {
  b.box(PAL.concreteDark, 0, 0, 0, 0.88, 0.03, 0.8, { rough: 0.95 });
  const w = 0.74;
  const d = 0.56;
  b.box(PAL.brick, 0, 0.03, -0.02, w, 0.24, d, { rough: 0.85 });
  // sawtooth roof with warm skylight strips on the glazed faces (+Z)
  const teeth = 3;
  const td = d / teeth;
  for (let i = 0; i < teeth; i++) {
    const z = -0.02 - d / 2 + td * (i + 0.5);
    b.roof(b.kit.sawtooth, PAL.slate, 0, 0.27, z, w, 0.13, td, { rough: 0.6 });
    b.box(PAL.window, 0, 0.285, z + td / 2 - 0.004, w * 0.92, 0.09, 0.008, { glow: 1.0, shadow: false });
  }
  // brick details: windows, loading door, chimney
  b.windowGrid(0, -0.02, w, d, 0.06, 0.2, 1, 4, ["+z", "+x", "-x"]);
  b.box(0x5a4a3c, 0.22, 0.03, 0.262, 0.16, 0.15, 0.012, { shadow: false });
  b.cyl(PAL.brickDark, -0.28, 0.27, -0.22, 0.04, 0.32);
  b.cyl(0x2b2f36, -0.28, 0.59, -0.22, 0.044, 0.03, { shadow: false });
  // crates
  b.box(0xb07a45, -0.32, 0.03, 0.33, 0.09, 0.07, 0.07);
  b.box(0x9a6a3c, -0.22, 0.03, 0.34, 0.07, 0.05, 0.06);
  if (upgraded) {
    b.box(PAL.steel, 0.3, 0.27, -0.2, 0.12, 0.08, 0.1, { metal: 0.6, rough: 0.4 });
    b.cyl(PAL.steel, 0.3, 0.35, -0.2, 0.03, 0.06, { metal: 0.6 });
  }
}

function mine(b: PartBuilder, upgraded: boolean): void {
  b.box(0x4e4a46, 0, 0, 0, 0.88, 0.03, 0.88, { rough: 1 });
  const wood = 0x8b5a2b;
  const frame = upgraded ? PAL.coral : wood;
  // headframe: four posts + braces + sheave wheel
  const hx = -0.12;
  const hz = -0.08;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) b.box(frame, hx + sx * 0.09, 0.03, hz + sz * 0.09, 0.03, 0.66, 0.03, { rough: 0.7 });
  }
  for (const y of [0.2, 0.42, 0.64]) {
    b.box(frame, hx, y, hz - 0.09, 0.2, 0.02, 0.02, { shadow: false });
    b.box(frame, hx, y, hz + 0.09, 0.2, 0.02, 0.02, { shadow: false });
    b.box(frame, hx - 0.09, y, hz, 0.02, 0.02, 0.2, { shadow: false });
    b.box(frame, hx + 0.09, y, hz, 0.02, 0.02, 0.2, { shadow: false });
  }
  b.box(PAL.iron, hx, 0.69, hz, 0.24, 0.03, 0.24, { metal: 0.5 });
  b.part(b.kit.cyl, PAL.ironLight, hx, 0.8, hz, 0.18, 0.025, 0.18, { rx: Math.PI / 2, metal: 0.7, rough: 0.35 });
  b.cyl(PAL.iron, hx, 0.79, hz, 0.012, 0.02, { shadow: false });
  // inclined backstay
  b.box(frame, hx + 0.17, 0.32, hz, 0.03, 0.62, 0.03, { rz: 0.42 });
  // winding house
  b.box(0x9a8a74, 0.24, 0.03, -0.24, 0.24, 0.16, 0.2);
  b.roof(b.kit.gable, PAL.slateDark, 0.24, 0.19, -0.24, 0.27, 0.08, 0.23);
  b.win(0.24, 0.09, -0.135, 0.07, 0.05, 0.01);
  // ore hopper on legs + conveyor chute
  const px = 0.22;
  const pz = 0.2;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.box(PAL.iron, px + sx * 0.06, 0.03, pz + sz * 0.06, 0.02, 0.2, 0.02);
  b.roof(b.kit.hopper, 0x8c5a35, px, 0.22, pz, 0.24, 0.16, 0.24, { metal: 0.5, rough: 0.5 });
  const chute = b.group((hx + px) / 2, 0.36, (hz + pz) / 2, Math.atan2(px - hx, pz - hz));
  chute.box(0x2b2f36, 0, -0.006, 0, 0.06, 0.012, Math.hypot(px - hx, pz - hz) * 1.05, { rx: 0.55, shadow: false });
  // ore piles
  b.roof(b.kit.pyramid, PAL.oreBronze, -0.3, 0.03, 0.3, 0.16, 0.08, 0.14, { metal: 0.6, rough: 0.45, ry: 0.4 });
  b.roof(b.kit.pyramid, 0x7a6a5a, -0.18, 0.03, 0.34, 0.12, 0.06, 0.1, { ry: 0.9 });
  // mine cart
  b.box(PAL.ironLight, 0.04, 0.03, 0.32, 0.1, 0.05, 0.07, { metal: 0.6, rough: 0.4 });
  b.box(PAL.oreBronze, 0.04, 0.08, 0.32, 0.08, 0.015, 0.05, { metal: 0.6, rough: 0.4, shadow: false });
}

function steelMill(b: PartBuilder, upgraded: boolean): void {
  b.box(0x3c3a39, 0, 0, 0, 0.9, 0.03, 0.9, { rough: 1 });
  // casting hall
  b.box(0x4a4f58, 0.12, 0.03, 0.12, 0.6, 0.24, 0.4, { rough: 0.7, metal: 0.2 });
  b.roof(b.kit.gable, 0x30343b, 0.12, 0.27, 0.12, 0.64, 0.1, 0.44, { metal: 0.3, rough: 0.5 });
  // orange molten glow openings
  b.box(PAL.molten, 0.12, 0.04, 0.322, 0.36, 0.09, 0.008, { glow: 1.6, glowColor: 0xff8a2a, shadow: false });
  b.box(PAL.molten, 0.422, 0.06, 0.12, 0.008, 0.06, 0.2, { glow: 1.3, glowColor: 0xff8a2a, shadow: false });
  // blast furnace
  const fx = -0.24;
  const fz = -0.16;
  b.cyl(PAL.iron, fx, 0.03, fz, 0.15, 0.46, { metal: 0.6, rough: 0.45 });
  b.cone(PAL.iron, fx, 0.49, fz, 0.15, 0.12, { metal: 0.6, rough: 0.45 });
  for (const y of [0.14, 0.28, 0.42]) b.cyl(PAL.ironLight, fx, y, fz, 0.153, 0.015, { metal: 0.7, rough: 0.35, shadow: false });
  b.cyl(PAL.molten, fx, 0.04, fz, 0.155, 0.04, { glow: 1.4, glowColor: 0xff6a10, shadow: false });
  // downcomer pipe to the hall
  b.box(PAL.ironLight, fx + 0.15, 0.4, fz + 0.08, 0.28, 0.035, 0.035, { ry: -0.6, metal: 0.6, shadow: false });
  // dual tall smokestacks with banding
  for (const [x, z] of [
    [0.06, -0.3],
    [0.24, -0.3],
  ] as const) {
    b.cyl(0x3f434a, x, 0.03, z, 0.048, 0.98, { rough: 0.6 });
    b.cyl(0xe9e2d6, x, 0.82, z, 0.05, 0.04, { shadow: false });
    b.cyl(PAL.coral, x, 0.9, z, 0.05, 0.04, { shadow: false });
  }
  if (upgraded) {
    // exhaust scrubber unit
    b.box(0x6a8b7a, 0.36, 0.03, -0.12, 0.12, 0.22, 0.12, { metal: 0.3 });
    b.cyl(PAL.cyan, 0.36, 0.25, -0.12, 0.035, 0.01, { glow: 0.9, shadow: false });
  }
  // ladle cart
  b.cyl(0x2b2f36, -0.3, 0.03, 0.3, 0.06, 0.08, { metal: 0.6 });
  b.cyl(PAL.molten, -0.3, 0.105, 0.3, 0.05, 0.01, { glow: 1.5, glowColor: 0xff8a2a, shadow: false });
}

function port(b: PartBuilder, upgraded: boolean, pierReach: number): void {
  // Local +Z points out to sea. Quay deck over the water + pier extending seaward.
  b.box(PAL.concrete, 0, -0.1, -0.16, 0.92, 0.14, 0.6, { rough: 0.9 });
  const pierLen = 0.55 + pierReach;
  b.box(0x8b6a4a, 0.06, -0.05, 0.12 + pierLen / 2, 0.26, 0.05, pierLen, { rough: 0.9 });
  for (let i = 0; i < Math.round(pierLen / 0.18); i++) {
    const z = 0.16 + i * 0.18;
    b.cyl(0x5c4433, -0.06, -0.16, z, 0.018, 0.12, { shadow: false });
    b.cyl(0x5c4433, 0.18, -0.16, z, 0.018, 0.12, { shadow: false });
  }
  // quay edge + bollards
  b.box(PAL.quay, 0, 0.04, 0.12, 0.92, 0.015, 0.04, { shadow: false });
  for (const x of [-0.36, -0.18, 0.3]) b.cyl(0x2b2f36, x, 0.04, 0.1, 0.014, 0.035, { shadow: false });
  // iconic coral gantry crane straddling the quay, boom cantilevered over the sea
  const cx = -0.2;
  const legs: [number, number][] = [
    [cx - 0.1, -0.3],
    [cx + 0.1, -0.3],
    [cx - 0.1, 0.0],
    [cx + 0.1, 0.0],
  ];
  for (const [x, z] of legs) b.box(PAL.coral, x, 0.04, z, 0.03, 0.5, 0.03, { rough: 0.55 });
  b.box(PAL.coral, cx - 0.1, 0.5, -0.15, 0.035, 0.035, 0.34, { rough: 0.55 });
  b.box(PAL.coral, cx + 0.1, 0.5, -0.15, 0.035, 0.035, 0.34, { rough: 0.55 });
  b.box(PAL.coral, cx, 0.535, 0.06, 0.06, 0.035, 0.95, { rough: 0.55 });
  b.box(PAL.coral, cx, 0.57, -0.3, 0.07, 0.12, 0.07, { rough: 0.55 });
  b.box(0xf3e6cc, cx, 0.475, 0.32, 0.06, 0.06, 0.06);
  b.box(PAL.iron, cx, 0.3, 0.32, 0.006, 0.17, 0.006, { shadow: false });
  b.box(PAL.window, cx, 0.5, -0.03, 0.04, 0.025, 0.006, { glow: 1.0, shadow: false });
  // stacked colourful containers on the quay
  const colors = [PAL.teal, 0xe0a030, PAL.coral, 0x3b5b8c, PAL.grass, 0xd98b3a];
  const stacks: [number, number, number][] = upgraded
    ? [
        [0.12, -0.3, 3],
        [0.3, -0.3, 2],
        [0.12, -0.16, 2],
        [0.3, -0.16, 3],
      ]
    : [
        [0.14, -0.28, 2],
        [0.32, -0.28, 3],
        [0.22, -0.14, 1],
      ];
  let ci = 0;
  for (const [x, z, n] of stacks) {
    for (let k = 0; k < n; k++) {
      b.box(colors[ci++ % colors.length]!, x, 0.04 + k * 0.065, z, 0.16, 0.06, 0.1, { rough: 0.6, metal: 0.2 });
    }
  }
  // warehouse
  b.box(0x8f8a80, -0.36, 0.04, -0.33, 0.14, 0.12, 0.2);
  b.roof(b.kit.gable, PAL.slateDark, -0.36, 0.16, -0.33, 0.16, 0.06, 0.22, { ry: Math.PI / 2 });
}

function university(b: PartBuilder, upgraded: boolean): void {
  b.box(PAL.creamDark, 0, 0, 0, 0.9, 0.03, 0.9, { rough: 0.95 });
  // quad lawn
  b.box(PAL.grass, 0, 0.03, 0.1, 0.36, 0.012, 0.44, { rough: 1, shadow: false });
  // main block (back) + two wings
  const stone = PAL.sandstone;
  const roof = 0x55648a;
  b.box(stone, 0, 0.03, -0.27, 0.8, 0.28, 0.24);
  b.roof(b.kit.hip, roof, 0, 0.31, -0.27, 0.84, 0.1, 0.28, { rough: 0.6 });
  b.windowGrid(0, -0.27, 0.8, 0.24, 0.05, 0.12, 2, 5, ["+z", "-z"]);
  for (const sx of [-1, 1]) {
    b.box(stone, sx * 0.3, 0.03, 0.12, 0.2, 0.22, 0.5);
    b.roof(b.kit.hip, roof, sx * 0.3, 0.25, 0.12, 0.24, 0.08, 0.54, { ry: Math.PI / 2, rough: 0.6 });
    b.windowGrid(sx * 0.3, 0.12, 0.2, 0.5, 0.05, 0.11, 2, 3, [sx > 0 ? "-x" : "+x"]);
  }
  // iconic observatory dome with a glowing cyan slit
  b.cyl(0xe8dcc4, 0.12, 0.41, -0.27, 0.12, 0.12);
  b.sphere(PAL.indigo, 0.12, 0.53, -0.27, 0.12, { metal: 0.55, rough: 0.3 });
  b.box(PAL.cyan, 0.12, 0.54, -0.163, 0.03, 0.1, 0.02, { glow: 1.3, rx: -0.5, shadow: false });
  // spire on the other side of the main block
  b.box(stone, -0.24, 0.41, -0.27, 0.1, 0.16, 0.1);
  b.cone(roof, -0.24, 0.57, -0.27, 0.06, 0.32, { rough: 0.5 });
  b.sphere(PAL.gold, -0.24, 0.9, -0.27, 0.018, { metal: 0.9, rough: 0.3, glow: 0.3 });
  // tree in the quad
  b.tree(0, 0.16, 1.1, 0);
  if (upgraded) {
    b.box(0x6fa7c0, 0, 0.03, 0.4, 0.3, 0.1, 0.08, { rough: 0.15, metal: 0.3 });
    b.box(PAL.cyan, 0, 0.135, 0.4, 0.3, 0.008, 0.08, { glow: 0.8, shadow: false });
  }
}

function station(b: PartBuilder, upgraded: boolean): void {
  // gravel bed + rails along X at the back
  b.box(0x5e5853, 0, 0, -0.24, 0.98, 0.03, 0.34, { rough: 1 });
  for (const z of [-0.31, -0.17]) {
    b.box(0x9aa3ad, 0, 0.03, z - 0.03, 0.98, 0.015, 0.012, { metal: 0.8, rough: 0.3, shadow: false });
    b.box(0x9aa3ad, 0, 0.03, z + 0.03, 0.98, 0.015, 0.012, { metal: 0.8, rough: 0.3, shadow: false });
  }
  // platform + station hall at the front
  b.box(PAL.concrete, 0, 0, 0.0, 0.92, 0.07, 0.16, { rough: 0.9 });
  b.box(PAL.laneDash, 0, 0.07, -0.072, 0.92, 0.003, 0.012, { shadow: false });
  b.box(PAL.cream, 0, 0, 0.26, 0.6, 0.2, 0.32);
  b.roof(b.kit.hip, PAL.terracotta, 0, 0.2, 0.26, 0.66, 0.1, 0.36);
  b.windowGrid(0, 0.26, 0.6, 0.32, 0.03, 0.15, 1, 4, ["+z"]);
  b.box(0x5a4a3c, 0, 0, 0.422, 0.12, 0.13, 0.01, { shadow: false });
  // arched glass canopy over the tracks (barrel vault on columns)
  for (const x of [-0.38, 0, 0.38]) {
    b.box(PAL.steel, x, 0.07, -0.02, 0.022, 0.15, 0.022, { metal: 0.6 });
    b.box(PAL.steel, x, 0.03, -0.42, 0.022, 0.19, 0.022, { metal: 0.6 });
  }
  b.part(b.kit.cyl, 0x5fa8a0, 0, 0.215, -0.22, 0.09, 0.94, 0.44, {
    rz: Math.PI / 2,
    metal: 0.1,
    rough: 0.5,
  });
  // glowing transit sign on a post
  b.cyl(PAL.iron, 0.4, 0, 0.36, 0.01, 0.3, { shadow: false });
  b.box(0x10303a, 0.4, 0.28, 0.36, 0.14, 0.07, 0.025);
  b.box(PAL.cyan, 0.4, 0.29, 0.374, 0.12, 0.05, 0.004, { glow: 1.4, shadow: false });
  b.box(PAL.cyan, 0.4, 0.29, 0.346, 0.12, 0.05, 0.004, { glow: 1.4, shadow: false });
  // tiny commuter train
  b.box(0xeadcc0, -0.2, 0.05, -0.24, 0.36, 0.09, 0.1, { rough: 0.5 });
  b.box(PAL.teal, -0.2, 0.08, -0.24, 0.365, 0.025, 0.104, { rough: 0.5, shadow: false });
  b.win(-0.2, 0.1, -0.188, 0.3, 0.025, 0.006, 0.8);
  if (upgraded) b.box(PAL.gold, 0, 0.3, 0.26, 0.12, 0.04, 0.12, { metal: 0.6, rough: 0.35, glow: 0.4 });
}

function commercial(b: PartBuilder, upgraded: boolean): void {
  b.box(PAL.concreteDark, 0, 0, 0, 0.88, 0.03, 0.82, { rough: 0.95 });
  // podium with warm amber shopfront
  b.box(0xcab79a, 0, 0.03, -0.02, 0.78, 0.16, 0.62);
  b.box(0xffb347, 0, 0.04, 0.292, 0.7, 0.1, 0.008, { glow: 1.15, glowColor: 0xffb347, shadow: false });
  b.box(0xffb347, 0.392, 0.04, -0.02, 0.008, 0.1, 0.5, { glow: 1.0, glowColor: 0xffb347, shadow: false });
  b.box(PAL.coral, 0, 0.15, 0.32, 0.74, 0.02, 0.06, { rough: 0.6 });
  // terraced glass tiers
  const tiers: [number, number, number][] = upgraded
    ? [
        [0.62, 0.46, 0.24],
        [0.48, 0.36, 0.22],
        [0.36, 0.26, 0.24],
      ]
    : [
        [0.62, 0.46, 0.22],
        [0.46, 0.34, 0.24],
      ];
  let y = 0.19;
  let zOff = -0.06;
  for (const [w, d, h] of tiers) {
    b.box(PAL.glass, 0, y, zOff, w, h, d, { metal: 0.35, rough: 0.18 });
    b.box(0xe6dccb, 0, y + h, zOff, w + 0.02, 0.018, d + 0.02, { shadow: false });
    // lit floor bands
    b.box(PAL.window, 0, y + h * 0.45, zOff + d / 2 + 0.003, w * 0.9, 0.02, 0.006, { glow: 0.6, shadow: false });
    // roof terrace planters
    b.box(PAL.grass, 0, y + h + 0.018, zOff + d / 2 + 0.03, w * 0.8, 0.02, 0.04, { rough: 1, shadow: false });
    y += h + 0.018;
    zOff -= 0.04;
  }
  // rooftop sign
  b.box(0x1b2230, 0.14, y, zOff + 0.04, 0.16, 0.06, 0.02);
  b.box(PAL.gold, 0.14, y + 0.01, zOff + 0.052, 0.14, 0.04, 0.004, { glow: 1.0, shadow: false });
}

// ---------------------------------------------------------------------------
// Roads, floodwalls, terrain features
// ---------------------------------------------------------------------------

export interface RoadConnections {
  n: boolean; // -Z (y - 1)
  s: boolean; // +Z (y + 1)
  e: boolean; // +X (x + 1)
  w: boolean; // -X (x - 1)
}

export function buildRoad(
  kit: MeshKit,
  c: RoadConnections,
  opts: { mode?: PaintMode; causeway?: boolean; lamp?: boolean } = {},
): Container3D {
  const root = new Container3D({ label: "road" });
  const b = new PartBuilder(kit, root, opts.mode ?? "normal");
  const inset = 0.4775;
  const x0 = c.w ? -0.5 : -inset;
  const x1 = c.e ? 0.5 : inset;
  const z0 = c.n ? -0.5 : -inset;
  const z1 = c.s ? 0.5 : inset;
  const baseY = opts.causeway ? -0.04 : 0;
  if (opts.causeway) {
    b.box(PAL.concreteDark, (x0 + x1) / 2, -0.12, (z0 + z1) / 2, x1 - x0, 0.08, z1 - z0, { rough: 0.95 });
    for (const [px, pz] of [
      [-0.3, -0.3],
      [0.3, -0.3],
      [-0.3, 0.3],
      [0.3, 0.3],
    ] as const) {
      b.cyl(0x6b6460, px, -0.16, pz, 0.025, 0.06, { shadow: false });
    }
  }
  // warm sidewalks (deck)
  b.box(PAL.sidewalk, (x0 + x1) / 2, baseY, (z0 + z1) / 2, x1 - x0, 0.025, z1 - z0, { rough: 0.9 });
  const ay = baseY + 0.025;
  const aw = 0.5;
  // asphalt centre + arms
  b.box(PAL.asphalt, 0, ay, 0, aw, 0.012, aw, { rough: 0.85, shadow: false });
  const arm = (dx: number, dz: number): void => {
    const len = 0.5 - aw / 2;
    const cx = dx * (aw / 2 + len / 2);
    const cz = dz * (aw / 2 + len / 2);
    if (dx !== 0) b.box(PAL.asphalt, cx, ay, 0, len, 0.012, aw, { rough: 0.85, shadow: false });
    else b.box(PAL.asphalt, 0, ay, cz, aw, 0.012, len, { rough: 0.85, shadow: false });
    // lane dash
    const mx = dx * 0.36;
    const mz = dz * 0.36;
    if (dx !== 0) b.box(PAL.laneDash, mx, ay + 0.012, 0, 0.09, 0.003, 0.018, { shadow: false, rough: 0.6 });
    else b.box(PAL.laneDash, 0, ay + 0.012, mz, 0.018, 0.003, 0.09, { shadow: false, rough: 0.6 });
  };
  if (c.n) arm(0, -1);
  if (c.s) arm(0, 1);
  if (c.e) arm(1, 0);
  if (c.w) arm(-1, 0);
  const count = Number(c.n) + Number(c.s) + Number(c.e) + Number(c.w);
  if (count >= 3) {
    // crossing stripes at junctions
    for (let i = -2; i <= 2; i++) b.box(0xe9e2d6, i * 0.07, ay + 0.012, 0, 0.035, 0.002, 0.035, { shadow: false });
  }
  if (opts.lamp && b.mode === "normal") {
    const lx = c.e && !c.w ? -0.4 : 0.4;
    const lz = c.s && !c.n ? -0.4 : 0.4;
    b.cyl(PAL.iron, lx, ay, lz, 0.008, 0.2, { shadow: false });
    b.sphere(PAL.window, lx, ay + 0.21, lz, 0.022, { glow: 1.2 });
  }
  return root;
}

/**
 * Concrete/steel coastal embankment along the seaward edge of a waterfront tile.
 * `seaDir` is the local direction that faces the open sea, in tile units.
 */
export function buildFloodwall(kit: MeshKit, seaDir: { dx: number; dy: number }, mode: PaintMode = "normal"): Container3D {
  const root = new Container3D({ label: "floodwall" });
  root.rotation.y = Math.atan2(seaDir.dx, seaDir.dy);
  const b = new PartBuilder(kit, root, mode);
  // wall along local +Z edge (rotated to face the sea)
  b.box(PAL.concrete, 0, -0.14, 0.43, 1.0, 0.32, 0.1, { rough: 0.85 });
  b.box(PAL.steel, 0, 0.18, 0.43, 1.0, 0.025, 0.12, { metal: 0.6, rough: 0.4 });
  b.box(PAL.concreteDark, 0, -0.14, 0.36, 1.0, 0.1, 0.06, { rough: 0.95 });
  // buttresses on the landward side
  for (const x of [-0.33, 0, 0.33]) b.box(PAL.concreteDark, x, -0.14, 0.33, 0.06, 0.26, 0.08);
  // hazard stripe + beacon posts
  b.box(PAL.gold, 0, 0.1, 0.483, 1.0, 0.03, 0.006, { shadow: false, glow: 0.25 });
  for (const x of [-0.46, 0.46]) {
    b.box(PAL.steel, x, 0.2, 0.43, 0.04, 0.06, 0.04, { metal: 0.6 });
    b.sphere(PAL.coral, x, 0.27, 0.43, 0.018, { glow: 1.0, shadow: false });
  }
  return root;
}

export function buildOreOutcrop(kit: MeshKit, remaining: number, max: number, variant: number): Container3D {
  const root = new Container3D({ label: "ore" });
  const b = new PartBuilder(kit, root, "normal");
  const ratio = max > 0 ? Math.max(0, Math.min(1, remaining / max)) : 0;
  const spent = remaining <= 0;
  const k = spent ? 0.35 : 0.45 + 0.55 * ratio;
  const rot = variant * Math.PI * 2;
  // boulders
  b.part(kit.octa, PAL.rock, -0.22, 0.04, 0.18, 0.26, 0.16, 0.22, { ry: rot, rough: 0.95 });
  b.part(kit.octa, 0x3d434b, 0.24, 0.03, -0.2, 0.2, 0.12, 0.18, { ry: rot + 1, rough: 0.95 });
  // crystals
  const crystal = spent ? PAL.oreSpent : PAL.oreBronze;
  const crystal2 = spent ? 0x5e5750 : PAL.oreIron;
  const mo: PartOptions = spent ? { rough: 0.95 } : { metal: 0.6, rough: 0.32, glow: 0.35, glowColor: 0xffb070 };
  const mo2: PartOptions = spent ? { rough: 0.95 } : { metal: 0.85, rough: 0.28 };
  const spots: [number, number, number, number, PartOptions][] = [
    [0.05, -0.02, 0.22, crystal, mo],
    [-0.04, 0.06, 0.15, crystal2, mo2],
    [0.13, 0.1, 0.12, crystal, mo],
    [-0.12, -0.14, 0.13, crystal2, mo2],
  ];
  for (const [x, z, h, c, o] of spots) {
    const hh = h * k;
    b.part(kit.octa, c, x, hh * 0.45, z, 0.1 * (0.6 + k * 0.4), hh * 1.25, 0.1 * (0.6 + k * 0.4), {
      ...o,
      ry: rot + x * 9,
      rz: (z - 0.02) * 1.6,
    });
  }
  return root;
}

export function buildTileHighlight(kit: MeshKit, geometry: "frame" | "pad" | "frameThin" | "brackets", color: number, alpha: number): Mesh3D {
  const g =
    geometry === "frame" ? kit.frame : geometry === "pad" ? kit.pad : geometry === "frameThin" ? kit.frameThin : kit.brackets;
  return new Mesh3D({
    geometry: g,
    material: kit.flat(color, alpha),
    castShadow: false,
    receiveShadow: false,
  });
}

// ---------------------------------------------------------------------------
// Vehicles
// ---------------------------------------------------------------------------


/** Tiny car, forward = local +Z. */
export function buildCar(kit: MeshKit, color: number): Container3D {
  const root = new Container3D({ label: "car" });
  const b = new PartBuilder(kit, root, "normal");
  b.box(color, 0, 0.008, 0, 0.065, 0.032, 0.12, { rough: 0.45, metal: 0.25, shadow: false });
  b.box(mixColor(color, 0xffffff, 0.25), 0, 0.04, -0.01, 0.055, 0.025, 0.06, { rough: 0.3, shadow: false });
  b.box(0xfff3c4, 0, 0.018, 0.061, 0.05, 0.012, 0.004, { glow: 1.4, shadow: false });
  b.box(0xff4d4d, 0, 0.02, -0.061, 0.05, 0.01, 0.004, { glow: 1.0, shadow: false });
  return root;
}

/** Small cargo boat, forward = local +Z. */
export function buildBoat(kit: MeshKit, big = false): Container3D {
  const root = new Container3D({ label: "boat" });
  const b = new PartBuilder(kit, root, "normal");
  const s = big ? 1.4 : 1;
  b.roof(kit.hull, 0x2b3a55, 0, -0.06, 0, 0.18 * s, 0.07, 0.5 * s, { rough: 0.6 });
  b.box(0x2b3a55, 0, -0.06, 0.25 * s, 0.127 * s, 0.07, 0.127 * s, { ry: Math.PI / 4, shadow: false });
  b.box(PAL.coral, 0, -0.005, 0, 0.181 * s, 0.015, 0.5 * s, { shadow: false });
  b.box(0xeadcc0, 0, 0.01, -0.17 * s, 0.13 * s, 0.09, 0.09 * s);
  b.win(0, 0.06, -0.12 * s, 0.1 * s, 0.025, 0.006, 1.0);
  const colors = [PAL.teal, 0xe0a030, PAL.coral, 0x3b5b8c];
  for (let i = 0; i < (big ? 4 : 2); i++) {
    b.box(colors[i % colors.length]!, 0, 0.01, (-0.04 + i * 0.09) * s, 0.13 * s, 0.05, 0.08 * s, { rough: 0.6, shadow: false });
  }
  b.sphere(0xfff3c4, 0, 0.12, -0.17 * s, 0.012, { glow: 1.4, shadow: false });
  return root;
}
