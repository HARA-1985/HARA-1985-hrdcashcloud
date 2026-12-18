import { randomUUID } from "node:crypto";
import { authorize, json } from "@/lib/server";
import { mfConfig, boxDownload, boxRequest, BoxInternalFile } from "@/lib/mf";
import { folderPathOf, isDocFile, listBoxFiles, type BoxFile } from "@/lib/box-list";
import { fromBoxMeta, fromText, pdfText } from "@/lib/extract";
import { cleanIncome, incomeDraft, issuedFile, issuedText, receivable } from "@/lib/receivables";
import { reference } from "@/lib/mf-reference";
import { suggest } from "@/lib/posting";
import type { Doc } from "@/lib/types";

const max = 20*1024*1024;
export async function POST(req:Request) {
  const b=await req.json().catch(()=>null);
  const a=await authorize(req,b?.companyId);
  if ("error" in a) return json({error:a.error},a.status);
  if (!a.role || a.role==="viewer") return json({error:"権限がありません"},403);
  const cid=b.companyId, fid=b.fileId;
  if (typeof fid!=="string" || !/^[a-f0-9-]{36}$/i.test(fid) || !["preview","create","edit","cancel","restore"].includes(b.action)) return json({error:"指定が不正です"},400);
  const {admin}=a;
  const [{data:co},{data:doc,error}]=await Promise.all([
    admin.from("companies").select("name").eq("id",cid).single(),
    admin.from("documents").select("*,payments(id)").eq("company_id",cid).eq("mf_box_file_id",fid).maybeSingle<Doc>(),
  ]);
  if (error || !co?.name) return json({error:"登録状況を確認できません"},503);
  const own=co.name;
  const prev=receivable(doc ?? undefined);
  const stale=()=>json({error:"登録済み、支払側で使用中、または他の画面で変更されました。更新してください"},409);
  if (doc && (!Array.isArray(doc.payments) || doc.payments.length)) return stale();
  const initial=b.action==="preview" || b.action==="create";
  if (initial ? doc && (doc.doc_type!=="invoice" || doc.account_title!==null)
      : !prev || b.revision!==prev.revision || prev.cancelled!==(b.action==="restore")) return stale();
  let file:BoxFile={file_id:fid,file_name:doc?.file_name};
  let name=doc?.file_name ?? "";
  const cfg=mfConfig();
  if (initial) {
    if (!doc) {
      if (!cfg) return json({error:"MF連携を確認してください"},409);
      try {
        const meta=await boxRequest(cfg,admin,cid,"/"+fid);
        if (!meta.ok) throw new Error();
        const j=await meta.json();
        file=j.file ?? j;
      } catch (e) {
        if (!(e instanceof BoxInternalFile) || !Number.isSafeInteger(b.page) || b.page<1 || b.page>1000000) return json({error:"Boxの情報を取得できません。再読み込みしてください"},409);
        const listed=await listBoxFiles(cfg,admin,cid,1,b.page).catch(()=>null);
        file=listed?.files.find(f=>f.file_id===fid) ?? {};
      }
      if (file.file_id!==fid || file.is_trashed===true || !isDocFile(file)) return json({error:"Box一覧に対象の原本がありません。更新してください"},409);
      name=String(file.file_name ?? "").replace(/[\x00-\x1f\x7f/\\]/g,"_").slice(0,240);
    }
    const screening=issuedFile(name,own,folderPathOf(file)??"",String(file.document_type_name ?? file.document_type ?? ""));
    if (screening.kind==="exclude") return json({error:screening.reason},422);
    if (b.action==="preview") {
      let text="";
      if (/\.pdf$/i.test(name) && Number(file.content_length || 0)<=max) {
        let bytes:Uint8Array | null=null;
        if (doc?.temp_path?.startsWith(cid+"/") && Number(doc.size_bytes || 0)<=max) {
          const {data}=await admin.storage.from("inbox").download(doc.temp_path);
          if (data && data.size<=max) bytes=new Uint8Array(await data.arrayBuffer());
        }
        if (!bytes && cfg) bytes=await boxDownload(cfg,admin,cid,fid,max).catch(()=>null);
        if (bytes && Buffer.from(bytes.slice(0,5)).toString()==="%PDF-") text=await pdfText(bytes);
      }
      const reason=issuedText(text,own);
      if (reason) return json({error:reason},422);
      const ocr=doc?.ocr as {amount?:number;issue?:string;invoiceNo?:string}|null;
      const data=fromBoxMeta(file);
      const parsed=fromText(text,[own]);
      const values=incomeDraft(name,own,text,{amount:data.amount ?? ocr?.amount,invoiceNo:parsed.invoiceNo ?? ocr?.invoiceNo,
        issue:parsed.issue ?? data.issue ?? ocr?.issue,due:parsed.due ?? data.due,customer:String(file.customer_name ?? file.client_name ?? "")});
      const {ref}=await reference(admin,cid);
      const account=suggest(ref,values.customer,fid,[],true,{amount:values.amount,issue:values.issue});
      return json({ok:true,name,values:{...values,account:account.account},reason:account.reason,
        accounts:ref.accounts.filter(x=>/売上|営業収益|役務収益/.test(x)),textRead:!!text.trim()});
    }
    if (b.confirmed!==true || b.name!==name) return json({error:"自社発行の請求書であることを確認してください"},400);
  }
  const today=new Date(Date.now()+9*36e5).toISOString().slice(0,10);
  const v=cleanIncome(b.action==="cancel" || b.action==="restore" ? prev : b.values,own,today);
  if (!v) return json({error:"請求先・金額・日付・売上科目を確認してください。入金実績は本日までの日付で指定します"},400);
  const r={...v,cancelled:b.action==="cancel",revision:randomUUID()};
  const changes={doc_type:"other",folder_month:v.due.slice(0,7)+"-01",account_title:"売掛金",
    ocr:{...(doc?.ocr && typeof doc.ocr==="object" ? doc.ocr : {}),receivable:r}};
  const docs=admin.from("documents");
  const update=doc ? docs.update(changes).eq("id",doc.id).eq("company_id",cid).eq("mf_box_file_id",fid) : null;
  const query=update ? prev ? update.eq("doc_type","other").eq("ocr->receivable->>revision",prev.revision)
    : update.eq("doc_type","invoice").is("account_title",null)
    : docs.insert({...changes,company_id:cid,file_name:name,mf_box_file_id:fid,mf_box_status:"stored",source:"mf_box",uploaded_by:a.user.id,
      size_bytes:Number(file.content_length)||null,mime_type:typeof file.mime_type==="string" ? file.mime_type : null});
  const saved=await query.select("id").maybeSingle();
  if (saved.error && saved.error.code!=="23505") return json({error:"入金予定を保存できませんでした"},500);
  if (!saved.data) return stale();
  await admin.from("audit_logs").insert({company_id:cid,actor:a.user.id,table_name:"documents",record_id:saved.data.id,
    action:doc?"update":"insert",detail:{event:"box_receivable",action:b.action}});
  return json({ok:true,id:saved.data.id});
}
