import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { mfApi, mfConfig, pickArray } from "./mf";
import { mfReference } from "./posting";
import type { ReportRow } from "./pl";

async function read(admin:SupabaseClient,cid:string) {
  const cfg=mfConfig();
  const names:string[]=[];
  function walk(rows:ReportRow[]) {
    for (const r of rows) {
      if (r.type==="account" && r.name) names.push(r.name);
      if (Array.isArray(r.rows)) walk(r.rows);
    }
  }
  const {data}=await admin.from("mf_reports").select("payload").eq("company_id",cid).eq("report_type","transition_pl").order("period_start",{ascending:false}).limit(2);
  for (const r of data ?? []) if (Array.isArray(r.payload?.rows)) walk(r.payload.rows);
  const accounts:Record<string,unknown>[]=[];
  const journals:Record<string,unknown>[]=[];
  const day=(days:number)=>new Date(Date.now()+9*36e5-days*864e5).toISOString().slice(0,10);
  let status="仕訳未取得";
  if (cfg) {
    const get=(url:string)=>mfApi<{pagination?:{next_page?:number}}>(cfg,admin,cid,url,{signal:AbortSignal.timeout(9000)});
    try {
      const a=await get("/accounts");
      accounts.push(...pickArray(a,["accounts","data"]));
    } catch { /* 推移表にある勘定科目で照合する */ }
    try {
      // 古い年度からの先頭ページに偏らないよう、直近の月から参照する。
      const ids=new Set<string>();
      for (let i=0;i<6;i++) {
        let page=1;
        for (let j=0;j<3;j++) {
          const raw=await get("/journals?start_date="+day(30*i+29)+"&end_date="+day(30*i)+"&per_page=100&page="+page);
          const rows=pickArray(raw,["journals","data"]);
          const fresh=rows.filter(r=>!r.id || !ids.has(String(r.id)));
          if (!fresh.length) break;
          journals.push(...fresh);
          fresh.forEach(r=>{if (r.id) ids.add(String(r.id));});
          const next=raw.pagination && "next_page" in raw.pagination ? Number(raw.pagination.next_page) : rows.length>=100 ? page+1 : 0;
          if (!Number.isSafeInteger(next) || next<=page) break;
          page=next;
        }
      }
      status="仕訳 " + journals.length + "件";
    } catch { status=journals.length ? "仕訳 " + journals.length + "件（一部）" : "仕訳を取得できません。連携権限をご確認ください"; }
  }
  const ref=mfReference(accounts,journals,names);
  return {ref:{...ref,reportNames:[...new Set(names)]},status:"MF会計　科目 " + ref.accounts.length + "件 ・ " + status};
}
// 短時間の一括登録で同じ仕訳を繰り返し取得しない。仕訳の摘要や取引先はサーバー外に返さない。
const cache=new Map<string,{until:number;promise:ReturnType<typeof read>}>();
export function reference(admin:SupabaseClient,cid:string) {
  const now=Date.now();
  for (const [id,entry] of cache) if (entry.until<=now) cache.delete(id);
  const previous=cache.get(cid);
  if (previous) return previous.promise;
  const promise=read(admin,cid).catch(()=>({ref:{accounts:[],history:[],reportNames:[]},status:"MF会計を参照できません"}));
  cache.set(cid,{until:now+180000,promise});
  return promise;
}
