/**
 * JWE compact decryption for the one shape OpenID4VP `dc_api.jwt` uses: `alg: ECDH-ES` (direct key
 * agreement, RFC 7518 §4.6) with AES-GCM content encryption.
 */

import { b64uDecode, concat, i2osp, sha256, td, te } from "./bytes.ts";

export interface JweHeader {
  alg: string;
  enc: string;
  epk: JsonWebKey;
  apu?: string;
  apv?: string;
  kid?: string;
}

const KEY_LENGTH: Record<string, number> = {
  A128GCM: 16,
  A192GCM: 24,
  A256GCM: 32,
};

export async function jweDecrypt(
  jwe: string,
  privateKey: CryptoKey,
): Promise<{ header: JweHeader; payload: unknown }> {
  const [h64, encryptedKey, iv64, ct64, tag64] = jwe.split(".");
  if (encryptedKey) throw new Error("JWE: alg must be ECDH-ES (no key wrap)");
  const header = JSON.parse(td.decode(b64uDecode(h64))) as JweHeader;
  if (header.alg !== "ECDH-ES") {
    throw new Error(`JWE: unsupported alg ${header.alg}`);
  }
  const keyLength = KEY_LENGTH[header.enc];
  if (!keyLength) throw new Error(`JWE: unsupported enc ${header.enc}`);

  const epk = await crypto.subtle.importKey(
    "jwk",
    header.epk,
    { name: "ECDH", namedCurve: header.epk.crv },
    false,
    [],
  );
  const z = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: epk },
      privateKey,
      256,
    ),
  );
  // Concat KDF (NIST SP 800-56A) with SHA-256; one round covers every key length here.
  const lp = (b: Uint8Array) => concat(i2osp(b.length, 4), b);
  const otherInfo = concat(
    lp(te.encode(header.enc)),
    lp(header.apu ? b64uDecode(header.apu) : new Uint8Array()),
    lp(header.apv ? b64uDecode(header.apv) : new Uint8Array()),
    i2osp(keyLength * 8, 4),
  );
  const cek = (await sha256(concat(i2osp(1, 4), z, otherInfo))).slice(
    0,
    keyLength,
  );
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, [
    "decrypt",
  ]);
  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: b64uDecode(iv64),
      additionalData: te.encode(h64),
      tagLength: 128,
    },
    key,
    concat(b64uDecode(ct64), b64uDecode(tag64)),
  );
  return { header, payload: JSON.parse(td.decode(new Uint8Array(plaintext))) };
}
