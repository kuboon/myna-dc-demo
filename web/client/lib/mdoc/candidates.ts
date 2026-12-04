/**
 * Data elements to ask a My Number Card mdoc for.
 *
 * `org.iso.23220.1` names come from ISO/IEC 23220-2. The Japanese namespace `org.iso.23220.1.jp`
 * is defined by the Digital Agency's profile specification, which is not public, so its names here
 * are guesses. A wallet leaves out elements it does not hold (or lists them under `errors`), so
 * asking for a wrong name costs nothing.
 */

import type { Claim } from "./request.ts";

export const NS_ISO = "org.iso.23220.1";
export const NS_JP = "org.iso.23220.1.jp";

export interface Candidate {
  namespace: string;
  element: string;
  label: string;
  /** Checked by "基本だけ" and on first load. */
  basic?: boolean;
  /** Possibly the Individual Number: never checked by default. */
  sensitive?: boolean;
  /** Not from a public specification. */
  guess?: boolean;
}

const iso = (
  element: string,
  label: string,
  flags: Partial<Candidate> = {},
): Candidate => ({ namespace: NS_ISO, element, label, ...flags });
const jp = (
  element: string,
  label: string,
  flags: Partial<Candidate> = {},
): Candidate => ({ namespace: NS_JP, element, label, guess: true, ...flags });

export const CANDIDATES: readonly Candidate[] = [
  iso("family_name_unicode", "姓", { basic: true }),
  iso("given_name_unicode", "名", { basic: true }),
  iso("birth_date", "生年月日", { basic: true }),
  iso("sex", "性別", { basic: true }),
  iso("resident_address_unicode", "住所", { basic: true }),
  iso("resident_city_unicode", "市区町村"),
  iso("resident_postal_code", "郵便番号"),
  iso("resident_country", "居住国"),
  iso("portrait", "顔写真", { basic: true }),
  iso("nationality", "国籍"),
  iso("issue_date", "発行日"),
  iso("expiry_date", "有効期限", { basic: true }),
  iso("issuing_authority_unicode", "発行者"),
  iso("issuing_country", "発行国"),
  iso("age_in_years", "年齢", { basic: true }),
  iso("age_birth_year", "生まれ年"),
  iso("age_over_18", "18歳以上", { basic: true }),
  iso("age_over_20", "20歳以上", { basic: true }),
  iso("age_over_65", "65歳以上"),
  iso("document_number", "文書番号（個人番号の可能性）", { sensitive: true }),
  jp("family_name_unicode", "姓", { basic: true }),
  jp("given_name_unicode", "名", { basic: true }),
  jp("full_name_unicode", "氏名", { basic: true }),
  jp("name_kana", "振り仮名", { basic: true }),
  jp("birth_date", "生年月日", { basic: true }),
  jp("sex", "性別", { basic: true }),
  jp("resident_address_unicode", "住所", { basic: true }),
  jp("address", "住所", { basic: true }),
  jp("local_government_code", "市区町村コード", { basic: true }),
  jp("municipality_code", "市区町村コード", { basic: true }),
  jp("portrait", "顔写真", { basic: true }),
  jp("expiry_date", "有効期限", { basic: true }),
  jp("issue_date", "発行日"),
  jp("individual_number", "個人番号", { sensitive: true }),
  jp("document_number", "個人番号/文書番号", { sensitive: true }),
];

export const DOC_TYPES = [
  { value: "org.iso.23220.1.jp.mnc", label: "マイナンバーカード" },
  { value: "org.iso.23220.photoid.1", label: "Photo ID" },
  { value: "org.iso.18013.5.1.mDL", label: "運転免許証 (mDL)" },
  { value: "com.google.wallet.idcard.1", label: "Google ID pass" },
] as const;

export const claimKey = ([ns, element]: Claim): string => `${ns} ${element}`;

/** "namespace element" lines → claims. Blank and one-word lines are skipped. */
export function parseCustomClaims(text: string): Claim[] {
  return text.split("\n").flatMap((line) => {
    const [ns, element] = line.trim().split(/\s+/);
    return ns && element ? [[ns, element] as const] : [];
  });
}
