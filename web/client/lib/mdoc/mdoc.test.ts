/// <reference lib="deno.ns" />
/**
 * End to end against independent implementations: a fake wallet builds and signs a DeviceResponse,
 * encrypts it the way each protocol says (JWE with `jose`, HPKE with `@hpke/core`), and the probe's
 * own code has to open, decode and verify it.
 */

import { assert, assertEquals, assertRejects } from "@std/assert";
import { CompactEncrypt, importJWK } from "jose";
import {
  Aes128Gcm,
  CipherSuite,
  DhkemP256HkdfSha256,
  HkdfSha256,
} from "@hpke/core";

import { b64uDecode, b64uEncode, type Bytes, sha256, te } from "./bytes.ts";
import { cborDecode, cborEncode, type CborValue, get, Tagged } from "./cbor.ts";
import { analyseDeviceResponse } from "./analyse.ts";
import { buildRequest, openResponse } from "./request.ts";
import { parseCertificate } from "./x509.ts";

// A throwaway P-256 Document Signer, generated for these tests only.
const DS_KEY =
  "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgqakZ9YOr/KY0EOtPpyHf2YGN45YFveylZVqRMhbJfHqhRANCAASOHXSAqklIFUuoVFNVo2dVUxUK6te4l8kSoRezs7g3G2hGtDmRl56b3uFqB9J9GuF9QBrAAsENljDnqZukzhSv";
const DS_CERT =
  "MIIB2DCCAX+gAwIBAgIUE8wnGZOdHNddSQYeXXNogL1xUoQwCgYIKoZIzj0EAwIwQjELMAkGA1UEBhMCSlAxFDASBgNVBAoMC1Rlc3QgSXNzdWVyMR0wGwYDVQQDDBRUZXN0IERvY3VtZW50IFNpZ25lcjAeFw0yNjEyMDQwMjMzMTlaFw0zNjEyMDEwMjMzMTlaMEIxCzAJBgNVBAYTAkpQMRQwEgYDVQQKDAtUZXN0IElzc3VlcjEdMBsGA1UEAwwUVGVzdCBEb2N1bWVudCBTaWduZXIwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAASOHXSAqklIFUuoVFNVo2dVUxUK6te4l8kSoRezs7g3G2hGtDmRl56b3uFqB9J9GuF9QBrAAsENljDnqZukzhSvo1MwUTAdBgNVHQ4EFgQUXHGCaVKsTUG8/xVUX3f9oUesBAcwHwYDVR0jBBgwFoAUXHGCaVKsTUG8/xVUX3f9oUesBAcwDwYDVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNHADBEAiAqxS1FFaes5qvy1Y6IgRJ67ie5o6j9a4QOCX1WYdCMnwIgXQ1Fu0GHlfxFPb3RcFrnsv7PFV3zt+RHAietfzdX5Xc=";
const b64 = (s: string): Bytes =>
  Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

const DOC_TYPE = "org.iso.23220.1.jp.mnc";
const NS = "org.iso.23220.1.jp";
const ORIGIN = "https://probe.example";

