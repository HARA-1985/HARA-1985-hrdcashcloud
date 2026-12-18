import { authorize,json } from "@/lib/server";
import { reference } from "@/lib/mf-reference";
import { billFileFields, clues, suggest, type Suggestion } from "@/lib/posting";

export async function POST(req:Request) {
  const body=await req.json().catch(()=>null);
  const a=await authorize(req,body?.companyId);
  if ("error" in a) return json({error:a.error},a.status);
  if (!a.role || a.role==="viewer") return json({error:"権限がありません"},403);
  const ids=body.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length>75 || !ids.every(id=>typeof id==="string" && /^[0-9a-f-]{36}$/i.test(id))) return json({error:"請求書の指定が不正です"},400);
  const {data,error}=await a.admin.from("documents").select("id,ocr,mf_box_file_id,file_name,payments(payee_name,amount,status)").eq("company_id",body.companyId).eq("doc_type","invoice").in("id",ids);
  if (error || !data?.length) return json({error:"対象の請求書を確認できません"},404);
  const {ref,status}=await reference(a.admin,body.companyId);
  const suggestions:Record<string,Suggestion>={};
  for (const d of data) {
    const h=d.ocr?.clues;
    const file=billFileFields(d.file_name);
    const payment=d.payments?.find((p:{status:string})=>p.status!=="cancelled");
    const party=payment?.payee_name || (typeof d.ocr?.payee==="string" && d.ocr.payee.trim() ? d.ocr.payee : file.payee);
    const hints=Array.isArray(h) && h.length ? h.filter(x=>typeof x==="string") : clues(d.file_name);
    suggestions[d.id]=suggest(ref,party,d.mf_box_file_id,hints,false,{amount:payment?.amount || d.ocr?.amount || file.amount,issue:d.ocr?.issue || file.issue});
  }
  return json({ok:true,suggestions,status,accounts:a.role==="member" ? ref.reportNames ?? [] : ref.accounts});
}
