/**
 * Building a Digital Credentials API request for an mdoc, and opening what comes back.
 *
 * Two presentation protocols, both unsigned (we have no verifier certificate):
 *
 * - `openid4vp-v1-unsigned` (OpenID4VP 1.0 Appendix A) with a DCQL query for `mso_mdoc`. The
 *   response is a JWE to our ephemeral key (`dc_api.jwt`) or plain (`dc_api`).
 * - `org-iso-mdoc` (ISO/IEC 18013-7 Annex C): a CBOR DeviceRequest plus our HPKE recipient key.
 *
 * Either way what is inside is a CBOR DeviceResponse (ISO/IEC 18013-5).
 */

import {
  b64uDecode,
  b64uEncode,
  type Bytes,
  hex,
  random,
  sha256,
} from "./bytes.ts";
import { cborDecode, cborEncode, type CborValue, get, Tagged } from "./cbor.ts";
import { hpkeOpen } from "./hpke.ts";
import { jweDecrypt } from "./jwe.ts";

export type Claim = readonly [namespace: string, element: string];

export type ResponseMode = "dc_api.jwt" | "dc_api";

export interface RequestOptions {
  docType: string;
  claims: readonly Claim[];
  openid4vp: boolean;
  isoMdoc: boolean;
  responseMode: ResponseMode;
}

export interface DigitalRequest {
  protocol: "openid4vp-v1-unsigned" | "org-iso-mdoc";
  data: Record<string, unknown>;
}

/** What we keep between asking and opening the answer: the private keys, mostly. */
export interface PendingRequest {
  requests: DigitalRequest[];
  openid4vp?: { privateKey: CryptoKey };
  isoMdoc?: {
    privateKey: CryptoKey;
    publicKey: Bytes;
    encryptionInfo: string;
    itemsRequest: Map<CborValue, CborValue>;
  };
}

const COSE_ALGS = [-7, -35, -36]; // ES256, ES384, ES512

async function ecdhKeyPair() {
  return await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  ) as CryptoKeyPair;
}

export async function buildRequest(
  options: RequestOptions,
): Promise<PendingRequest> {
  if (!options.docType) throw new Error("docType が空です");
  if (!options.claims.length) throw new Error("要素が1つも選ばれていません");
  const pending: PendingRequest = { requests: [] };

  if (options.openid4vp) {
    const { privateKey, publicKey } = await ecdhKeyPair();
    const { key_ops: _ops, ext: _ext, ...jwk } = await crypto.subtle.exportKey(
      "jwk",
      publicKey,
    );
    const clientMetadata: Record<string, unknown> = {
      vp_formats_supported: {
        mso_mdoc: {
          deviceauth_alg_values: COSE_ALGS,
          issuerauth_alg_values: COSE_ALGS,
        },
      },
    };
    if (options.responseMode === "dc_api.jwt") {
      clientMetadata.jwks = {
        keys: [{ ...jwk, use: "enc", alg: "ECDH-ES", kid: hex(random(4)) }],
      };
      clientMetadata.encrypted_response_enc_values_supported = [
        "A128GCM",
        "A256GCM",
      ];
    }
    pending.requests.push({
      protocol: "openid4vp-v1-unsigned",
      data: {
        response_type: "vp_token",
        response_mode: options.responseMode,
        nonce: b64uEncode(random(24)),
        client_metadata: clientMetadata,
        dcql_query: {
          credentials: [{
            id: "cred1",
            format: "mso_mdoc",
            meta: { doctype_value: options.docType },
            claims: options.claims.map(([ns, element]) => ({
              path: [ns, element],
              intent_to_retain: false,
            })),
          }],
        },
      },
    });
    pending.openid4vp = { privateKey };
  }

  if (options.isoMdoc) {
    const { privateKey, publicKey } = await ecdhKeyPair();
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", publicKey));
    const coseKey = new Map<CborValue, CborValue>([
      [1, 2], // kty: EC2
      [-1, 1], // crv: P-256
      [-2, raw.slice(1, 33)],
      [-3, raw.slice(33)],
    ]);
    const encryptionInfo = b64uEncode(cborEncode([
      "dcapi",
      new Map<CborValue, CborValue>([["nonce", random(16)], [
        "recipientPublicKey",
        coseKey,
      ]]),
    ]));
    const nameSpaces = new Map<CborValue, CborValue>();
    for (const [ns, element] of options.claims) {
      let elements = nameSpaces.get(ns) as
        | Map<CborValue, CborValue>
        | undefined;
      if (!elements) nameSpaces.set(ns, elements = new Map());
      elements.set(element, false); // intentToRetain
    }
    const itemsRequest = new Map<CborValue, CborValue>([
      ["docType", options.docType],
      ["nameSpaces", nameSpaces],
    ]);
    const deviceRequest = new Map<CborValue, CborValue>([
      ["version", "1.0"],
      ["docRequests", [
        new Map<CborValue, CborValue>([[
          "itemsRequest",
          new Tagged(24, cborEncode(itemsRequest)),
        ]]),
      ]],
    ]);
    pending.requests.push({
      protocol: "org-iso-mdoc",
      data: {
        deviceRequest: b64uEncode(cborEncode(deviceRequest)),
        encryptionInfo,
      },
    });
    pending.isoMdoc = {
      privateKey,
      publicKey: raw,
      encryptionInfo,
      itemsRequest,
    };
  }

  if (!pending.requests.length) {
    throw new Error("プロトコルを1つ以上選んでください");
  }
  return pending;
}