/** A DeviceResponse disclosing two of three signed elements, signed by the test DS. */
async function fakeDeviceResponse(): Promise<Bytes> {
  const items = [
    ["family_name_unicode", "山田"],
    ["birth_date", new Tagged(1004, "1990-01-02")],
    ["sex", 1],
  ] as const;
  const tagged = items.map(([id, value], digestID) =>
    new Tagged(
      24,
      cborEncode(
        new Map<CborValue, CborValue>([
          ["digestID", digestID],
          ["random", new Uint8Array(16)],
          ["elementIdentifier", id],
          ["elementValue", value],
        ]),
      ),
    )
  );
  const digests = new Map<CborValue, CborValue>();
  for (const [i, t] of tagged.entries()) {
    digests.set(i, await sha256(cborEncode(t)));
  }
  const mso = new Map<CborValue, CborValue>([
    ["version", "1.0"],
    ["digestAlgorithm", "SHA-256"],
    ["docType", DOC_TYPE],
    ["valueDigests", new Map([[NS, digests]])],
    [
      "validityInfo",
      new Map([["signed", new Tagged(0, "2026-12-01T00:00:00Z")]]),
    ],
  ]);
  const payload = cborEncode(new Tagged(24, cborEncode(mso)));
  const protectedBytes = cborEncode(new Map([[1, -7]]));
  const key = await crypto.subtle.importKey(
    "pkcs8",
    b64(DS_KEY),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      cborEncode(["Signature1", protectedBytes, new Uint8Array(0), payload]),
    ),
  );
  return cborEncode(
    new Map<CborValue, CborValue>([
      ["version", "1.0"],
      ["status", 0],
      ["documents", [
        new Map<CborValue, CborValue>([
          ["docType", DOC_TYPE],
          [
            "issuerSigned",
            new Map<CborValue, CborValue>([
              ["nameSpaces", new Map([[NS, tagged.slice(0, 2)]])],
              ["issuerAuth", [
                protectedBytes,
                new Map([[33, b64(DS_CERT)]]),
                payload,
                signature,
              ]],
            ]),
          ],
          ["errors", new Map([[NS, new Map([["portrait", 1]])]])],
        ]),
      ]],
    ]),
  );
}

async function checkAnalysis(deviceResponses: CborValue[]) {
  assertEquals(deviceResponses.length, 1);
  const result = await analyseDeviceResponse(deviceResponses[0]);
  const [doc] = result.documents;
  assertEquals(doc.docType, DOC_TYPE);
  assertEquals(doc.signature.valid, true);
  assertEquals(doc.mso.digestCounts, { [NS]: 3 });
  assertEquals(doc.elements.map((e) => [e.identifier, e.digestOk]), [
    ["family_name_unicode", true],
    ["birth_date", true],
  ]);
  assertEquals(doc.elements[0].value, "山田");
  assertEquals(doc.errors, { [NS]: { portrait: 1 } });
  assert(doc.certificates[0].subject.includes("CN=Test Document Signer"));
}

const claims = [[NS, "family_name_unicode"], [NS, "birth_date"]] as const;

Deno.test("CBOR round-trips the shapes mdoc uses", () => {
  const value = new Map<CborValue, CborValue>([
    ["a", 1],
    [-1, new Uint8Array([1, 2, 3])],
    ["list", [true, false, null, -500, 70000, 2 ** 40, "あいう"]],
    ["tag", new Tagged(24, new Uint8Array([0xa0]))],
  ]);
  const back = cborDecode(cborEncode(value)) as Map<CborValue, CborValue>;
  assertEquals(back.get("a"), 1);
  assertEquals(back.get(-1), new Uint8Array([1, 2, 3]));
  assertEquals(back.get("list"), [
    true,
    false,
    null,
    -500,
    70000,
    2 ** 40,
    "あいう",
  ]);
  const tag = back.get("tag") as Tagged;
  assertEquals(tag.tag, 24);
  assertEquals(tag.raw, new Uint8Array([0xd8, 0x18, 0x41, 0xa0]));
  // floats and indefinite lengths, as other encoders write them
  assertEquals(cborDecode(new Uint8Array([0xf9, 0x3e, 0x00])), 1.5);
  assertEquals(cborDecode(new Uint8Array([0x9f, 0x01, 0x02, 0xff])), [1, 2]);
});

Deno.test("parses the Document Signer certificate", () => {
  const cert = parseCertificate(b64(DS_CERT));
  assertEquals(cert.subject, "C=JP, O=Test Issuer, CN=Test Document Signer");
  assertEquals(cert.curve, "P-256");
});

