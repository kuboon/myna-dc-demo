# myna-dc-demo

マイナンバーカード（ISO mdoc）に Digital Credentials API
で提示を求め、取れるデータを
ブラウザ内だけで復号・デコード・検証して表示するプローブ。`kuboon/deno-remix-tmpl`
の static モードから作った（サーバー API なし、GitHub Pages 配信）。

## 構造

- `web/client/lib/mdoc/` — プロトコル実装。ブラウザで動く純粋な TS（`Deno.`
  を使わない）。
  - `request.ts`: `buildRequest()` が DC API の requests
    と秘密鍵を作り、`openResponse()` が 応答を復号して
    DeviceResponse（CBOR）にする
  - `analyse.ts`: 発行者署名・digest の検証と要素の取り出し
  - `cbor.ts` / `jwe.ts` / `hpke.ts` / `x509.ts` / `bytes.ts`:
    下回り。依存ライブラリなし
  - `candidates.ts`: 要求する要素の候補。`org.iso.23220.1.jp` の名前は推測
  - `mdoc.test.ts`: `jose` と `@hpke/core` を偽ウォレットにした往復テスト
    （`/// <reference lib="deno.ns" />` で client の型チェックに通している）
- `web/client/islands/probe.tsx` — UI の island。状態は全部ここ
- `web/client/pages/index.tsx` — トップページ（唯一のページ）
- `web/server/` — router・asset bundler・og 画像。SSG 用で、API は無い

## 注意

- 応答データ（氏名・住所・顔写真・個人番号の可能性があるもの）を外部に送る処理を足さない。
- DC API の呼び出しはユーザー操作（transient activation）の中で行う。click
  ハンドラ内で `await` を挟みすぎない。

## 開発

```bash
deno task dev      # 開発サーバー
deno task build    # GitHub Pages 用の静的サイトを web/dist へ生成
deno task test     # テスト
deno task check    # 型チェック + lint + fmt
```

## コーディング規約

- Deno ファースト（Web API 優先、Node.js API は必要最小限）
- TypeScript strict mode
- テストは `Deno.test()` + `@std/assert`
- ファイル名はスネークケース（例: `dpop_test.ts`）
- ページ/island の見た目は `@remix-run/component` の `css()` mixin と
  `web/client/tokens.ts` のトークンで書く (Tailwind / daisyUI は使わない)
- ブラウザへ渡るコードは `web/client/` に置き、`Deno.` を参照しない
