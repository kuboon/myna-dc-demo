/**
 * HPKE (RFC 9180) base-mode open for DHKEM(P-256, HKDF-SHA256) / HKDF-SHA256 / AES-128-GCM — the
 * suite ISO/IEC 18013-7 Annex C (`org-iso-mdoc`) encrypts the DeviceResponse with.
 */

import { type Bytes, concat, i2osp, te } from "./bytes.ts";

const EMPTY = new Uint8Array(0);
const V1 = te.encode("HPKE-v1");

async function hmac(key: Bytes, data: Bytes): Promise<Bytes> {
  const k = await crypto.subtle.importKey(
    "raw",
    key.length ? key : new Uint8Array(32),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}

async function expand(prk: Bytes, info: Bytes, length: number) {
  const blocks: Bytes[] = [];
  let t: Bytes = EMPTY, n = 0;
  for (let i = 1; n < length; i++) {
    t = await hmac(prk, concat(t, info, new Uint8Array([i])));
    blocks.push(t);
    n += t.length;
  }
  return concat(...blocks).slice(0, length);
}

const labeledExtract = (suite: Bytes, salt: Bytes, label: string, ikm: Bytes) =>
  hmac(salt, concat(V1, suite, te.encode(label), ikm));

const labeledExpand = (
  suite: Bytes,
  prk: Bytes,
  label: string,
  info: Bytes,
  length: number,
) =>
  expand(
    prk,
    concat(i2osp(length, 2), V1, suite, te.encode(label), info),
    length,
  );

/**
 * @param recipientKey our ECDH P-256 private key
 * @param recipientPublic the same key's public half, uncompressed (65 bytes)
 * @param enc the sender's encapsulated ephemeral public key
 * @param info the HPKE info (for Annex C: the CBOR SessionTranscript)
 */
export async function hpkeOpen(
  recipientKey: CryptoKey,
  recipientPublic: Bytes,
  enc: Bytes,
  info: Bytes,
  ciphertext: Bytes,
): Promise<Bytes> {
  const ephemeral = await crypto.subtle.importKey(
    "raw",
    enc,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const dh = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: ephemeral },
      recipientKey,
      256,
    ),
  );
  const kem = concat(te.encode("KEM"), i2osp(0x10, 2));
  const eaePrk = await labeledExtract(kem, EMPTY, "eae_prk", dh);
  const sharedSecret = await labeledExpand(
    kem,
    eaePrk,
    "shared_secret",
    concat(enc, recipientPublic),
    32,
  );

  const suite = concat(
    te.encode("HPKE"),
    i2osp(0x10, 2),
    i2osp(1, 2),
    i2osp(1, 2),
  );
  const context = concat(
    new Uint8Array([0]),
    await labeledExtract(suite, EMPTY, "psk_id_hash", EMPTY),
    await labeledExtract(suite, EMPTY, "info_hash", info),
  );
  const secret = await labeledExtract(suite, sharedSecret, "secret", EMPTY);
  const key = await crypto.subtle.importKey(
    "raw",
    await labeledExpand(suite, secret, "key", context, 16),
    "AES-GCM",
    false,
    ["decrypt"],
  );
  const nonce = await labeledExpand(suite, secret, "base_nonce", context, 12);
  return new Uint8Array(
    await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: nonce, additionalData: EMPTY },
      key,
      ciphertext,
    ),
  );
}
