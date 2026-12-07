/**
 * Loop City renderer palette + colour helpers (no Pixi imports, shared by 3D and 2D renderers).
 * Warm dusk miniature harbour, after public/art/hero-harbor.svg.
 */

export function mixColor(a: number, b: number, t: number): number {
  const k = Math.max(0, Math.min(1, t));
  const ar = (a >> 16) & 255;
  const ag = (a >> 8) & 255;
  const ab = a & 255;
  const br = (b >> 16) & 255;
  const bg = (b >> 8) & 255;
  const bb = b & 255;
  const r = Math.round(ar + (br - ar) * k);
  const g = Math.round(ag + (bg - ag) * k);
  const bl = Math.round(ab + (bb - ab) * k);
  return (r << 16) | (g << 8) | bl;
}

/** Desaturate + darken: the "not operating" look. */
export function dimColor(c: number): number {
  const r = (c >> 16) & 255;
  const g = (c >> 8) & 255;
  const b = c & 255;
  const lum = Math.round(r * 0.3 + g * 0.59 + b * 0.11);
  const grey = (lum << 16) | (lum << 8) | lum;
  return mixColor(mixColor(c, grey, 0.6), 0x1b2230, 0.38);
}

// ---------------------------------------------------------------------------
// Palette (warm dusk miniature harbour)
// ---------------------------------------------------------------------------

export const PAL = {
  navy: 0x0b1324,
  boardTop: 0x1f2a3a,
  walnut: 0x4a3428,
  walnutDark: 0x33241c,
  brass: 0xc29a55,
  cream: 0xeadcc0,
  creamDark: 0xcdb895,
  plaster: 0xe8d2ae,
  plasterOld: 0xd8bf98,
  sandstone: 0xd9b98a,
  terracotta: 0xc4643f,
  terracottaDark: 0x9e4a30,
  amberRoof: 0xd98b3a,
  brick: 0xa4523c,
  brickDark: 0x7e3c2d,
  slate: 0x4b5563,
  slateDark: 0x363d48,
  iron: 0x353a42,
  ironLight: 0x565d68,
  concrete: 0xbdb7aa,
  concreteDark: 0x8f8a80,
  steel: 0x8a939e,
  gold: 0xf2c14e,
  teal: 0x2fb3a5,
  coral: 0xe05a47,
  indigo: 0x4a55c8,
  cyan: 0x5ce1e6,
  emerald: 0x2f9e6a,
  grass: 0x4caf72,
  grassDark: 0x2f7d4f,
  leaf1: 0x2f7d4f,
  leaf2: 0x3f9a5a,
  leaf3: 0x5bb36b,
  trunk: 0x6b4a32,
  soil: 0x7a5a3a,
  crop: 0xd9b84a,
  cropGreen: 0x86a84a,
  barn: 0xb8442f,
  silo: 0xc9ccd1,
  window: 0xffc56b,
  windowDim: 0x2a3340,
  glass: 0x6fa7c0,
  asphalt: 0x2d333d,
  sidewalk: 0xc9b99a,
  laneDash: 0xf2c14e,
  water: 0x1d8c8a,
  waterDeep: 0x125a63,
  quay: 0xc9b48a,
  plains: [0x84a463, 0x8cad6a, 0x80a05f, 0x89aa67] as const,
  oreGround: [0x58616a, 0x5f6871] as const,
  rock: 0x454c55,
  oreBronze: 0xc07a3c,
  oreIron: 0x9aa7b4,
  oreSpent: 0x6b625a,
  molten: 0xff7a1a,
  energy: 0xffa63d,
} as const;

export const GHOST_VALID = 0x34d399;
export const GHOST_INVALID = 0xf05252;
export const CAR_COLORS = [0xe05a47, 0xf2c14e, 0x2fb3a5, 0xeadcc0, 0x5b7bd5, 0xd98b3a] as const;
