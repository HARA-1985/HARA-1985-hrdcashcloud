// ファイル名・書類種別・本文から、支払うべき請求かを判定する。
// 金額、取引先、発行日、登録番号だけでは請求の根拠にしない。
export type BillingKind = "invoice" | "payment" | "review" | "exclude";
export type Screening = { kind: BillingKind; reason: string };
export const eligible = (s: Screening) => s.kind === "invoice" || s.kind === "payment";
export const confirmedInvoice: Screening = { kind: "invoice", reason: "手動で請求書と確認" };
export const hold = (reason: string): Screening => ({ kind: "review", reason });
const unknown = "請求・支払を示す記載なし";
export const needsOriginal = (s: Screening) => s.kind === "review" && s.reason === unknown;
const exclude = (reason: string): Screening => ({ kind: "exclude", reason });
const invoice = (reason: string): Screening => ({ kind: "invoice", reason });
const payment = (reason: string): Screening => ({ kind: "payment", reason });
const flat = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[\s\u200b]/g, "");
export const normalizeCompany = (s: string) => flat(s).replace(/株式会社|有限会社|合同会社|\([株有同]\)/g, "");
const negative: [RegExp,string][] = [
  [/入出金|口座明細|取引明細|残高証明|預金通帳|通帳写|bankstatement/, "入出金明細・残高資料"],
  [/振込済|振替済|支払い?済|入金済|決済済|引き?落と?し?済|振込(受付|結果|完了|控|明細)|送金(済|完了|控)|paidinvoice|paymentreceipt/, "支払済み・振込結果"],
  [/領収[書証]|レシート|領収明細|receipt|受領書|受取証/, "領収書・受領証"],
  [/立替|仮払|経費精算|精算書|旅費精算|交通費精算|通勤手当|出張精算|経費申請|expensereport/, "立替・経費精算"],
  [/見積|注文書|注文請書|発注書|納品書|検収書|出荷明細|作業依頼書|申込書|契約書|覚書|仕様書|quotation|estimate|purchaseorder|deliverynote|proforma/, "見積・発注・納品・契約等"],
  [/在庫表|使用表|棚卸|報告書|議事録|稟議|計画書|事業計画|試算表|決算書|予算|元帳|給与明細|源泉徴収票|申告書|証明書|勤怠|出勤簿/, "社内資料・会計資料"],
  [/自社発行|発行済|発行請求|売上請求|売掛|請求書の?(再?発行(依頼|一覧|控|済|事業者)|控|一覧|送付状|送付のご案内|様式|雛形|ひな形|テンプレート)|請求管理|入金(予定|通知|案内)|salesinvoice/, "発行側の資料・請求書以外"],
  [/小口用|口座間|資金移動|返金|取消|キャンセル|後日.{0,12}カードで引落|カード(決済分|利用控)|クレジット利用明細|creditnote/, "資金移動・返金・重複の可能性"],
];

export function nonBill(value: string) {
  const match = negative.find(([pattern]) => pattern.test(value));
  return match ? exclude(match[1]) : null;
}

const billTitle = /請求書|請求明細|請求データ|ご請求(額|金額|のお知らせ|のご案内)|御請求額|請求通知|invoice/;
const paymentTitle = /支払[い]?(通知|明細|予定|データ|依頼|案内)|口座振替(通知|のお知らせ|のご案内|額|依頼済)|引[き]?落[とし]*(予定|通知|のお知らせ)|納付書|納入告知書|納税通知書|振込(予定|データ)|paymentnotice/;
export const datedTransfer = /(?:^|[【(\[_])(?:\d{1,2}[./月-]?\d{2}日?)(?:までに)?(?:振替|振込|引落|支払)|\d{1,2}月(?:末|\d{1,2}日)支払/;

export function screenName(fileName: string, ownNames: string[] = [], folder = ""): Screening {
  const name = flat(fileName.replace(/\.(pdf|png|jpe?g|webp|heic)$/i, ""));
  const excluded = nonBill(name);
  if (excluded) return excluded;
  if (/売上請求|発行請求|発行済|売掛|請求書発行|入金管理/.test(flat(folder))) return exclude("発行側のフォルダ");
  if (/押印前|下書き|サンプル|draft|sample/.test(name)) return hold("下書き・見本の可能性");
  if (/(御中|様)(?!式)/.test(name) && !ownNames.some(n => {
    const own = normalizeCompany(n);
    return own && /^(御中|様)/.test(normalizeCompany(name).split(own)[1]?.replace(/^[_・-]+/, "") ?? "");
  })) return hold("宛先を要確認");
  if (billTitle.test(name)) return invoice("ファイル名に請求書の表記");
  if (paymentTitle.test(name) || datedTransfer.test(name) || /納税\(.+税\)|税\d[\d,]+円/.test(name))
    return payment("支払通知・納付書・日付付きの支払指示");
  return hold(unknown);
}

export function screenBox(file: Record<string, unknown>, ownNames: string[] = [], folder = ""): Screening {
  const name = screenName(String(file.file_name ?? ""), ownNames, folder);
  if (name.kind === "exclude") return name;
  const type = flat([file.document_type, file.document_type_name, file.document_category, file.document_kind]
    .filter((v): v is string => typeof v === "string").join(" "));
  const negativeType = nonBill(type);
  if (negativeType) return negativeType;
  if (name.kind === "review" && !needsOriginal(name)) return name;
  if (billTitle.test(type)) return invoice("Boxの書類種別が請求書");
  if (paymentTitle.test(type)) return payment("Boxの書類種別が支払通知");
  return name;
}

export function screenText(text: string, initial: Screening, ownNames: string[] = []): Screening {
  if (initial.kind === "exclude" || !text.trim()) return initial;
  const body = flat(text.slice(0, 12000));
  // 本文中の「領収書は発行しません」「契約書に基づく」等を表題と取り違えない。
  const head = body.slice(0, 240);
  const firstTitle = head.search(/(?:ご|御)?請求書(?!発行事業者)|請求明細|invoice/);
  const front = firstTitle < 0 ? head : head.slice(0, firstTitle);
  const negativeTitle = nonBill(front);
  if (negativeTitle) return negativeTitle;
  if (/支払[い]?済み|振込済み|決済済み|入金済み|残額[:¥]?0円|amountdue[:$]?0\.00/.test(head))
    return exclude("支払済み・残額なし");
  const issuer = head.match(/(?:発行元|請求元|差出人)[:]?(.{1,60})/);
  if (issuer && ownNames.some(n => normalizeCompany(n) && normalizeCompany(issuer[1]).startsWith(normalizeCompany(n))))
    return exclude("自社発行");
  if (firstTitle >= 0 && /御中/.test(head) && ownNames.some(n => {
    const co = normalizeCompany(n), h = normalizeCompany(head);
    return co && h.includes(co) && !h.includes(co + "御中") && !h.includes(co + "様");
  })) return hold("発行元と宛先を要確認");
  if (initial.kind === "review" && !needsOriginal(initial)) return initial;
  if (firstTitle >= 0 || /下記の?通り(?:ご|御)?請求|下記の?とおり(?:ご|御)?請求|請求金額|ご請求額|amountdue/.test(body))
    return invoice("本文に請求書の表題・請求金額");
  if (paymentTitle.test(head) || (/支払[い]?(期限|期日)|振込(期限|期日)/.test(body) && /支払[い]?金額|振込金額/.test(body)))
    return payment("本文に支払通知・支払金額と期限");
  return initial;
}
