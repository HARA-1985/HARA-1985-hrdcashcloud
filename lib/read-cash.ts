import "server-only";
import {eligible,screenName,screenText,normalizeCompany,needsOriginal} from "./billing-document";
import {issuedFile,issuedText,incomeDraft} from "./receivables";
import {invoiceEntry} from "./cash-book";
import {blank,type Entry} from "./cash-entry";
import {fromText,fromBoxMeta} from "./extract";
import {clues,suggest,type Reference} from "./posting";
import {parseBoxName} from "./boxname";

export function readInvoice(name:string,own:string,text:string,file:Record<string,unknown>,folder:string,ref:Reference) {
  const fid=typeof file.file_id==="string"?file.file_id:null;
  const issued=issuedFile(name,own,folder,String(file.document_type_name??file.document_type??""));
  const base=screenName(name,[own],folder);
  const bill=screenText(text,base,[own]);
  const article=text.normalize("NFKC").replace(/\s/g,"").slice(0,1400);
  const invoiceTitle=/請求書(?!発行事業者)|請求金額|invoice/i.test(article);
  const co=normalizeCompany(own);
  const header=normalizeCompany(article);
  const ownIssuer=co && header.includes(co) && (header.includes("御中") || /発行元|請求元/.test(header));
  const received=co && (header.includes(co+"御中") || header.includes(co+"様"));
  const sales=issued.kind==="candidate" || !!(invoiceTitle && ownIssuer && !received && (issued.kind!=="exclude" || needsOriginal(base)));
  const hints=fromBoxMeta(file),pdf=fromText(text,[own]);
  let entry:Entry;
  if (sales) {
    const rejection=issuedText(text,own);
    if (rejection) throw Error(rejection);
    const v=incomeDraft(name,own,text,{amount:hints.amount||pdf.amount,invoiceNo:pdf.invoiceNo,due:pdf.due||hints.due,issue:pdf.issue||hints.issue,
      customer:String(file.customer_name??file.client_name??"")});
    entry={...blank("in","invoice"),party:v.customer,date:v.due,amount:v.amount,issue:v.issue,number:v.number,pl:"sales"};
  } else {
    if (!eligible(bill)) throw Error(bill.reason);
    const upload=new Date(String(file.uploaded_at??""));
    const parsed=parseBoxName({boxId:fid??"",fileName:name,folder},upload.getUTCFullYear());
    entry=invoiceEntry(name,{...pdf,...hints});
    if (fid && !parsed.skip && parsed.due && Number.isFinite(upload.getTime())) {
      const delta=Number(parsed.due.slice(5,7))-upload.getUTCMonth()-1;
      entry.date ||= String(upload.getUTCFullYear()+(delta< -6?1:delta>6?-1:0))+parsed.due.slice(4);
      entry.amount ||= parsed.amount??0;entry.party=hints.payee||pdf.payee||parsed.payee||entry.party;
    }
    if (normalizeCompany(entry.party)===co) entry.party="";
  }
  const a=suggest(ref,entry.party,fid,clues(text||name),sales,{amount:entry.amount,issue:entry.issue});
  entry.account=a.account;entry.pl=a.pl;entry.cf=a.cf;
  if (entry.date && entry.issue>entry.date) entry.issue="";
  return {entry,reason:a.reason,method:text.trim()?"PDF本文":fid?"Box情報・ファイル名":"ファイル名"};
}
