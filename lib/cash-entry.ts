import type {Doc} from "./types";
import {parseDate, toISO} from "./format";
export type Side = "in" | "out";
export const origins = {invoice:"請求書", payroll:"人件費", bank:"預金明細", manual:"手入力", expense:"立替経費", card:"カード"};
export type Origin = keyof typeof origins;
export interface Entry {
  side:Side; origin:Origin; party:string; date:string; amount:number; memo:string; account:string;
  issue:string; settled:string; cf:string; pl:string; bank:string; number:string;
}
export type SavedEntry = Entry & {version:string; bin:boolean; sourceKey?:string};
export const blank=(side:Side,origin:Origin="manual"):Entry=>({
  side,origin,party:"",date:"",amount:0,memo:"",issue:"",settled:"",number:"",bank:"",
  account:origin==="payroll"?"給料手当":origin==="invoice" && side==="in"?"売上高":"",
  cf:origin==="payroll"?"人件費":"",pl:origin==="payroll"?"personnel":""
});
export const dateOK=(s:unknown):s is string=>typeof s==="string" && /^(19|20|21)\d\d-\d\d-\d\d$/.test(s) && toISO(parseDate(s))===s;
export const todayJp=()=>new Date(Date.now()+9*36e5).toISOString().slice(0,10);
export const effective=(r:Entry)=>r.settled || r.date;
export const ready=(r:Entry)=>dateOK(effective(r)) && r.amount>0 && !!r.party.trim();
export function validEntry(r:Entry) {
  return !!r && ["in","out"].includes(r.side) && Object.hasOwn(origins,r.origin) && (r.origin!=="payroll" || r.side==="out")
    && [r.party,r.memo,r.account,r.bank,r.number,r.cf,r.pl].every(s=>typeof s==="string" && s.length<=300)
    && Number.isSafeInteger(r.amount) && r.amount>=0 && r.amount<1e12
    && [r.issue,r.date,r.settled].every(s=>s==="" || dateOK(s)) && (!r.settled || r.settled<=todayJp())
    && (!r.issue || !effective(r) || r.issue<=effective(r));
}
export function cashEntry(d?:Doc):SavedEntry|null {
  const r=(d?.ocr as {cash?:SavedEntry}|null)?.cash;
  return d?.doc_type==="other" && r && typeof r.version==="string" && typeof r.bin==="boolean" && validEntry(r) ? r : null;
}
export const isHidden=(d:Doc)=>{
  const r=cashEntry(d);
  return !!r && (r.bin || r.origin!=="invoice" && !d.temp_path && !d.mf_box_file_id);
};
export const label=(r:Entry)=>r.origin==="invoice" ? r.side==="in"?"発行請求書":"受取請求書" : origins[r.origin];
export const rowKey=(r:Entry)=>[r.side,effective(r),r.amount,r.party.normalize("NFKC").toLowerCase().replace(/\s/g,"")].join("|");
export function amountInYen(raw:string) {
  const s=raw.normalize("NFKC").replace(/[\s¥円]/g,"").replace(/^[△▲−]/,"-");
  if (!s || s==="-") return 0;
  return /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.0+)?$/.test(s) ? Number(s.replaceAll(",","")) : NaN;
}
