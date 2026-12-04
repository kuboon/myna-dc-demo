/**
 * Probe — asks the wallet for an mdoc over the Digital Credentials API and shows what came back.
 *
 * Everything happens here in the browser: the ephemeral keys are made per request, the response is
 * decrypted and decoded with `lib/mdoc/`, and nothing is sent anywhere.
 */

import { clientEntry, css, type Handle, on } from "@remix-run/component";

import { color, font, radius } from "../tokens.ts";
import {
  CANDIDATES,
  claimKey,
  DOC_TYPES,
  NS_JP,
  parseCustomClaims,
} from "../lib/mdoc/candidates.ts";
import {
  buildRequest,
  type Claim,
  openResponse,
  type PendingRequest,
  type ResponseMode,
} from "../lib/mdoc/request.ts";
import {
  analyseDeviceResponse,
  type ElementResult,
  type ResponseResult,
} from "../lib/mdoc/analyse.ts";
import { b64uEncode, type Bytes } from "../lib/mdoc/bytes.ts";
import { type CborValue, plain } from "../lib/mdoc/cbor.ts";

const PROTOCOLS = [
  "openid4vp-v1-unsigned",
  "openid4vp-v1-signed",
  "openid4vp-v1-multisigned",
  "org-iso-mdoc",
] as const;

interface DigitalCredentialStatic {
  userAgentAllowsProtocol?(protocol: string): boolean;
}

interface DigitalCredentialResult {
  protocol: string;
  data: unknown;
}

interface Environment {
  secure: boolean;
  topLevel: boolean;
  api: boolean;
  protocols: [string, boolean | string][];
  origin: string;
  userAgent: string;
}

function detect(): Environment {
  const DC = (globalThis as { DigitalCredential?: DigitalCredentialStatic })
    .DigitalCredential;
  return {
    secure: globalThis.isSecureContext,
    topLevel: globalThis.top === globalThis.self,
    api: DC !== undefined,
    protocols: DC?.userAgentAllowsProtocol
      ? PROTOCOLS.map((p) => {
        try {
          return [p, DC.userAgentAllowsProtocol!(p)];
        } catch {
          return [p, "error"];
        }
      })
      : [],
    origin: location.origin,
    userAgent: navigator.userAgent,
  };
}

const DEFAULT_SELECTION = new Set(
  CANDIDATES.filter((c) => c.basic && !c.sensitive).map((c) =>
    claimKey([c.namespace, c.element])
  ),
);

