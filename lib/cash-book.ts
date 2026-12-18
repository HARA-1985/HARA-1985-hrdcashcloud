import type {Doc,Payment} from "./types";
import {blank,cashEntry,effective,ready,type Entry,type Side} from "./cash-entry";
import {receivable, validDate} from "./receivables";
import {awaitingPayment} from "./pending";
import {billFileFields,posting} from "./posting";
import {cfItemOf} from "./view";

export type BookRow={id:string;entry:Entry;bin:boolean;doc?:Doc;payment?:Payment;locked:boolean;waiting?:boolean};
type Hint={payee?:string;amount?:number;issue?:string;due?:string;invoiceNo?:string};
export function invoiceEntry(file:string,h?:Hint):Entry {
  const f=billFileFields(file);
  return {...blank("out","invoice"),party:h?.payee||f.payee,amount:h?.amount||f.amount||0,
    date:validDate(h?.due)?h.due:"",issue:validDate(h?.issue)?h.issue:f.issue,number:h?.invoiceNo||""};
}
export function bookRows(company:string,own:string,docs:Doc[],payments:Payment[]) {
  const rows:BookRow[]=[];
  const byId=new Map(docs.filter(d=>d.company_id===company).map(d=>[d.id,d]));
  const linked=new Set<string>();
  for (const p of payments) {
    if (p.company_id!==company) continue;
    if (p.document_id) linked.add(p.document_id);
    const doc=byId.get(p.document_id||""),acc=posting(doc);
    const origin=p.cf_item==="人件費" || /給与|賞与|人件費/.test(p.payee_name+" "+p.item) ? "payroll" : p.source;
    const entry={...blank("out",origin),party:p.payee_name,amount:p.amount,date:p.due_date,settled:p.status==="paid"?p.due_date:"",
      memo:p.item||"",account:acc?.account||"",cf:cfItemOf(p),bank:p.bank_account_id||""};
    rows.push({id:"p"+p.id,entry,bin:p.status==="cancelled",doc,payment:p,
      locked:!!p.mf_journal_id || p.mf_sync_status==="done" || p.mf_sync_status==="syncing"});
  }
  for (const doc of byId.values()) {
    if (linked.has(doc.id) || doc.payments?.length) continue;
    const r=cashEntry(doc),old=receivable(doc);
    const common={id:"d"+doc.id,doc,locked:false};
    if (r) rows.push({...common,entry:r,bin:r.bin});
    else if (old) rows.push({...common,entry:{...blank("in","invoice"),party:old.customer,date:old.due,amount:old.amount,
      settled:old.received,account:old.account,issue:old.issue,number:old.number},bin:old.cancelled});
    else if (awaitingPayment(doc,own)) {
      const entry=invoiceEntry(doc.file_name,doc.ocr as Hint);
      if (doc.doc_type==="receipt") entry.origin="expense";
      rows.push({...common,entry,bin:false,waiting:true});
    }
  }
  return rows;
}
export function filterBook(rows:BookRow[],side:Side,month:string,state:string,origin:string,search:string) {
  const term=search.normalize("NFKC").toLowerCase().trim();
  return rows.filter(x=>{
    const r=x.entry,d=effective(r);
    if (x.bin!==(state==="bin") || r.side!==side || (origin && origin!==r.origin) || (month && !d.startsWith(month))) return false;
    if (state==="done" && !r.settled || state==="open" && r.settled || state==="missing" && ready(r) && !x.waiting) return false;
    return !term || [r.party,r.memo,r.account,r.number,x.doc?.file_name,r.amount].join(" ").normalize("NFKC").toLowerCase().includes(term);
  }).sort((a,b)=>(effective(a.entry)||"9999").localeCompare(effective(b.entry)||"9999"));
}
// 集計専用。書類ドラフトの仮IDを振込処理や仕訳送信に渡さない。
export function projected(docs:Doc[],payments:Payment[]):Payment[] {
  const out=payments.filter(p=>p.status!=="cancelled");
  const ids=new Set(payments.map(p=>p.document_id));
  for (const d of docs) {
    const r=cashEntry(d);
    if (!r || r.bin || r.side!=="out" || !ready(r) || ids.has(d.id) || d.payments?.length) continue;
    out.push({id:"draft:"+d.id,company_id:d.company_id,due_date:effective(r),payee_id:null,payee_name:r.party,item:r.memo,amount:r.amount,
      kind:"spot",source:r.origin==="invoice"?"invoice":"manual",bank_account_id:r.bank||null,account_title:r.account||"未払金",
      cf_item:r.cf||null,status:r.settled?"paid":"pending",document_id:d.id,approved_at:null,created_at:d.created_at});
  }
  return out;
}
