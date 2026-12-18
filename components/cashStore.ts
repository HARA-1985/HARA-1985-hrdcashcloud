"use client";
import type {Ctx} from "./ctx";
import {sb} from "@/lib/supabase";
import {cashEntry,effective,label,ready,validEntry,type Entry} from "@/lib/cash-entry";
import {receivable} from "@/lib/receivables";
import type {BookRow} from "@/lib/cash-book";

export interface InputRow {entry:Entry;key?:string;file?:string;box?:string;path?:string;reason?:string}
async function digest(data:BufferSource) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data)),x=>x.toString(16).padStart(2,"0")).join("");
}
export const fileKey=async(file:File)=>"pdf|"+await digest(await file.arrayBuffer());
export async function documentId(cid:string,key:string) {
  const s=await digest(new TextEncoder().encode(cid+"|cash-v1|"+key));
  return [s.slice(0,8),s.slice(8,12),"4"+s.slice(13,16),"a"+s.slice(17,20),s.slice(20,32)].join("-");
}
function fields(entry:Entry,bin=false,sourceKey?:string) {
  if (!validEntry(entry)) throw Error("金額・日付・取引先を確認してください");
  const date=effective(entry);
  return {doc_type:"other",folder_month:date?date.slice(0,7)+"-01":null,account_title:entry.account || null,
    ocr:{cash:{...entry,version:crypto.randomUUID(),bin,sourceKey}}};
}
export async function createRows(ctx:Ctx,items:InputRow[]) {
  if (!ctx.canWrite) throw Error("編集権限がありません");
  const cid=ctx.company.id;
  const rows=await Promise.all(items.map(async x=>{
    const id=x.key ? await documentId(cid,x.key) : crypto.randomUUID();
    const v=fields(x.entry,false,x.key?id:undefined);
    return {...v,id,company_id:cid,file_name:(x.file || label(x.entry)+" "+x.entry.party).slice(0,240),uploaded_by:ctx.userId,
      source:x.box?"mf_box":"upload",mf_box_file_id:x.box||null,mf_box_status:x.box?"stored":"pending",temp_path:x.path||null,
      mime_type:x.path?"application/pdf":null,ocr:{...v.ocr,cashNative:true,reason:x.reason}};
  }));
  const result=new Set<string>();
  for (let i=0;i<rows.length;i+=100) {
    const {data,error}=await sb().from("documents").upsert(rows.slice(i,i+100),{onConflict:"id",ignoreDuplicates:true}).select("id");
    if (error) throw Error(error.code==="23505"?"取込済みの原本です。ごみ箱も確認してください":"保存に失敗しました。更新して取込状況をご確認ください");
    for (const row of data??[]) result.add(row.id);
  }
  return rows.map(r=>result.has(r.id));
}
// 完全削除はこの一覧で新規作成した未連携のごみ箱行に限定する。
export function purgeable(ctx:Ctx,row:BookRow) {
  const d=row.doc;
  return !!(ctx.isOwner && ctx.canWrite && row.bin && !row.payment && d && d.company_id===ctx.company.id
    && d.payments?.length===0 && (d.ocr as {cashNative?:boolean}|null)?.cashNative===true && cashEntry(d)?.bin);
}
export type Change="purge"|"edit"|"remove"|"restore"|"settle"|"reopen";
export async function changeRow(ctx:Ctx,row:BookRow,action:Change,entry:Entry=row.entry) {
  const cid=ctx.company.id;
  if (action==="purge") {
    const d=row.doc;
    if (!d || !purgeable(ctx,row)) throw Error("この行は完全削除できません");
    const {error,data}=await sb().from("documents").delete().eq("company_id",cid).eq("id",d.id).eq("doc_type","other")
      .eq("ocr->cash->>version",cashEntry(d)!.version).eq("ocr->cash->>bin","true").eq("ocr->>cashNative","true").select("id").maybeSingle();
    if (error || !data) throw Error("完全削除できません。ごみ箱を更新してください");
    if (d.temp_path?.startsWith(cid+"/") && /^[0-9a-f-]{36}-screen$/i.test(d.temp_path.slice(cid.length+1))) {
      const removed=await sb().storage.from("inbox").remove([d.temp_path]);
      if (removed.error) throw Error("予定は削除済みですが保管PDFを削除できません");
    }
    return;
  }
  if (!ctx.canWrite || row.locked || row.bin!==(action==="restore")) throw Error("この行は変更できません");
  const bin=action==="remove";
  const stale="他の画面で変更されました。一覧を更新してください";
  if (!bin && action!=="restore" && !validEntry(entry)) throw Error("日付・金額を確認してください");
  const p=row.payment;
  if (p) {
    if (p.company_id!==cid || !p.updated_at || p.mf_journal_id || p.mf_sync_status==="done" || p.mf_sync_status==="syncing") throw Error(stale);
    const fb=await sb().from("fb_exports").select("payment_ids").eq("company_id",cid).contains("payment_ids",[p.id]).limit(1);
    if (fb.error || fb.data?.length) throw Error("振込データの出力履歴を確認してください。出力済みの行は保護されます");
    if (action==="edit" && (!ready(entry) || entry.side!=="out")) throw Error("支払先・支払日・金額が必要です");
    const changed=entry.party!==p.payee_name;
    const patch=bin ? {status:"cancelled"} : action==="restore" || action==="reopen" ? {status:"pending"} :
      action==="settle" ? {status:"paid",due_date:effective(entry)} :
      {payee_name:entry.party,amount:entry.amount,due_date:effective(entry),item:entry.memo||null,
        cf_item:entry.cf||null,bank_account_id:entry.bank||null,
        ...(changed?{payee_id:ctx.payees.find(v=>v.name===entry.party)?.id??null}:{}),
        status:entry.settled?"paid":p.status==="auto_debit"?"auto_debit":"pending"};
    const {data,error}=await sb().from("payments").update(patch).eq("company_id",cid).eq("id",p.id)
      .eq("updated_at",p.updated_at).eq("status",p.status).is("mf_journal_id",null).in("mf_sync_status",["none","error"]).select("id").maybeSingle();
    if (error || !data) throw Error(error?"支払予定を変更できません":stale);
    return;
  }
  const d=row.doc;
  if (!d || d.company_id!==cid || d.payments?.length) throw Error(stale);
  const cash=cashEntry(d), prior=receivable(d);
  const patch=fields(entry,bin,cash?.sourceKey);
  const old={...(typeof d.ocr==="object" && d.ocr ? d.ocr : {})} as Record<string,unknown>;
  delete old.receivable;
  const query=sb().from("documents").update({...patch,ocr:{...old,...patch.ocr}})
    .eq("company_id",cid).eq("id",d.id).eq("doc_type",d.doc_type);
  if (cash) query.eq("ocr->cash->>version",cash.version);
  else if (prior) query.eq("ocr->receivable->>revision",prior.revision);
  else if (row.waiting) query.is("account_title",null);
  else throw Error(stale);
  const {data,error}=await query.select("id").maybeSingle();
  if (error || !data) throw Error(error?"予定を保存できません":stale);
}
