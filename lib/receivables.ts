import { datedTransfer, nonBill, normalizeCompany } from "./billing-document";
import { cashEntry, ready } from "./cash-entry";
import type { Doc } from "./types";
import { parseDate, toISO } from "./format";

export type IssuedKind = "candidate" | "review" | "exclude";
export type Issued = { kind: IssuedKind; reason: string };
export type Income = { customer: string; amount: number; due: string; issue: string; number: string; account: string; received: string };
export type Receivable = Income & { revision: string; cancelled: boolean };
const flat = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[\s\u200b]/g, "");
const mark = /自社発行|発行済|発行請求|売上請求|売掛|請求書発行(?!依頼|事業者)|salesinvoice|発行分|発行控/g;
const title = /請求書(?!発行事業者)|請求明細|invoice/;
const other = /草稿|見本|下書|仮請求|押印前|draft|sample|請求書発行依頼|請求書一覧|請求書管理|支払通知|仕入先|受取請求|受領請求|買掛|振替|引落/;
const excluded = (reason: string): Issued => ({kind:"exclude",reason});
const self = (name: string, own: string) => !!normalizeCompany(own) && normalizeCompany(name) === normalizeCompany(own);
const addressedToSelf = (s: string, own: string) => {
  const n = normalizeCompany(own);
  return !!n && normalizeCompany(s).replace(/[_・-]/g,"").split(n).slice(1).some(v => /^(?:御中|様)/.test(v));
};
export function issuedFile(name: string, own: string, folder = "", type = ""): Issued {
  const file = flat(name.replace(/\.[a-z0-9]+$/i, "")), doc = flat(type), path = flat(folder);
  const subject = file + " " + doc;
  // 発行控は原本として使える。受領証・送付状等の否定判定は支払側と共有する。
  const rejection = nonBill(subject.replace(/(?:売上|発行)請求書/g,"請求書").replace(mark,"").replace(/請求書(の?控え?)/g,"請求書"));
  if (rejection || other.test(subject) || datedTransfer.test(file) || /受領請求|買掛|受取請求|支払請求/.test(path))
    return excluded(rejection?.reason ?? "発行請求書以外");
  if (addressedToSelf(subject,own)) return excluded("自社宛");
  const invoice = title.test(subject);
  const addressed = /御中|様(?!式)/.test(file);
  const explicit = !!(subject + path).match(mark) || /請求書控/.test(file);
  if (invoice && (explicit || addressed)) return {kind:"candidate",reason:explicit ? "発行の表記" : "取引先宛の請求書"};
  if (invoice || explicit || addressed) return {kind:"review",reason:"発行元・書類の種類を要確認"};
  return excluded("請求の記載なし");
}
export function issuedText(text: string, own: string): string | null {
  const h = flat(text.slice(0,1500));
  const pos = h.search(title);
  const front = h.slice(0,pos < 0 ? 180 : Math.min(pos,180));
  const notInvoice = nonBill(front.replace(mark,""));
  if (notInvoice || other.test(front) || /入金済|支払済|決済済|残額[:¥]?0円|取消済/.test(h)) return "発行請求書以外・入金済みの可能性があります";
  if (addressedToSelf(h,own)) return "自社宛の請求書です";
  const issuer = h.match(/(?:発行元|請求元|差出人)[:]?(.{1,64})/);
  if (issuer && normalizeCompany(own) && !normalizeCompany(issuer[1]).startsWith(normalizeCompany(own))) return "発行元が自社と一致しません";
  return null;
}
export function validDate(d: unknown): d is string {
  return typeof d === "string" && /^(19|20|21)\d\d-\d\d-\d\d$/.test(d) && toISO(parseDate(d)) === d;
}
function date(s?:string) {
  const m = s?.match(/(20\d\d)(?:[年./-](\d{1,2})[月./-](\d{1,2})|(\d\d)(\d\d))(?!\d)/);
  if (!m) return "";
  const d = [m[1],(m[2]||m[4]).padStart(2,"0"),(m[3]||m[5]).padStart(2,"0")].join("-");
  return validDate(d) ? d : "";
}
function addressee(t: string) {
  const v = t.normalize("NFKC").match(/([^\n【】]{1,110}?)(?:御中|様(?!式))/)?.[1] ?? "";
  const clean = v.replace(/.*(?:請求先|宛先|請求書|自社発行|売上請求|発行済|INVOICE)[:：_\s-]*/i,"")
    .replace(/^[_\s-]*(?:\d{6,8}[_\s-]*)?/,"").replace(/[_\s-]+$/,"").trim();
  const corp = clean.match(/(?:株式会社|合同会社|有限会社|\(株\)|\(有\))[^_]+$/);
  return clean.length > 75 ? "" : (corp?.[0] ?? clean).trim();
}
export type InvoiceHints = {amount?: number; invoiceNo?: string; due?: string; issue?: string; customer?:string};
export function incomeDraft(name:string, own:string, text = "", hints: InvoiceHints = {}): Income {
  const file = name.normalize("NFKC"), t = text.normalize("NFKC").replace(/[ \t]+/g,"");
  const total = t.match(/(?:ご?請求(?:金額|額)|税込合計|合計金額)(?:\(税込\))?[:¥\s]*([\d,]+)(?![\d,.])/i)
    ?? file.match(/\(¥?([\d,]+)円?\)|¥([\d,]+)|([\d,]+)円/);
  const customer = addressee(text) || addressee(file) || hints.customer || "";
  const amount = Number((total?.[1] || total?.[2] || total?.[3] || "").replace(/,/g,""));
  const due = date((t + "\n" + file).match(/(?:入金|お?支払[い]?|振込)(?:予定日|期日|期限|日)[:_\s]*(20[\d年./月-]{6,10})/)?.[1]);
  const issue = date(t.match(/(?:請求日|発行日)[:\s]*(20[\d年./月-]{6,10})/)?.[1]) || date(file.replace(/(?:入金|支払|振込)(?:予定日|期日|期限|日)[:_\s]*20[\d年./月-]{6,10}/g,""));
  return {customer:self(customer,own) ? "" : customer, amount:hints.amount || amount || 0, due:validDate(hints.due) ? hints.due : due,
    issue:validDate(hints.issue) ? hints.issue : issue, number:hints.invoiceNo || "", account:"売上高", received:""};
}
export function cleanIncome(raw: unknown, own:string, today:string): Income | null {
  const v = raw as Income;
  const str = (s: unknown,n:number) => typeof s === "string" && s.length <= n && !/[\x00-\x1f]/.test(s);
  if (!v || !str(v.customer,150) || !v.customer.trim() || self(v.customer,own) || !str(v.number,80) || !str(v.account,80) || !v.account.trim()
    || !Number.isSafeInteger(v.amount) || v.amount <= 0 || v.amount >= 1e12 || !validDate(v.due)
    || (v.issue !== "" && (!validDate(v.issue) || v.issue > v.due))
    || (v.received !== "" && (!validDate(v.received) || v.received > today || v.received < v.issue))) return null;
  return {customer:v.customer.trim(),amount:v.amount,due:v.due,issue:v.issue,number:v.number.trim(),account:v.account.trim(),received:v.received};
}
export function receivable(doc?:Doc): Receivable | null {
  const v=cashEntry(doc);
  if (v && v.side==="in" && !doc?.payments?.length && ready(v)) return {customer:v.party,amount:v.amount,due:v.date||v.settled,received:v.settled,
    number:v.number,account:v.account,issue:v.issue,revision:v.version,cancelled:v.bin};
  const r = (doc?.ocr as {receivable?:Receivable} | null)?.receivable;
  return doc?.doc_type === "other" && !!doc.mf_box_file_id && !doc.payments?.length && r && typeof r.revision === "string" &&
    typeof r.cancelled === "boolean" && cleanIncome(r,"","2199-12-31") ? r : null;
}
export function incoming(docs:Doc[]) {
  return docs.flatMap(doc => { const r = receivable(doc); return r && !r.cancelled ? [{...r,docId:doc.id,origin:cashEntry(doc)?.origin??"invoice"}] : []; });
}
// 前月末に未回収だった請求は売掛金の内訳。期間外に回収する分も月末一括入金から外す。
export function incomePlan(docs:Doc[], start:string, end:string, ar:number) {
  let residual = Math.max(0,ar);
  const events = [];
  for (const r of incoming(docs)) {
    const d = r.received || r.due;
    if (r.received && r.received < start) continue;
    if ((r.origin==="invoice" || r.origin==="bank" && /売掛/.test(r.account)) && (!r.issue || r.issue < start)) residual = Math.max(0,residual-r.amount);
    if (d >= start && d <= end) events.push({...r,date:d});
  }
  return {residual,events};
}
