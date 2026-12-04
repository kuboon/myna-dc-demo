/**
 * Just enough CBOR (RFC 8949) for mdoc: decode anything a wallet sends, encode the requests we build.
 *
 * Maps decode to `Map` (mdoc keys are a mix of strings and integers). A tagged item decodes to
 * {@link Tagged} and keeps the exact bytes it was decoded from in `raw`, because an mdoc's
 * `IssuerSignedItemBytes` is hashed as received — re-encoding would not reproduce the digest.
 */

import { b64uEncode, type Bytes, concat, i2osp, td, te } from "./bytes.ts";

export class Tagged {
  constructor(
    readonly tag: number,
    readonly value: CborValue,
    readonly raw?: Bytes,
  ) {}
}

export type CborValue =
  | number
  | string
  | boolean
  | null
  | undefined
  | Bytes
  | CborValue[]
  | Map<CborValue, CborValue>
  | Tagged
  | { simple: number }
  | { [key: string]: CborValue };

export function cborDecode(bytes: Bytes): CborValue {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = 0;

  const length = (ai: number): number => {
    if (ai < 24) return ai;
    if (ai === 24) return dv.getUint8(p++);
    if (ai === 25) return (p += 2, dv.getUint16(p - 2));
    if (ai === 26) return (p += 4, dv.getUint32(p - 4));
    if (ai === 27) {
      p += 8;
      return dv.getUint32(p - 8) * 2 ** 32 + dv.getUint32(p - 4);
    }
    if (ai === 31) return -1;
    throw new Error(`CBOR: bad additional info ${ai}`);
  };

  const half = (h: number): number => {
    const sign = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, f = h & 1023;
    if (e === 0) return sign * 2 ** -14 * (f / 1024);
    if (e === 31) return f ? NaN : sign * Infinity;
    return sign * 2 ** (e - 15) * (1 + f / 1024);
  };

  const item = (): CborValue => {
    const start = p;
    const ib = dv.getUint8(p++), major = ib >> 5, ai = ib & 31;
    switch (major) {
      case 0:
        return length(ai);
      case 1:
        return -1 - length(ai);
      case 2:
      case 3: {
        const n = length(ai);
        if (n < 0) {
          const chunks: CborValue[] = [];
          while (dv.getUint8(p) !== 0xff) chunks.push(item());
          p++;
          return major === 2
            ? concat(...(chunks as Bytes[]))
            : (chunks as string[]).join("");
        }
        const b = bytes.slice(p, p + n);
        p += n;
        return major === 2 ? b : td.decode(b);
      }
      case 4: {
        const n = length(ai), a: CborValue[] = [];
        if (n < 0) {
          while (dv.getUint8(p) !== 0xff) a.push(item());
          p++;
        } else for (let i = 0; i < n; i++) a.push(item());
        return a;
      }
      case 5: {
        const n = length(ai), m = new Map<CborValue, CborValue>();
        const entry = () => {
          const k = item();
          m.set(k, item());
        };
        if (n < 0) {
          while (dv.getUint8(p) !== 0xff) entry();
          p++;
        } else for (let i = 0; i < n; i++) entry();
        return m;
      }
      case 6: {
        const tag = length(ai);
        const value = item();
        return new Tagged(tag, value, bytes.slice(start, p));
      }
      default: {
        if (ai === 20) return false;
        if (ai === 21) return true;
        if (ai === 22) return null;
        if (ai === 23) return undefined;
        if (ai === 25) return (p += 2, half(dv.getUint16(p - 2)));
        if (ai === 26) return (p += 4, dv.getFloat32(p - 4));
        if (ai === 27) return (p += 8, dv.getFloat64(p - 8));
        if (ai < 24) return { simple: ai };
        if (ai === 24) return { simple: dv.getUint8(p++) };
        throw new Error(`CBOR: bad simple value ${ai}`);
      }
    }
  };

  return item();
}

export function cborEncode(value: CborValue): Bytes {
  const out: number[] = [];
  const head = (major: number, n: number) => {
    const m = major << 5;
    if (n < 24) out.push(m | n);
    else if (n < 256) out.push(m | 24, n);
    else if (n < 65536) out.push(m | 25, n >> 8, n & 255);
    else if (n < 2 ** 32) out.push(m | 26, ...i2osp(n, 4));
    else out.push(m | 27, ...i2osp(n, 8));
  };
  const bytes = (b: Uint8Array) => {
    for (const x of b) out.push(x);
  };
  const enc = (v: CborValue): void => {
    if (v === null) out.push(0xf6);
    else if (v === undefined) out.push(0xf7);
    else if (v === true) out.push(0xf5);
    else if (v === false) out.push(0xf4);
    else if (typeof v === "number") {
      if (!Number.isInteger(v)) throw new Error("CBOR: floats are not encoded");
      v >= 0 ? head(0, v) : head(1, -1 - v);
    } else if (typeof v === "string") {
      const b = te.encode(v);
      head(3, b.length);
      bytes(b);
    } else if (v instanceof Uint8Array) {
      head(2, v.length);
      bytes(v);
    } else if (Array.isArray(v)) {
      head(4, v.length);
      v.forEach(enc);
    } else if (v instanceof Tagged) {
      head(6, v.tag);
      enc(v.value);
    } else if (v instanceof Map) {
      head(5, v.size);
      for (const [k, x] of v) {
        enc(k);
        enc(x);
      }
    } else {
      const entries = Object.entries(v);
      head(5, entries.length);
      for (const [k, x] of entries) {
        enc(k);
        enc(x);
      }
    }
  };
  enc(value);
  return new Uint8Array(out);
}

/** Read a key from a decoded CBOR map (or a plain object). */
export function get(m: CborValue, key: string | number): CborValue {
  if (m instanceof Map) return m.get(key);
  if (m && typeof m === "object" && !(m instanceof Uint8Array)) {
    return (m as Record<string, CborValue>)[String(key)];
  }
  return undefined;
}

/** `#6.24(bstr .cbor X)` → X. Anything else comes back as it is. */
export function unwrap24(v: CborValue): CborValue {
  return v instanceof Tagged && v.tag === 24 && v.value instanceof Uint8Array
    ? cborDecode(v.value)
    : v;
}

/** A decoded CBOR value as something `JSON.stringify` can show. */
export function plain(v: CborValue): unknown {
  if (v instanceof Uint8Array) {
    return {
      bytes: v.length,
      b64u: v.length <= 96
        ? b64uEncode(v)
        : `${b64uEncode(v.subarray(0, 48))}…`,
    };
  }
  if (v instanceof Tagged) {
    if (v.tag === 0 || v.tag === 1004) return v.value;
    if (v.tag === 1 && typeof v.value === "number") {
      return new Date(v.value * 1000).toISOString();
    }
    if (v.tag === 24) {
      try {
        return { tag24: plain(unwrap24(v)) };
      } catch {
        return { tag24: plain(v.value) };
      }
    }
    return { tag: v.tag, value: plain(v.value) };
  }
  if (v instanceof Map) {
    const o: Record<string, unknown> = {};
    for (const [k, x] of v) o[String(k)] = plain(x);
    return o;
  }
  if (Array.isArray(v)) return v.map(plain);
  return v;
}
