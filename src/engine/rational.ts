/**
 * Exact rational arithmetic on bigint, used for weighted support and
 * election vote shares. Rounding happens only for display.
 */
import type { RationalJSON } from "./types.ts";

export interface Rational {
  readonly num: bigint;
  readonly den: bigint;
}

function absBig(v: bigint): bigint {
  return v < 0n ? -v : v;
}

function gcd(a: bigint, b: bigint): bigint {
  let x = absBig(a);
  let y = absBig(b);
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

export function rational(num: bigint | number, den: bigint | number = 1n): Rational {
  let n = typeof num === "bigint" ? num : BigInt(num);
  let d = typeof den === "bigint" ? den : BigInt(den);
  if (d === 0n) throw new Error("rational: zero denominator");
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const g = gcd(n, d);
  return { num: n / g, den: d / g };
}

export const ZERO: Rational = rational(0n);

export function add(a: Rational, b: Rational): Rational {
  return rational(a.num * b.den + b.num * a.den, a.den * b.den);
}

export function sub(a: Rational, b: Rational): Rational {
  return rational(a.num * b.den - b.num * a.den, a.den * b.den);
}

export function mul(a: Rational, b: Rational): Rational {
  return rational(a.num * b.num, a.den * b.den);
}

export function div(a: Rational, b: Rational): Rational {
  if (b.num === 0n) throw new Error("rational: division by zero");
  return rational(a.num * b.den, a.den * b.num);
}

/** -1, 0, 1 */
export function cmp(a: Rational, b: Rational): number {
  const l = a.num * b.den;
  const r = b.num * a.den;
  return l < r ? -1 : l > r ? 1 : 0;
}

export function gte(a: Rational, b: Rational): boolean {
  return cmp(a, b) >= 0;
}

export function sum(values: readonly Rational[]): Rational {
  return values.reduce((acc, v) => add(acc, v), ZERO);
}

export function toJSON(r: Rational): RationalJSON {
  return { num: r.num.toString(), den: r.den.toString() };
}

export function fromJSON(r: RationalJSON): Rational {
  return rational(BigInt(r.num), BigInt(r.den));
}

export function toNumber(r: Rational): number {
  return Number(r.num) / Number(r.den);
}

/** Round half away from zero to `digits` decimals, returned as a number (display only). */
export function toRounded(r: Rational, digits = 1): number {
  const scale = 10n ** BigInt(digits);
  const scaled = r.num * scale;
  const q = scaled / r.den;
  const rem = absBig(scaled % r.den);
  let rounded = q;
  if (rem * 2n >= r.den) rounded += scaled < 0n ? -1n : 1n;
  return Number(rounded) / Number(scale);
}
