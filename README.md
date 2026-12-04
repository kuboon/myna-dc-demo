# myna-dc-demo

マイナンバーカード（スマホのカード代替電磁的記録 = ISO mdoc）に
[Digital Credentials API](https://developer.chrome.com/blog/digital-credentials-api-shipped)
で提示を求め、どんなデータが取れるかを調べるプローブ。

- デモ: <https://kuboon.github.io/myna-dc-demo/>
- 返ってきた応答は**ブラウザ内だけ**で復号・デコード・検証する（サーバーなし、送信なし）。
- 署名なしリクエスト（`openid4vp-v1-unsigned` / `org-iso-mdoc`）なので、
  ウォレットが拒否する可能性が高い。その結果自体を確かめるのが目的。

## 何をしているか

|            |                                                                                                                                           |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| リクエスト | `openid4vp-v1-unsigned`（DCQL, `mso_mdoc`）と `org-iso-mdoc`（ISO/IEC 18013-7 Annex C）を同時に出し、ウォレットに選ばせる                 |
| 復号       | OpenID4VP `dc_api.jwt` は JWE（ECDH-ES + AES-GCM）、Annex C は HPKE（DHKEM P-256 / HKDF-SHA256 / AES-128-GCM、info は SessionTranscript） |
| デコード   | CBOR の DeviceResponse → IssuerSignedItem ごとの要素と値（顔写真は画像で表示）                                                            |
| 検証       | 発行者署名（COSE_Sign1 を x5chain の Document Signer 証明書で）と、各要素の digest を MSO と照合                                          |
| しない     | J-LIS IACA までの証明書チェーン検証、deviceAuth の検証                                                                                    |

MSO には開示しなかった要素も含めて全要素のハッシュが入るので、namespace
ごとの要素の総数が分かる。

docType は `org.iso.23220.1.jp.mnc`、日本独自 namespace は
`org.iso.23220.1.jp`。
後者の要素名はデジタル庁の非公開仕様で決まっているため、候補（`web/client/lib/mdoc/candidates.ts`）は推測。

## 構成

[kuboon/deno-remix-tmpl](https://github.com/kuboon/deno-remix-tmpl) の static
モード （Remix v3 + Deno、`@remix-kbn/ssg` で GitHub Pages に静的出力）。

- `web/client/lib/mdoc/` — CBOR / JWE / HPKE / X.509 / リクエスト組み立て /
  DeviceResponse 解析。 `mdoc.test.ts` は `jose` と `@hpke/core`
  で暗号化した応答を偽ウォレットとして作り、往復で検証する
- `web/client/islands/probe.tsx` — UI
- `web/client/pages/index.tsx` — ページ

```bash
deno task dev    # http://localhost:8000
deno task test
deno task check
deno task build  # web/dist
```

DC API は secure context が要る。`localhost` は対象なので、PC の Chrome で開いて
QR コードからスマホのウォレットにつなげられる。
