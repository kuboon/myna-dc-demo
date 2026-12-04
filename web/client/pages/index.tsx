import { css, type Handle } from "@remix-run/component";

import { Probe } from "../islands/probe.tsx";
import { cardStyle } from "../theme.ts";

export const title = "マイナカード DC API プローブ";
export const description =
  "Digital Credentials API でスマホのマイナンバーカード（mdoc）に提示を求め、返ってきたデータをブラウザ内だけで復号・デコードして表示します。";

export const hydrate = true;

export default function Home(_handle: Handle) {
  return () => (
    <>
      <h1 mix={titleStyle}>マイナカード DC API プローブ</h1>
      <p>
        <a href="https://developer.chrome.com/blog/digital-credentials-api-shipped">
          Digital Credentials API
        </a>{" "}
        でスマホのマイナンバーカード（ISO mdoc, docType{" "}
        <code>org.iso.23220.1.jp.mnc</code>
        ）に提示を求め、返ってきた中身をこのブラウザの中だけで復号・デコードして表示します。
        鍵はリクエストのたびにブラウザで作り、データはどこにも送りません。
      </p>

      <details mix={[cardStyle, notesStyle]}>
        <summary>前提と限界</summary>
        <ul>
          <li>
            リクエストは<strong>署名なし</strong>です（
            <code>openid4vp-v1-unsigned</code> / <code>org-iso-mdoc</code>
            ）。Apple Wallet は Apple 発行の証明書で署名したリクエストを、Google
            ウォレットも署名付きリクエストを前提にしているため、拒否される可能性が高いです。拒否されたらログにエラー名が出ます。
          </li>
          <li>
            日本独自 namespace <code>org.iso.23220.1.jp</code>{" "}
            の要素名は、デジタル庁の非公開仕様（カード代替電磁的記録 Profile
            仕様書）で決まっているため、候補は推測です。
          </li>
          <li>
            発行者の署名と各要素のハッシュは検証しますが、J-LIS の IACA
            ルートまでの証明書チェーンと、端末署名（deviceAuth）は検証しません。
          </li>
          <li>
            自分のカードで中身を確かめるためのものです。番号法上の本人確認には、認定を受けた確認用プログラムが必要です。
          </li>
          <li>
            Android では Chrome、PC では Chrome から QR
            コードでスマホにつなげます。iPhone は Safari（
            <code>org-iso-mdoc</code> のみ）です。
          </li>
        </ul>
      </details>

      <Probe />
    </>
  );
}

const titleStyle = css({ fontSize: "1.5rem", margin: "0 0 0.5rem" });

const notesStyle = css({
  marginBlock: "1rem",
  fontSize: "0.9rem",
  "& summary": { cursor: "pointer", fontWeight: 600 },
  "& li": { marginBlock: "0.35rem" },
});
