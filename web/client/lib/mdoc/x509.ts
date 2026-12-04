/**
 * A minimal DER walk over an X.509 certificate: the names and validity to show, and the public key
 * to verify the issuer's signature with. No chain validation — that needs the J-LIS IACA root.
 */

import { type Bytes, hex, td } from "./bytes.ts";

interface Node {
  tag: number;
  start: number;
  value: number;
  end: number;
}

function read(b: Bytes, p: number): Node {
  const tag = b[p];
  let len = b[p + 1], header = 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + b[p + 2 + i];
    header = 2 + n;
  }
  return { tag, start: p, value: p + header, end: p + header + len };
}

function children(b: Bytes, n: Node): Node[] {
  const out: Node[] = [];
  for (let p = n.value; p < n.end;) {
    const c = read(b, p);
    out.push(c);
    p = c.end;
  }
  return out;
}

const NAMES: Record<string, string> = {
  "550403": "CN",
  "550406": "C",
  "55040a": "O",
  "55040b": "OU",
  "550407": "L",
  "550408": "ST",
  "550405": "serialNumber",
};

function name(b: Bytes, n: Node): string {
  const parts: string[] = [];
  for (const set of children(b, n)) {
    for (const atv of children(b, set)) {
      const [oid, val] = children(b, atv);
      const key = hex(b.subarray(oid.value, oid.end));
      parts.push(
        `${NAMES[key] ?? key}=${td.decode(b.subarray(val.value, val.end))}`,
      );
    }
  }
  return parts.join(", ");
}

export type Curve = "P-256" | "P-384" | "P-521";

export interface Certificate {
  subject: string;
  issuer: string;
  notBefore: string;
  notAfter: string;
  /** SubjectPublicKeyInfo, ready for `importKey("spki", …)`. */
  spki: Bytes;
  curve: Curve | null;
}

export function parseCertificate(der: Bytes): Certificate {
  const [tbs] = children(der, read(der, 0));
  let fields = children(der, tbs);
  if (fields[0].tag === 0xa0) fields = fields.slice(1); // explicit version
  const [, , issuer, validity, subject, spki] = fields;
  const [notBefore, notAfter] = children(der, validity);
  const spkiBytes = der.slice(spki.start, spki.end);
  const h = hex(spkiBytes);
  const curve: Curve | null = h.includes("2a8648ce3d030107")
    ? "P-256"
    : h.includes("2b81040022")
    ? "P-384"
    : h.includes("2b81040023")
    ? "P-521"
    : null;
  return {
    subject: name(der, subject),
    issuer: name(der, issuer),
    notBefore: td.decode(der.subarray(notBefore.value, notBefore.end)),
    notAfter: td.decode(der.subarray(notAfter.value, notAfter.end)),
    spki: spkiBytes,
    curve,
  };
}