Deno.test("openid4vp-v1-unsigned with dc_api.jwt: JWE from jose", async () => {
  const pending = await buildRequest({
    docType: DOC_TYPE,
    claims,
    openid4vp: true,
    isoMdoc: false,
    responseMode: "dc_api.jwt",
  });
  const [request] = pending.requests;
  assertEquals(request.protocol, "openid4vp-v1-unsigned");
  const data = request.data as {
    client_metadata: { jwks: { keys: JsonWebKey[] } };
    dcql_query: { credentials: { claims: { path: string[] }[] }[] };
  };
  assertEquals(data.dcql_query.credentials[0].claims[1].path, [
    NS,
    "birth_date",
  ]);

  // The wallet's side.
  const vp = b64uEncode(await fakeDeviceResponse());
  for (const enc of ["A128GCM", "A256GCM"]) {
    const jwe = await new CompactEncrypt(
      te.encode(JSON.stringify({ vp_token: { cred1: [vp] } })),
    )
      .setProtectedHeader({ alg: "ECDH-ES", enc })
      .setKeyManagementParameters({ apv: te.encode("nonce") })
      .encrypt(await importJWK(data.client_metadata.jwks.keys[0], "ECDH-ES"));
    const opened = await openResponse(
      pending,
      "openid4vp-v1-unsigned",
      { response: jwe },
      ORIGIN,
    );
    await checkAnalysis(opened.deviceResponses);
  }
});

Deno.test("openid4vp-v1-unsigned with plain dc_api", async () => {
  const pending = await buildRequest({
    docType: DOC_TYPE,
    claims,
    openid4vp: true,
    isoMdoc: false,
    responseMode: "dc_api",
  });
  assertEquals(
    (pending.requests[0].data.client_metadata as Record<string, unknown>).jwks,
    undefined,
  );
  const vp = b64uEncode(await fakeDeviceResponse());
  const opened = await openResponse(
    pending,
    "openid4vp-v1-unsigned",
    JSON.stringify({ vp_token: { cred1: vp } }),
    ORIGIN,
  );
  await checkAnalysis(opened.deviceResponses);
});

Deno.test("org-iso-mdoc (Annex C): HPKE from @hpke/core", async () => {
  const pending = await buildRequest({
    docType: DOC_TYPE,
    claims,
    openid4vp: false,
    isoMdoc: true,
    responseMode: "dc_api.jwt",
  });
  const data = pending.requests[0].data as {
    deviceRequest: string;
    encryptionInfo: string;
  };
  // The DeviceRequest names exactly what we asked for.
  const deviceRequest = cborDecode(b64uDecode(data.deviceRequest));
  const docRequest = (get(deviceRequest, "docRequests") as CborValue[])[0];
  const itemsRequest = cborDecode(
    (get(docRequest, "itemsRequest") as Tagged).value as Bytes,
  );
  assertEquals(get(itemsRequest, "docType"), DOC_TYPE);
  assertEquals(
    [...(get(get(itemsRequest, "nameSpaces"), NS) as Map<CborValue, CborValue>)
      .keys()],
    ["family_name_unicode", "birth_date"],
  );

  // The wallet's side: seal to recipientPublicKey with the SessionTranscript as info.
  const encryptionInfo = cborDecode(
    b64uDecode(data.encryptionInfo),
  ) as CborValue[];
  const coseKey = get(encryptionInfo[1], "recipientPublicKey");
  const x = get(coseKey, -2) as Bytes, y = get(coseKey, -3) as Bytes;
  const raw = new Uint8Array([4, ...x, ...y]);
  const suite = new CipherSuite({
    kem: new DhkemP256HkdfSha256(),
    kdf: new HkdfSha256(),
    aead: new Aes128Gcm(),
  });
  const info = cborEncode([null, null, [
    "dcapi",
    await sha256(cborEncode([data.encryptionInfo, ORIGIN])),
  ]]);
  const sender = await suite.createSenderContext({
    recipientPublicKey: await suite.kem.importKey("raw", raw.buffer, true),
    info: info.buffer,
  });
  const cipherText = new Uint8Array(
    await sender.seal((await fakeDeviceResponse()).buffer),
  );
  const response = b64uEncode(cborEncode([
    "dcapi",
    new Map<CborValue, CborValue>([
      ["enc", new Uint8Array(sender.enc)],
      ["cipherText", cipherText],
    ]),
  ]));

  const opened = await openResponse(
    pending,
    "org-iso-mdoc",
    { response },
    ORIGIN,
  );
  await checkAnalysis(opened.deviceResponses);

  // Bound to the origin: the same response opened as another site fails.
  await assertRejects(() =>
    openResponse(pending, "org-iso-mdoc", { response }, "https://evil.example")
  );
});
