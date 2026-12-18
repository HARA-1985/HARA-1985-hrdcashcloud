"use client";
import { useEffect, useState } from "react";
import { authedPost } from "@/lib/authed";
import { categories, commonAccounts, plOptions, type Posting, type Suggestion } from "@/lib/posting";
import { CF_ITEMS } from "@/lib/view";

type Result={accounts:string[];status:string;suggestions:Record<string,Suggestion>};
export function usePostings(companyId:string,ids:string[]) {
  const [data,setData]=useState<Result>({accounts:[],status:"",suggestions:{}});
  const [syncing,setSyncing]=useState(false);
  const missing=[...new Set(ids.filter(id=>!data.suggestions[id]))].sort().join(",");
  useEffect(()=>{
    if (!missing) {setSyncing(false);return;}
    let active=true;
    setSyncing(true);
    (async()=>{
      const batch=missing.split(",").slice(0,75);
      const r=await authedPost<Result>("/api/mf/postings",{companyId,ids:batch}).catch(()=>null);
      if (!active) return;
      const empty={account:"",pl:"",cf:"",reason:"要確認"};
      setData(d=>({accounts:r?.accounts ?? d.accounts,status:r?.status || r?.error || "MFを参照できません",
        suggestions:{...d.suggestions,...Object.fromEntries(batch.map(id=>[id,r?.suggestions?.[id] ?? empty]))}}));
    })();
    return ()=>{active=false;};
  },[companyId,missing]);
  return {...data,syncing:syncing || !!missing};
}
export function AccountOptions({accounts}:{accounts:string[]}) {
  return <datalist id="posting-accounts">{(accounts.length ? accounts : commonAccounts).map(a=><option key={a} value={a}/>)}</datalist>;
}
export function PostingFields({entry,change,lockedCash=false}:{entry:Posting;lockedCash?:boolean;change:(p:Posting)=>void}) {
  return <>
    <label className="field"><span>計上日</span><input className="inp" type="date" value={entry.date} onChange={e=>change({...entry,date:e.target.value})}/></label>
    <label className="field"><span>勘定科目</span><input className="inp" placeholder="科目を選択・入力" list="posting-accounts" value={entry.account}
      onChange={e=>change({...entry,account:e.target.value,...categories(e.target.value),...(lockedCash?{cf:entry.cf}:{})})}/></label>
    <label className="field"><span>損益予算</span><select className="inp" value={entry.pl} onChange={e=>change({...entry,pl:e.target.value})}>
      <option value="">要確認</option>{plOptions.map(([k,n])=><option key={k} value={k}>{n}</option>)}<option value="off">損益対象外</option></select></label>
    {!lockedCash && <label className="field"><span>支出予算（支払月）</span><select className="inp" value={entry.cf} onChange={e=>change({...entry,cf:e.target.value})}>
      <option value="">要確認</option>{CF_ITEMS.map(k=><option key={k}>{k}</option>)}</select></label>}
  </>;
}
