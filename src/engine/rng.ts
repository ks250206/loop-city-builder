/**
 * Deterministic, serializable PRNG streams (Mulberry32).
 *
 * Each stream's state is a single uint32 stored in `GameState.rng`, so the
 * whole generator survives JSON round-trips. Streams are independent: drawing
 * from `shuffle` never perturbs `reward`, `event` or `terrain`.
 */
import type { StreamId } from "./types.ts";

export const STREAM_IDS: readonly StreamId[] = ["terrain", "shuffle", "reward", "event"];

/** One Mulberry32 step: returns the advanced state and a uint32 output. */
export function mulberry32Step(state: number): { state: number; value: number } {
  const next = (state + 0x6d2b79f5) >>> 0;
  let t = next;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return { state: next, value: (t ^ (t >>> 14)) >>> 0 };
}

/** SplitMix32-style avalanche used to derive independent stream seeds. */
export function mix32(input: number): number {
  let z = (input + 0x9e3779b9) >>> 0;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
  return (z ^ (z >>> 16)) >>> 0;
}

/** Normalizes a numeric or string seed into a uint32. */
export function normalizeSeed(seed: number | string): number {
  if (typeof seed === "number" && Number.isFinite(seed)) {
    return (Math.trunc(seed) >>> 0) >>> 0;
  }
  const text = String(seed).trim();
  if (/^\d+$/.test(text)) {
    const parsed = Number(text);
    if (Number.isSafeInteger(parsed)) {
      return (parsed >>> 0) >>> 0;
    }
  }
  // FNV-1a 32-bit
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function deriveStreams(seed: number): Record<StreamId, number> {
  const base = normalizeSeed(seed);
  const out = {} as Record<StreamId, number>;
  STREAM_IDS.forEach((id, index) => {
    out[id] = mix32((base ^ Math.imul(index + 1, 0x632be5ab)) >>> 0);
  });
  return out;
}

/** A mutable cursor over one stream stored inside a (draft) state object. */
export interface RngCursor {
  nextUint32(): number;
  /** Float in [0, 1). */
  next(): number;
  /** Integer in [0, maxExclusive). */
  int(maxExclusive: number): number;
  /** Integer in [min, max] inclusive. */
  range(min: number, max: number): number;
  chance(p: number): boolean;
  pick<T>(items: readonly T[]): T;
  shuffle<T>(items: readonly T[]): T[];
}

export function cursorFor(rng: Record<StreamId, number>, stream: StreamId): RngCursor {
  const nextUint32 = (): number => {
    const step = mulberry32Step(rng[stream]);
    rng[stream] = step.state;
    return step.value;
  };
  const next = (): number => nextUint32() / 4294967296;
  const int = (maxExclusive: number): number => {
    if (maxExclusive <= 0) return 0;
    return Math.floor(next() * maxExclusive);
  };
  return {
    nextUint32,
    next,
    int,
    range: (min, max) => min + int(max - min + 1),
    chance: (p) => next() < p,
    pick: (items) => {
      if (items.length === 0) throw new Error("rng.pick on empty list");
      return items[int(items.length)] as (typeof items)[number];
    },
    shuffle: (items) => {
      const out = items.slice();
      for (let i = out.length - 1; i > 0; i--) {
        const j = int(i + 1);
        const tmp = out[i] as (typeof out)[number];
        out[i] = out[j] as (typeof out)[number];
        out[j] = tmp;
      }
      return out;
    },
  };
}

/** A standalone cursor (used by bots and map generation tooling). */
export function standaloneRng(seed: number): RngCursor & { state(): number } {
  const holder: Record<StreamId, number> = { terrain: mix32(seed >>> 0), shuffle: 0, reward: 0, event: 0 };
  const cursor = cursorFor(holder, "terrain");
  return { ...cursor, state: () => holder.terrain };
}
