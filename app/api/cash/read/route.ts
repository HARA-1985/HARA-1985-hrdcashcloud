import {authorize,json} from "@/lib/server";
import {boxRequest,boxDownload,BoxInternalFile,mfConfig,mfApi,pickArray} from "@/lib/mf";
import {listBoxFiles,folderPathOf,isDocFile,type BoxFile} from "@/lib/box-list";
import {reference} from "@/lib/mf-reference";
import {pdfText} from "@/lib/extract";
import {readInvoice} from "@/lib/read-cash";
import {bankEntries} from "@/lib/statement";
import {eligible, screenName, needsOriginal} from "@/lib/billing-document";
import {issuedFile} from "@/lib/receivables";
export const maxDuration=60;
const id=(v:unknown):v is string=>typeof v==="string" && /^[0-9a-f-]{36}$/i.test(v);
const max=20*1024*1024;

export async function POST(req:Request) {
  const b=await req.json().catch(()=>null);
  const a=await authorize(req,b?.companyId);
  if ("error" in a) return json({error:a.error},a.status);
  if (!a.role || a.role==="viewer") return json({error:"権限がありません"},403);
  const {admin}=a, cid=b.companyId, cfg=mfConfig();
  if (b.month!==undefined) {
    if (!cfg || typeof b.month!=="string" || !/^20\d\d-(0[1-9]|1[0-2])$/.test(b.month)) return json({error:"対象月とMF連携をご確認ください"},400);
    try {
      const until=new Date(Date.UTC(+b.month.slice(0,4),+b.month.slice(5),0)).toISOString().slice(0,10);
      const accounts=pickArray(await mfApi(cfg,admin,cid,"/accounts"),["accounts","data"]);
      const journals=new Map<string,Record<string,unknown>>();
      let page=1,more=false;
      for (let i=0;i<15;i++) {
        const r=await mfApi<{pagination?:{next_page?:number}}>(cfg,admin,cid,"/journals?start_date="+b.month+"-01&end_date="+until+"&per_page=100&page="+page);
        const rows=pickArray(r,["journals","data"]);
        const prior=journals.size;
        for (const j of rows) if (j.id && String(j.transaction_date).startsWith(b.month)) journals.set(String(j.id),j);
        const next=r.pagination && "next_page" in r.pagination?Number(r.pagination.next_page):rows.length>=100?page+1:0;
        more=Number.isSafeInteger(next) && next>page;
        if (!more || journals.size===prior) break;
        page=next;
      }
      return json({items:bankEntries([...journals.values()],accounts),more});
    } catch {return json({error:"MF会計の仕訳を取得できません。権限を確認するか明細ファイルを選んでください"},502);}
  }
  const {data:company}=await admin.from("companies").select("name").eq("id",cid).single();
  if (!company?.name) return json({error:"会社を確認できません"},400);
  const own=company.name;
  const input=Array.isArray(b.files)?b.files:[];
  if (!input.length || input.length>10) return json({error:"1回に10件まで指定してください"},400);
  const pages=new Map<number,BoxFile[]>(),items=[];
  for (const x of input) {
    try {
      let file:BoxFile={},name="",bytes:Uint8Array|null=null,folder="";
      if (id(x?.fileId) && cfg) {
        const fid=x.fileId;
        if (!Number.isSafeInteger(x.page) || x.page<1 || x.page>1000000) throw Error("Box一覧を更新してください");
        if (!pages.has(x.page)) pages.set(x.page,(await listBoxFiles(cfg,admin,cid,1,x.page)).files);
        const listed=pages.get(x.page)?.find(d=>d.file_id===fid);
        if (!listed || listed.is_trashed===true || !isDocFile(listed)) throw Error("Box原本が見つかりません");
        file=listed;
        name=String(file.file_name||"").replace(/[\x00-\x1f\x7f/\\]/g,"_").slice(0,240);
        folder=folderPathOf(file)??"";
        if (!eligible(screenName(name,[own],folder)) && issuedFile(name,own,folder).kind!=="candidate") throw Error("請求書・支払データ以外です");
        try {
          const res=await boxRequest(cfg,admin,cid,"/"+fid);
          if (res.ok) {
            const j=await res.json(),meta=j.file??j;
            if (meta.file_id!==fid || meta.is_trashed || meta.file_name!==listed.file_name) throw Error("Boxの書類が変わりました");
            file={...file,...meta};
          }
        } catch(e) {if (!(e instanceof BoxInternalFile)) throw e;}
        if (/\.pdf$/i.test(name) && Number(file.content_length||0)<=max)
          bytes=await boxDownload(cfg,admin,cid,fid,max).catch(()=>null);
      } else if (id(x?.uploadId) && typeof x.name==="string") {
        name=x.name.slice(0,240);
        const s=screenName(name,[own]);
        if (!eligible(s) && !needsOriginal(s) && issuedFile(name,own).kind!=="candidate") throw Error(s.reason);
        const dl=await admin.storage.from("inbox").download(cid+"/"+x.uploadId+"-screen");
        if (!dl.data || dl.data.size>max) throw Error("PDFを取得できません");
        bytes=new Uint8Array(await dl.data.arrayBuffer());
        if (Buffer.from(bytes.slice(0,5)).toString()!=="%PDF-") throw Error("PDFを選んでください");
      } else throw Error("原本の指定を確認してください");
      const text=bytes ? await pdfText(bytes) : "";
      const {ref}=await reference(admin,cid);
      items.push({...readInvoice(name,own,text,file,folder,ref),file:name});
    } catch(e) {items.push({error:e instanceof Error && e.message.length<85?e.message:"読取に失敗しました。Boxの一覧を更新してください"});}
  }
  return json({items});
}