export const Probe = clientEntry(
  import.meta.url,
  function Probe(handle: Handle) {
    let env: Environment | null = null;
    let docType: string = DOC_TYPES[0].value;
    let customDocType = "";
    let useOpenid4vp = true;
    let useIsoMdoc = true;
    let responseMode: ResponseMode = "dc_api.jwt";
    let selected = new Set(DEFAULT_SELECTION);
    let customClaims = "";
    let busy = false;
    let requestPreview: string | null = null;
    let results: ResponseResult[] = [];
    let rawResponse: unknown = null;
    let decodedResponses: unknown[] = [];
    let log: string[] = [];
    const objectUrls: string[] = [];

    const write = (...parts: unknown[]) => {
      const line = parts.map((p) =>
        typeof p === "string" ? p : JSON.stringify(p)
      ).join(" ");
      log = [...log, `[${new Date().toLocaleTimeString()}] ${line}`];
      handle.update();
    };

    handle.queueTask(() => {
      env = detect();
      handle.update();
    });

    const claims = (): Claim[] => {
      const picked = CANDIDATES
        .filter((c) => selected.has(claimKey([c.namespace, c.element])))
        .map((c): Claim => [c.namespace, c.element]);
      const seen = new Set<string>();
      return [...picked, ...parseCustomClaims(customClaims)].filter((c) => {
        const key = claimKey(c);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    };

    const options = () => ({
      docType: docType === "custom" ? customDocType.trim() : docType,
      claims: claims(),
      openid4vp: useOpenid4vp,
      isoMdoc: useIsoMdoc,
      responseMode,
    });

    const preview = async () => {
      try {
        const pending = await buildRequest(options());
        let text = JSON.stringify(
          { digital: { requests: pending.requests } },
          null,
          2,
        );
        if (pending.isoMdoc) {
          text += "\n\n// org-iso-mdoc の itemsRequest（デコード表示）\n" +
            JSON.stringify(plain(pending.isoMdoc.itemsRequest), null, 2);
        }
        requestPreview = text;
        handle.update();
      } catch (e) {
        write("ERROR", (e as Error).message);
      }
    };

    const request = async () => {
      busy = true;
      handle.update();
      let pending: PendingRequest | null = null;
      try {
        if (!env?.api) {
          throw new Error(
            "このブラウザは Digital Credentials API に対応していません",
          );
        }
        pending = await buildRequest(options());
        write(
          "request",
          pending.requests.map((r) => r.protocol).join(" + "),
          "/",
          options().docType,
          `/ ${options().claims.length} 要素`,
        );
        const credential = await navigator.credentials.get({
          mediation: "required",
          digital: { requests: pending.requests },
        } as CredentialRequestOptions) as unknown as DigitalCredentialResult;
        write("受信: protocol =", credential.protocol);
        rawResponse = { protocol: credential.protocol, data: credential.data };
        const opened = await openResponse(
          pending,
          credential.protocol,
          credential.data,
          location.origin,
        );
        opened.notes.forEach((n) => write(n));
        decodedResponses = opened.deviceResponses.map(plain);
        results = [];
        for (const dr of opened.deviceResponses) {
          results.push(await analyseDeviceResponse(dr));
        }
        write(`${results.flatMap((r) => r.documents).length} 件の文書を解析`);
      } catch (e) {
        const err = e as Error;
        write("ERROR", `${err.name}: ${err.message}`);
        if (err.name === "NotAllowedError") {
          write(
            "→ キャンセルされたか、ウォレットがこのリクエストを受け付けませんでした（署名なしリクエストの拒否など）",
          );
        }
        if (err.name === "NotSupportedError" || err.name === "TypeError") {
          write("→ プロトコルかリクエスト形式が受け付けられませんでした");
        }
      } finally {
        busy = false;
        handle.update();
      }
    };

    const download = () => {
      const blob = new Blob(
        [JSON.stringify(
          {
            raw: rawResponse,
            deviceResponses: decodedResponses,
            analysis: results.map((r) => ({
              ...r,
              documents: r.documents.map((d) => ({
                ...d,
                certificates: d.certificates.map(({ spki: _spki, ...c }) => c),
                elements: d.elements.map((e) => ({
                  ...e,
                  value: plain(e.value),
                })),
              })),
            })),
          },
          null,
          2,
        )],
        { type: "application/json" },
      );
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "mnc-response.json";
      a.click();
    };

    const imageUrl = (bytes: Bytes, type: string) => {
      const url = URL.createObjectURL(new Blob([bytes], { type }));
      objectUrls.push(url);
      return url;
    };
    handle.signal.addEventListener?.("abort", () => {
      objectUrls.forEach((u) => URL.revokeObjectURL(u));
    });

    const renderValue = (value: CborValue) => {
      if (value instanceof Uint8Array) {
        const jpeg = value[0] === 0xff && value[1] === 0xd8;
        const jp2 = value[4] === 0x6a && value[5] === 0x50;
        if (jpeg) {
          return (
            <div>
              <img
                mix={portraitStyle}
                src={imageUrl(value, "image/jpeg")}
                alt="顔写真"
              />
              <div mix={noteStyle}>{value.length} bytes JPEG</div>
            </div>
          );
        }
        return (
          <span mix={monoStyle}>
            {value.length} bytes{jp2 ? " (JPEG 2000)" : ""}
            <br />
            {b64uEncode(value.subarray(0, 48))}…
          </span>
        );
      }
      const p = plain(value);
      return typeof p === "object" && p !== null
        ? <pre mix={preStyle}>{JSON.stringify(p, null, 2)}</pre>
        : <span mix={monoStyle}>{String(p)}</span>;
    };

    const digestCell = (e: ElementResult) =>
      e.digestOk === null
        ? <td>–</td>
        : <td mix={e.digestOk ? okStyle : ngStyle}>{e.digestOk ? "✓" : "✗"}
        </td>;

    const flag = (ok: boolean | string) =>
      ok === true ? okStyle : ok === false ? ngStyle : warnStyle;

    return () => {
      const groups = [...new Set(CANDIDATES.map((c) => c.namespace))];
      return (
        <div mix={rootStyle}>
          <section mix={cardStyle}>
            <h2>1. 環境チェック</h2>
            {env
              ? (
                <table mix={tableStyle}>
                  <tbody>
                    <tr>
                      <th>Secure context</th>
                      <td mix={flag(env.secure)}>{String(env.secure)}</td>
                    </tr>
                    <tr>
                      <th>Top-level</th>
                      <td mix={flag(env.topLevel)}>{String(env.topLevel)}</td>
                    </tr>
                    <tr>
                      <th>DigitalCredential</th>
                      <td mix={flag(env.api)}>
                        {env.api
                          ? "あり"
                          : "なし（このブラウザは DC API 非対応）"}
                      </td>
                    </tr>
                    {env.protocols.map(([p, ok]) => (
                      <tr key={p}>
                        <th mix={monoStyle}>{p}</th>
                        <td mix={flag(ok)}>{String(ok)}</td>
                      </tr>
                    ))}
                    <tr>
                      <th>Origin</th>
                      <td mix={monoStyle}>{env.origin}</td>
                    </tr>
                    <tr>
                      <th>User-Agent</th>
                      <td mix={monoStyle}>{env.userAgent}</td>
                    </tr>
                  </tbody>
                </table>
              )
              : <p mix={noteStyle}>読み込み中…</p>}
          </section>

          <section mix={cardStyle}>
            <h2>2. リクエスト設定</h2>
            <div mix={rowStyle}>
              <label>
                docType{" "}
                <select
                  mix={[
                    inputStyle,
                    on("change", (event) => {
                      docType = event.currentTarget.value;
                      handle.update();
                    }),
                  ]}
                  value={docType}
                >
                  {DOC_TYPES.map((d) => (
                    <option key={d.value} value={d.value}>
                      {d.value}（{d.label}）
                    </option>
                  ))}
                  <option value="custom">その他（入力）</option>
                </select>
              </label>
              {docType === "custom"
                ? (
                  <input
                    type="text"
                    placeholder="docType を入力"
                    aria-label="docType"
                    value={customDocType}
                    mix={[
                      inputStyle,
                      on("input", (event) => {
                        customDocType = event.currentTarget.value;
                        handle.update();
                      }),
                    ]}
                  />
                )
                : null}
            </div>
            <div mix={rowStyle}>
              <span>プロトコル</span>
              <label>
                <input
                  type="checkbox"
                  checked={useOpenid4vp}
                  mix={on("change", (event) => {
                    useOpenid4vp = event.currentTarget.checked;
                    handle.update();
                  })}
                />{" "}
                openid4vp-v1-unsigned
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={useIsoMdoc}
                  mix={on("change", (event) => {
                    useIsoMdoc = event.currentTarget.checked;
                    handle.update();
                  })}
                />{" "}
                org-iso-mdoc（Annex C）
              </label>
            </div>
            <div mix={rowStyle}>
              <span>OpenID4VP の応答</span>
              {(["dc_api.jwt", "dc_api"] as const).map((mode) => (
                <label key={mode}>
                  <input
                    type="radio"
                    name="response-mode"
                    checked={responseMode === mode}
                    mix={on("change", () => {
                      responseMode = mode;
                      handle.update();
                    })}
                  />{" "}
                  {mode === "dc_api.jwt"
                    ? "暗号化（dc_api.jwt）"
                    : "平文（dc_api）"}
                </label>
              ))}
            </div>

            <h3>要求する要素</h3>
            <div mix={rowStyle}>
              <button
                type="button"
                mix={[
                  subButtonStyle,
                  on("click", () => {
                    selected = new Set(
                      CANDIDATES.map((c) => claimKey([c.namespace, c.element])),
                    );
                    handle.update();
                  }),
                ]}
              >
                全部選ぶ
              </button>
              <button
                type="button"
                mix={[
                  subButtonStyle,
                  on("click", () => {
                    selected = new Set();
                    handle.update();
                  }),
                ]}
              >
                全部外す
              </button>
              <button
                type="button"
                mix={[
                  subButtonStyle,
                  on("click", () => {
                    selected = new Set(DEFAULT_SELECTION);
                    handle.update();
                  }),
                ]}
              >
                基本だけ
              </button>
            </div>
            {groups.map((ns) => (
              <div key={ns}>
                <h4 mix={monoStyle}>
                  {ns} {ns === NS_JP
                    ? <span mix={[tagStyle, warnStyle]}>要素名は推測</span>
                    : <span mix={tagStyle}>ISO/IEC 23220-2</span>}
                </h4>
                <div mix={gridStyle}>
                  {CANDIDATES.filter((c) => c.namespace === ns).map((c) => {
                    const key = claimKey([c.namespace, c.element]);
                    return (
                      <label key={key} mix={monoStyle} title={c.label}>
                        <input
                          type="checkbox"
                          checked={selected.has(key)}
                          mix={on("change", (event) => {
                            selected = new Set(selected);
                            if (event.currentTarget.checked) selected.add(key);
                            else selected.delete(key);
                            handle.update();
                          })}
                        />{" "}
                        {c.element}{" "}
                        <span mix={[tagStyle, c.sensitive ? warnStyle : null]}>
                          {c.label}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            ))}
            <h3>追加の要素（1行に「namespace 要素名」）</h3>
            <textarea
              mix={[
                inputStyle,
                textareaStyle,
                on("input", (event) => {
                  customClaims = event.currentTarget.value;
                  handle.update();
                }),
              ]}
              value={customClaims}
              placeholder="org.iso.23220.1.jp some_element"
              aria-label="追加の要素"
            />
            <p mix={noteStyle}>
              日本独自
              namespace（org.iso.23220.1.jp）の要素名は非公開仕様のため推測です。存在しない要素は無視されるか、応答の
              errors
              に入ります。個人番号（マイナンバー）らしき要素は初期状態では外してあります。
            </p>
          </section>

          <section mix={cardStyle}>
            <h2>3. 提示を求める</h2>
            <div mix={rowStyle}>
              <button
                type="button"
                disabled={busy}
                mix={[primaryButtonStyle, on("click", () => void request())]}
              >
                マイナカードを提示してもらう
              </button>
              <button
                type="button"
                mix={[subButtonStyle, on("click", () => void preview())]}
              >
                リクエストを確認
              </button>
            </div>
            {requestPreview ? <pre mix={preStyle}>{requestPreview}</pre> : null}
          </section>

          {results.length
            ? (
              <section mix={cardStyle}>
                <h2>4. 結果</h2>
                {results.map((r, i) => (
                  <div key={i}>
                    <p mix={noteStyle}>
                      DeviceResponse version {String(r.version)} / status{" "}
                      {String(r.status)}
                    </p>
                    {r.documentErrors
                      ? (
                        <pre mix={[preStyle, ngStyle]}>
                          documentErrors: {JSON.stringify(r.documentErrors, null, 2)}
                        </pre>
                      )
                      : null}
                    {r.documents.map((d, j) => {
                      const received: Record<string, number> = {};
                      d.elements.forEach((e) =>
                        received[e.namespace] = (received[e.namespace] ?? 0) + 1
                      );
                      return (
                        <div key={j}>
                          <h3>
                            docType <span mix={monoStyle}>{d.docType}</span>
                          </h3>
                          <table mix={tableStyle}>
                            <tbody>
                              <tr>
                                <th>発行者署名</th>
                                <td mix={d.signature.valid ? okStyle : ngStyle}>
                                  {d.signature.valid
                                    ? "✓ 署名検証 OK"
                                    : `✗ ${d.signature.error ?? "検証失敗"}`}
                                  （alg {String(d.signature.alg)}）
                                  <div mix={noteStyle}>
                                    証明書チェーンを
                                    IACA（J-LIS）まで辿る検証はしていません
                                  </div>
                                </td>
                              </tr>
                              {d.certificates.map((c, k) => (
                                <tr key={k}>
                                  <th>Document Signer</th>
                                  <td mix={monoStyle}>
                                    subject: {c.subject}
                                    <br />
                                    issuer: {c.issuer}
                                    <br />
                                    {c.notBefore} 〜 {c.notAfter} / {c.curve}
                                  </td>
                                </tr>
                              ))}
                              <tr>
                                <th>MSO</th>
                                <td mix={monoStyle}>
                                  version {d.mso.version} /{" "}
                                  {d.mso.digestAlgorithm}
                                  <br />
                                  {JSON.stringify(d.mso.validity)}
                                </td>
                              </tr>
                              <tr>
                                <th>namespace ごとの要素数</th>
                                <td>
                                  {Object.entries(d.mso.digestCounts).map((
                                    [ns, n],
                                  ) => (
                                    <div key={ns} mix={monoStyle}>
                                      {ns}: 署名対象 <b>{n}</b> 個中{" "}
                                      {received[ns] ?? 0} 個を受信
                                    </div>
                                  ))}
                                  <div mix={noteStyle}>
                                    MSO
                                    にはすべての要素のハッシュが入るので、開示されなかった要素も含めた総数が分かります
                                  </div>
                                </td>
                              </tr>
                            </tbody>
                          </table>
                          <h3>受け取った要素（{d.elements.length}）</h3>
                          <table mix={tableStyle}>
                            <thead>
                              <tr>
                                <th>namespace / 要素</th>
                                <th>値</th>
                                <th>digest</th>
                              </tr>
                            </thead>
                            <tbody>
                              {d.elements.map((e) => (
                                <tr key={`${e.namespace} ${e.identifier}`}>
                                  <td mix={monoStyle}>
                                    {e.namespace}
                                    <br />
                                    <b>{e.identifier}</b>
                                  </td>
                                  <td>{renderValue(e.value)}</td>
                                  {digestCell(e)}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                          {d.errors
                            ? (
                              <>
                                <h3>返されなかった要素（errors）</h3>
                                <pre mix={preStyle}>
                                  {JSON.stringify(d.errors, null, 2)}
                                </pre>
                              </>
                            )
                            : null}
                        </div>
                      );
                    })}
                  </div>
                ))}
                <details>
                  <summary mix={noteStyle}>
                    DeviceResponse 全体（デコード）
                  </summary>
                  <pre mix={preStyle}>
                    {JSON.stringify(decodedResponses, null, 2)}
                  </pre>
                </details>
                <details>
                  <summary mix={noteStyle}>
                    ブラウザから受け取った生データ
                  </summary>
                  <pre
                    mix={preStyle}
                  >{JSON.stringify(rawResponse, null, 2)}</pre>
                </details>
                <div mix={rowStyle}>
                  <button
                    type="button"
                    mix={[subButtonStyle, on("click", download)]}
                  >
                    デコード結果を JSON で保存
                  </button>
                </div>
              </section>
            )
            : null}

          <section mix={cardStyle}>
            <h2>ログ</h2>
            <pre mix={[preStyle, logStyle]}>{log.join("\n")}</pre>
          </section>
        </div>
      );
    };
  },
);

// --- styles -----------------------------------------------------------------

const rootStyle = css({ display: "grid", gap: "1rem" });

const cardStyle = css({
  background: color.card,
  border: `1px solid ${color.border}`,
  borderRadius: radius.lg,
  padding: "1rem",
  "& h2": { fontSize: "1.05rem", margin: "0 0 0.75rem" },
  "& h3": { fontSize: "0.9rem", margin: "1rem 0 0.4rem", color: color.muted },
  "& h4": { fontSize: "0.85rem", margin: "0.75rem 0 0.25rem" },
});

const rowStyle = css({
  display: "flex",
  flexWrap: "wrap",
  alignItems: "center",
  gap: "0.5rem 1rem",
  marginBlock: "0.4rem",
});

const gridStyle = css({
  display: "grid",
  gridTemplateColumns: "repeat(auto-fill, minmax(15rem, 1fr))",
  gap: "0.15rem 0.75rem",
});

const monoStyle = css({
  fontFamily: font.mono,
  fontSize: "0.8rem",
  wordBreak: "break-all",
});

const tagStyle = css({
  fontFamily: font.sans,
  fontSize: "0.7rem",
  padding: "0 0.35rem",
  borderRadius: radius.sm,
  border: `1px solid ${color.border}`,
  color: color.muted,
});

const inputStyle = css({
  font: "inherit",
  padding: "0.35rem 0.5rem",
  border: `1px solid ${color.border}`,
  borderRadius: radius.md,
  background: color.bg,
  color: color.fg,
  maxWidth: "100%",
});

const textareaStyle = css({
  width: "100%",
  minHeight: "4.5rem",
  fontFamily: font.mono,
  fontSize: "0.8rem",
});

const primaryButtonStyle = css({
  font: "inherit",
  fontWeight: 600,
  cursor: "pointer",
  padding: "0.6rem 1.2rem",
  border: 0,
  borderRadius: radius.md,
  background: color.accent,
  color: color.onAccent,
  "&:disabled": { opacity: 0.5, cursor: "default" },
});

const subButtonStyle = css({
  font: "inherit",
  fontSize: "0.85rem",
  cursor: "pointer",
  padding: "0.35rem 0.8rem",
  border: `1px solid ${color.accent}`,
  borderRadius: radius.md,
  background: "transparent",
  color: color.accent,
});

const tableStyle = css({
  width: "100%",
  borderCollapse: "collapse",
  fontSize: "0.85rem",
  "& th, & td": {
    textAlign: "left",
    verticalAlign: "top",
    padding: "0.4rem 0.5rem",
    borderBottom: `1px solid ${color.border}`,
  },
  "& th": { color: color.muted, fontWeight: 500 },
});

const preStyle = css({
  fontFamily: font.mono,
  fontSize: "0.75rem",
  background: color.bg,
  border: `1px solid ${color.border}`,
  borderRadius: radius.md,
  padding: "0.6rem",
  maxHeight: "22rem",
  overflow: "auto",
  whiteSpace: "pre-wrap",
  wordBreak: "break-all",
});

const logStyle = css({ maxHeight: "15rem" });

const noteStyle = css({ fontSize: "0.8rem", color: color.muted });

const portraitStyle = css({
  maxWidth: "11rem",
  borderRadius: radius.md,
  border: `1px solid ${color.border}`,
});

const okStyle = css({ color: "light-dark(#0b6e4f, #4fbf95)" });
const ngStyle = css({ color: "light-dark(#b3261e, #ff8a80)" });
const warnStyle = css({ color: "light-dark(#a15c00, #e0a040)" });
