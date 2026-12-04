/**
 * Reading a DeviceResponse: what each document disclosed, whether the issuer signed it, and how many
 * elements the issuer signed in each namespace (the MSO hashes all of them, disclosed or not).
 *
 * Checked: the issuer's COSE_Sign1 signature against the Document Signer certificate it carries,
 * and every disclosed element's digest against the MSO. Not checked: the certificate chain up to
 * the J-LIS IACA, and the device signature (which needs the SessionTranscript).
 */

import { type Bytes, equal, sha } from "./bytes.ts";
import {
  cborDecode,
  cborEncode,
  type CborValue,
  get,
  plain,
  Tagged,
  unwrap24,
} from "./cbor.ts";
import { type Certificate, parseCertificate } from "./x509.ts";

export interface ElementResult {
  namespace: string;
  identifier: string;
  digestID: number;
  value: CborValue;
  /** `null` when the MSO has no digest for it to compare with. */
  digestOk: boolean | null;
}

export interface DocumentResult {
  docType: string;
  certificates: Certificate[];
  signature: { alg: number | null; valid: boolean | null; error?: string };
  mso: {
    version: string;
    digestAlgorithm: string;
    validity: unknown;
    /** namespace → how many elements the issuer signed there. */
    digestCounts: Record<string, number>;
  };
  elements: ElementResult[];
  /** Elements the wallet did not return, by namespace, with their error codes. */
  errors: unknown;
  deviceNameSpaces: unknown;
}

export interface ResponseResult {
  version: unknown;
  status: unknown;
  documentErrors: unknown;
  documents: DocumentResult[];
}

const HASHES: Record<string, "SHA-256" | "SHA-384" | "SHA-512"> = {
  "-7": "SHA-256",
  "-35": "SHA-384",
  "-36": "SHA-512",
};

export async function analyseDocument(doc: CborValue): Promise<DocumentResult> {
  const issuerSigned = get(doc, "issuerSigned");
  const issuerAuth = get(issuerSigned, "issuerAuth");
  if (!Array.isArray(issuerAuth) || issuerAuth.length !== 4) {
    throw new Error("issuerAuth が COSE_Sign1 ではありません");
  }
  const [protectedBytes, unprotected, payload, signature] = issuerAuth as [
    Bytes,
    CborValue,
    Bytes,
    Bytes,
  ];
  const protectedHeader = protectedBytes.length
    ? cborDecode(protectedBytes)
    : new Map();
  const alg = get(protectedHeader, 1);
  const x5chain = get(unprotected, 33) ?? get(protectedHeader, 33);
  const chain = x5chain instanceof Uint8Array
    ? [x5chain]
    : (x5chain as Bytes[] | undefined) ?? [];
  const certificates = chain.map(parseCertificate);

  const result: DocumentResult["signature"] = {
    alg: typeof alg === "number" ? alg : null,
    valid: null,
  };
  try {
    const leaf = certificates[0];
    const hash = HASHES[String(alg)];
    if (!leaf?.curve || !hash) throw new Error("証明書か alg が未対応です");
    const key = await crypto.subtle.importKey(
      "spki",
      leaf.spki,
      { name: "ECDSA", namedCurve: leaf.curve },
      false,
      ["verify"],
    );
    const toBeSigned = cborEncode([
      "Signature1",
      protectedBytes,
      new Uint8Array(0),
      payload,
    ]);
    result.valid = await crypto.subtle.verify(
      { name: "ECDSA", hash },
      key,
      signature,
      toBeSigned,
    );
  } catch (e) {
    result.error = (e as Error).message;
  }

  const mso = unwrap24(cborDecode(payload));
  const valueDigests = get(mso, "valueDigests");
  const digestCounts: Record<string, number> = {};
  if (valueDigests instanceof Map) {
    for (const [ns, digests] of valueDigests) {
      if (digests instanceof Map) digestCounts[String(ns)] = digests.size;
    }
  }
  const digestAlgorithm = String(get(mso, "digestAlgorithm") ?? "SHA-256");
  const digestHash =
    (["SHA-256", "SHA-384", "SHA-512"] as const).find((a) =>
      a === digestAlgorithm
    ) ?? "SHA-256";

  const elements: ElementResult[] = [];
  const nameSpaces = get(issuerSigned, "nameSpaces");
  if (nameSpaces instanceof Map) {
    for (const [ns, items] of nameSpaces) {
      for (const tagged of (items as CborValue[]) ?? []) {
        const item = unwrap24(tagged);
        const digestID = Number(get(item, "digestID"));
        const expected = (get(valueDigests, String(ns)) instanceof Map)
          ? (get(valueDigests, String(ns)) as Map<CborValue, CborValue>).get(
            digestID,
          )
          : undefined;
        let digestOk: boolean | null = null;
        if (
          expected instanceof Uint8Array && tagged instanceof Tagged &&
          tagged.raw
        ) {
          digestOk = equal(await sha(digestHash, tagged.raw), expected);
        }
        elements.push({
          namespace: String(ns),
          identifier: String(get(item, "elementIdentifier")),
          digestID,
          value: get(item, "elementValue"),
          digestOk,
        });
      }
    }
  }

  const deviceSigned = get(doc, "deviceSigned");
  return {
    docType: String(get(doc, "docType")),
    certificates,
    signature: result,
    mso: {
      version: String(get(mso, "version")),
      digestAlgorithm,
      validity: plain(get(mso, "validityInfo")),
      digestCounts,
    },
    elements,
    errors: plain(get(doc, "errors") ?? null),
    deviceNameSpaces: deviceSigned
      ? plain(unwrap24(get(deviceSigned, "nameSpaces")))
      : null,
  };
}

export async function analyseDeviceResponse(
  response: CborValue,
): Promise<ResponseResult> {
  const documents: DocumentResult[] = [];
  for (const doc of (get(response, "documents") as CborValue[]) ?? []) {
    documents.push(await analyseDocument(doc));
  }
  return {
    version: get(response, "version"),
    status: get(response, "status"),
    documentErrors: plain(get(response, "documentErrors") ?? null),
    documents,
  };
}
