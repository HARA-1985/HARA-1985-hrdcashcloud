import { cashEntry } from "./cash-entry";
import type { Doc, Payment } from "./types";
import { PL_ITEMS } from "./pl";
import { CF_ITEMS, cfItemOf, payeeCfMap } from "./view";
import { incoming, validDate } from "./receivables";
import { normalizeCompany } from "./billing-document";

export type Posting = { account: string; pl: string; cf: string; date: string };
export type Suggestion = Omit<Posting,"date"> & { reason:string };
export const plOptions = PL_ITEMS.filter(([k]) => !["cash","sales"].includes(k));
export const unassigned = "未分類";
const rules: [RegExp,string[]][] = [
  [/仕入高|商品仕入|原材料費|材料仕入|仕入代金/,["仕入高","商品仕入高","材料費"]],
  [/電気料金|電気代|電力料金|ガス料金|水道料金|水道光熱費/,["水道光熱費","光熱費"]],
  [/通信費|プロバイダ|携帯電話|電話料金|通信料|インターネット|回線使用料/,["通信費","通信交通費"]],
  [/旅費交通費|新幹線|鉄道運賃|航空券|宿泊費|タクシー/,["旅費交通費","旅費","交通費"]],
  [/広告宣伝|広告料|広告費|広告掲載|販促費|広告配信/,["広告宣伝費","広告費","販売促進費"]],
  [/荷造運賃|運送代|配送料|運送料|配送費|宅配便|送料/,["荷造運賃","発送配達費","運賃","荷造発送費"]],
  [/業務委託|委託料|外注費|外注加工/,["業務委託費","外注費","外注加工費"]],
  [/税理士|顧問料|弁護士|公認会計士|報酬料金/,["支払報酬料","支払報酬","支払手数料"]],
  [/地代家賃|賃借料|家賃|賃貸料|事務所賃料/,["地代家賃","賃借料"]],
  [/支払手数料|決済手数料|仲介手数料/,["支払手数料","手数料"]],
  [/保険料(?!控除)|損害保険/,["保険料","損害保険料"]],
  [/給料手当|給与手当|賃金|給与支給/,["給料手当","給与手当","給与"]],
  [/法定福利|社会保険料|厚生年金/,["法定福利費"]],
  [/消耗品|文具|トナー|事務用品/,["消耗品費","事務用品費"]],
  [/修繕費|修理代/,["修繕費"]],
  [/交際費|接待費/,["接待交際費","交際費"]],
  [/クラウド利用料|システム利用料|サブスクリプション/,["システム利用料","通信費","支払手数料"]],
  [/法人税等|法人住民税/,["法人税等","法人税、住民税及び事業税"]],
  [/印紙税|固定資産税|租税公課/,["租税公課"]],
  [/支払利息|借入利息/,["支払利息"]],
];
export const commonAccounts = [...new Set(rules.flatMap(([,names])=>names))];
export function clues(text:string) {
  const t = text.normalize("NFKC").replace(/\s/g,"").replace(/振込手数料|お振込み手数料|配送料[¥:]*0円/g,"");
  const hits = rules.filter(([r]) => r.test(t));
  if (hits.some(([,v])=>v[0]==="法定福利費")) return ["法定福利費"];
  return hits.map(([,v])=>v[0]);
}
export function categories(account:string): Pick<Posting,"pl"|"cf"> {
  if (!account) return {pl:"",cf:""};
  if (/仕入|原材料|原価|製造|外注加工/.test(account)) return {pl:"cogs",cf:"仕入支払"};
  if (/法定福利/.test(account)) return {pl:"personnel",cf:"税金・社会保険"};
  if (/役員報酬|給与|給料|賃金|賞与|福利厚生|雑給|退職|通勤/.test(account)) return {pl:"personnel",cf:"人件費"};
  if (/法人税|法人住民税/.test(account)) return {pl:"tax",cf:"税金・社会保険"};
  if (/租税|社会保険/.test(account)) return {pl:"other",cf:"税金・社会保険"};
  if (/支払利息/.test(account)) return {pl:"nonop",cf:"利息支払"};
  if (/機械装置|工具器具備品|車両運搬具|建物附属設備|^建物$/.test(account)) return {pl:"off",cf:"設備投資（有形固定資産）"};
  if (/^ソフトウェア$/.test(account)) return {pl:"off",cf:"ソフトウェア・無形資産"};
  if (/敷金|保証金/.test(account)) return {pl:"off",cf:"敷金・保証金"};
  return {pl:"other",cf:"経費支払"};
}
export function cleanPosting(v:Posting) {
  return typeof v?.account === "string" && !!v.account.trim() && v.account.length <= 80 && CF_ITEMS.includes(v.cf)
    && (plOptions.some(([k])=>k===v.pl) || v.pl==="off") && validDate(v.date);
}
export function posting(doc?:Doc):Posting | null {
  const r=cashEntry(doc);
  if (r && r.side==="out" && r.account) return {account:r.account,pl:r.pl || categories(r.account).pl,cf:r.cf,date:r.issue||r.date||r.settled};
  const p = (doc?.ocr as {posting?:Posting} | null)?.posting;
  return p && cleanPosting(p) ? p : null;
}
// 取引日や連番を金額と誤認しないよう、円表記または明確な括弧内金額だけを使用。
export function billFileFields(file:string) {
  const base=file.normalize("NFKC").replace(/\.[a-z0-9]+$/i,"").replace(/^[_\s]*(?:【[^】]*】)?[_\s]*/,"");
  const date=base.match(/(?:^|\D)(20\d\d)[年./-]?(0[1-9]|1[0-2])[月./-]?([0-3]\d)(?!\d)/);
  const d=date ? date.slice(1).join("-") : "";
  const issue=validDate(d) && !/(?:支払|入金|振込|振替)(?:予定日|期日|期限|日)?[:_\s]*20\d\d/.test(base) ? d : "";
  const amounts=[...base.matchAll(/(?:\(\s*¥?([\d,]+)\s*(円?)\s*\)|¥([\d,]+)|([\d,]+)円)/g)];
  const a=amounts[0];
  const digits=(a?.[1]||a?.[3]||a?.[4]||"").replace(/,/g,"");
  const ambiguous=a?.[1] && !a[2] && !a[0].includes("¥") && (digits.length<3 || /^20\d{2}(?:\d\d){0,2}$/.test(digits));
  const amount=amounts.length===1 && !ambiguous && !/[+＋]|[-△▲]\s*\d+円/.test(base) ? Number(digits)||undefined : undefined;
  const party=base.replace(/^(?:\d{4}年\d{1,2}月(?:分)?|[\d./-]{6,})?[_\s-]*/,"").replace(/(?:御?請求書|ご請求|_?20\d{6}|\([\d,]+円?\)).*$/i,"").replace(/[_\s-]+$/,"").trim();
  const payee=party && !/御中|様|振込|振替|支払通知|^請求|^invoice|^[\d_ -]+$/i.test(party) ? party : "";
  return {issue,amount,payee};
}
type History = {date:string;amount:number;account:string; partner:string; remark:string; files:string[]; sale:boolean};
export type Reference = {accounts:string[]; history:History[]};
type Raw = Record<string,unknown>;
const str = (v:unknown) => typeof v==="string" ? v.trim() : "";
const key = (s:string) => normalizeCompany(s).replace(/[_\-・]/g,"");
export function mfReference(accounts:Raw[], journals:Raw[], reportNames:string[]):Reference {
  const names = new Map(accounts.map(a=>[String(a.id),str(a.name || a.account_name)]));
  const active = new Set([...reportNames,...accounts.filter(a=>a.available!==false && a.is_active!==false).map(a=>names.get(String(a.id)) || "")].filter(Boolean));
  const history:History[]=[];
  for (const j of journals) {
    if (!Array.isArray(j.branches) || j.journal_type === "adjusting_entry" || j.is_deleted === true) continue;
    for (const branch of j.branches) {
      for (const sale of [false,true]) {
        const side = sale ? branch?.creditor : branch?.debitor;
        if (!side) continue;
        const account = str(side.account_name || side.account?.name) || names.get(String(side.account_id)) || "";
        if (!account || /未払|買掛|売掛|預金|現金|仮払|仮受|前払|前受|未収|預り金|借入|立替金|繰越|消費税|諸口|資本金|事業主|未成|商品$/.test(account)) continue;
        if (sale ? !/売上|営業収益|役務収益/.test(account) : /売上(?!原価)|受取利息|収益|収入/.test(account)) continue;
        if (active.size && !active.has(account)) continue;
        const files = [j.voucher_file_ids,branch.voucher_file_ids].flatMap(v=>Array.isArray(v) ? v.map(String) : []);
        const other=sale ? branch.debitor : branch.creditor;
        const counterparty=side.partner_name || side.trade_partner_name || side.partner?.name || branch.partner_name || other?.partner_name || other?.trade_partner_name;
        history.push({account,files,sale,partner:key(str(counterparty)),remark:key([branch.remark,j.remark,j.description,side.sub_account_name,other?.sub_account_name].map(str).join(" ")),
          date:str(j.transaction_date).slice(0,10),amount:Number(side.value??side.amount)});
      }
    }
  }
  return {accounts:[...active],history};
}
export function suggest(ref:Reference, party:string, boxId:string|null, hints:string[], sale=false, match?:{amount?:number;issue?:string}):Suggestion {
  const make = (account:string,reason:string) => ({account,reason,...(sale ? {pl:"sales",cf:""} : categories(account))});
  const n = key(party);
  const rows = ref.history.filter(r=>r.sale===sale);
  const matches = rows.filter(r=>boxId && r.files.includes(boxId));
  const exact = [...new Set(matches.map(r=>r.account))];
  if (exact.length===1) return make(exact[0],"MF会計の同一証憑");
  if (exact.length>1) return make("","MFの仕訳に複数科目あり。要確認");
  const candidates = [...new Set(hints.flatMap(h=>rules.find(([,a])=>a[0]===h)?.[1] ?? [h]))];
  const history = rows.filter(r=>n.length>=2 && (r.partner ? r.partner===n : n.length>=3 && r.remark.includes(n)));
  if (match?.amount && match.amount>0) {
    const amounts=history.filter(r=>r.amount===match.amount);
    if (amounts.length && new Set(amounts.map(r=>r.account)).size===1)
      return make(amounts[0].account,"MF会計で取引先・金額が一致");
    if (!history.length && validDate(match.issue)) {
      const pairs=rows.filter(r=>r.date===match.issue && r.amount===match.amount && (!r.partner || !n || r.partner===n));
      if (pairs.length===1 && (!hints.length || candidates.includes(pairs[0].account)))
        return make(pairs[0].account,"MF会計で日付・金額が一致。取引先を要確認");
    }
  }
  const counts = new Map<string,number>();
  for (const x of history) counts.set(x.account,(counts.get(x.account)??0)+1);
  const best = [...counts].sort((a,b)=>b[1]-a[1])[0];
  if (best && best[1]/history.length>=0.7 && (sale || !hints.length || candidates.includes(best[0])))
    return make(best[0],"MF会計の同一取引先 " + best[1] + "件");
  if (sale) return make(ref.accounts.find(a=>a==="売上高") ?? "売上高","発行請求書の初期値");
  if (hints.length===1) {
    const hit = candidates.find(n=>ref.accounts.includes(n));
    if (hit) return make(hit,"書類の内容とMF会計の科目が一致");
    if (!ref.accounts.length) return make(hints[0],"書類から推定・MF未照合");
  }
  return make("",hints.length>1 || history.length ? "複数の候補あり。要確認" : "根拠不足・要確認");
}
export type LedgerRow = {docId:string; party:string; date:string; amount:number; account:string; pl:string; cf:string; cashDate:string};
export function ledger(docs:Doc[], payments:Payment[]):LedgerRow[] {
  const byId = new Map(docs.map(d=>[d.id,d]));
  const byPayee=payeeCfMap(payments);
  const rows:LedgerRow[] = incoming(docs).filter(r=>r.origin==="invoice").map(r=>({docId:r.docId,party:r.customer,date:r.issue||r.due,amount:r.amount,account:r.account,pl:"sales",cf:"",cashDate:r.received||r.due}));
  for (const p of payments) {
    if (p.status==="cancelled" || !p.document_id) continue;
    const d=byId.get(p.document_id);
    const draft=cashEntry(d);
    if (!d || d.doc_type!=="invoice" && (!draft || draft.origin!=="invoice" || draft.bin)) continue;
    const a=posting(d);
    rows.push({docId:d.id,party:p.payee_name,date:a?.date || p.due_date,amount:p.amount,account:a?.account || unassigned,pl:a?.pl || "",cf:cfItemOf(p,byPayee),cashDate:p.due_date});
  }
  return rows;
}
export function ledgerGroups(rows:LedgerRow[],months:string[],cash:boolean) {
  const map = new Map<string, Map<string,LedgerRow[]>>();
  for (const row of rows) {
    const month=(cash ? row.cashDate : row.date).slice(0,7)+"-01";
    if (!months.includes(month) || (cash && !row.cf)) continue;
    const group = cash ? row.cf : row.pl;
    const accounts=map.get(group) ?? new Map<string,LedgerRow[]>();
    const values=accounts.get(row.account) ?? [];
    values.push(row); accounts.set(row.account,values); map.set(group,accounts);
  }
  return map;
}
