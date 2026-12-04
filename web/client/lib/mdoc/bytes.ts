/** Byte helpers shared by the mdoc code. Everything is a `Uint8Array` over a plain `ArrayBuffer`. */

export type Bytes = Uint8Array<ArrayBuffer>;

export const te = new TextEncoder();
export const td = new TextDecoder();

export function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Big-endian unsigned integer of `len` bytes (RFC 8017 I2OSP). */
export function i2osp(n: number, len: number): Bytes {
  const out = new Uint8Array(len);
  for (let i = len - 1; i >= 0; i--) {
    out[i] = n & 255;
    n = Math.floor(n / 256);
  }
  return out;
}

export const random = (n: number): Bytes =>
  crypto.getRandomValues(new Uint8Array(n));

export const hex = (b: Uint8Array): string =>
  [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

export const equal = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

export function b64uEncode(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) {
    s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  }
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64uDecode(s: string): Bytes {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function sha(
  algorithm: "SHA-256" | "SHA-384" | "SHA-512",
  data: Bytes,
): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest(algorithm, data));
}

export const sha256 = (data: Bytes): Promise<Bytes> => sha("SHA-256", data);