export interface OpenedResponse {
  deviceResponses: CborValue[];
  /** What happened on the way, for the log. */
  notes: string[];
}

/**
 * Decrypt and decode a credential the browser handed back.
 *
 * @param origin the page's origin, which Annex C binds into the HPKE info
 */
export async function openResponse(
  pending: PendingRequest,
  protocol: string,
  rawData: unknown,
  origin: string,
): Promise<OpenedResponse> {
  const notes: string[] = [];
  let data = rawData;
  if (typeof data === "string") {
    try {
      data = JSON.parse(data);
    } catch { /* keep the string */ }
  }

  if (protocol.startsWith("openid4vp")) {
    let payload = data as Record<string, unknown>;
    const response = payload?.response;
    if (typeof response === "string" && response.split(".").length === 5) {
      if (!pending.openid4vp) throw new Error("OpenID4VP の鍵がありません");
      const opened = await jweDecrypt(response, pending.openid4vp.privateKey);
      notes.push(`JWE を復号 (${opened.header.alg} / ${opened.header.enc})`);
      payload = opened.payload as Record<string, unknown>;
    }
    let vp = payload?.vp_token;
    if (typeof vp === "string") {
      try {
        vp = JSON.parse(vp);
      } catch { /* a bare credential */ }
    }
    const credentials = typeof vp === "string"
      ? [vp]
      : Object.values((vp ?? {}) as Record<string, unknown>).flat();
    return {
      deviceResponses: credentials
        .filter((c): c is string => typeof c === "string")
        .map((c) => cborDecode(b64uDecode(c))),
      notes,
    };
  }

  if (protocol === "org-iso-mdoc") {
    if (!pending.isoMdoc) throw new Error("Annex C の鍵がありません");
    const response = (data as { response?: unknown })?.response;
    if (typeof response !== "string") throw new Error("response がありません");
    const envelope = cborDecode(b64uDecode(response));
    if (!Array.isArray(envelope) || envelope[0] !== "dcapi") {
      notes.push("想定外のエンベロープ");
    }
    const body = Array.isArray(envelope) ? envelope[1] : envelope;
    const enc = get(body, "enc"), cipherText = get(body, "cipherText");
    if (!(enc instanceof Uint8Array) || !(cipherText instanceof Uint8Array)) {
      throw new Error("enc / cipherText がありません");
    }
    const dcapiInfo = cborEncode([pending.isoMdoc.encryptionInfo, origin]);
    const sessionTranscript = cborEncode([null, null, [
      "dcapi",
      await sha256(dcapiInfo),
    ]]);
    const plaintext = await hpkeOpen(
      pending.isoMdoc.privateKey,
      pending.isoMdoc.publicKey,
      enc,
      sessionTranscript,
      cipherText,
    );
    notes.push(`HPKE で復号 (${plaintext.length} bytes)`);
    return { deviceResponses: [cborDecode(plaintext)], notes };
  }

  throw new Error(`未知のプロトコル: ${protocol}`);
}
