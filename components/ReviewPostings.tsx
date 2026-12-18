"use client";
import {useState} from "react";
import type {Ctx} from "./ctx";
import {AccountOptions, PostingFields, usePostings} from "./PostingFields";
import {sb} from "@/lib/supabase";
import {yen} from "@/lib/format";
import {billFileFields, cleanPosting, type LedgerRow, type Posting} from "@/lib/posting";
import {validDate} from "@/lib/receivables";

export default function ReviewPostings({ctx,items,close}:{ctx:Ctx;items:LedgerRow[];close:()=>void}) {
  const docs=new Map(ctx.docs.map(d=>[d.id,d]));
  const rows=[...new Map(items.map(x=>[x.docId,x])).values()];
  const refs=usePostings(ctx.company.id,rows.map(x=>x.docId));
  const [edits,setEdits]=useState<Record<string,Posting>>({});
  const [picked,setPicked]=useState<Set<string>>(new Set());
  const [busy,setBusy]=useState(false);
  const [q,setQ]=useState("");
  const [onlyUnknown,setOnlyUnknown]=useState(false);
  const all=rows.map(row=>{
    const id=row.docId;
    const doc=docs.get(id)!;
    const s=refs.suggestions[id];
    const issue=(doc.ocr as {issue?:string}|null)?.issue;
    const date=(validDate(issue) ? issue : billFileFields(doc.file_name).issue) || row.cashDate;
    const entry=edits[id] ?? {account:s?.account || "",pl:s?.pl || "",date,cf:row.cf};
    return {id,row,doc,entry,ready:cleanPosting(entry),reason:edits[id]?"手動で設定":s?.reason ?? "照合中…"};
  });
  const visible=all.filter(x=>(!onlyUnknown || !x.ready) && (x.row.party+" "+x.doc.file_name+" "+x.entry.account).toLowerCase().includes(q.trim().toLowerCase()));
  const selection=visible.filter(x=>picked.has(x.id) && x.ready);
  const available=visible.filter(x=>x.ready && !x.reason.includes("要確認"));
  async function save() {
    if (!ctx.canWrite || busy || !selection.length || !window.confirm("選択した"+selection.length+"件の計上日・勘定科目・損益予算区分を保存しますか？")) return;
    setBusy(true);
    let count=0;
    try {
      for (const {doc,id,entry} of selection) {
        const ocr=doc.ocr && typeof doc.ocr==="object" ? doc.ocr : {};
        // 他画面で確定した科目や発行請求書を上書きしない。
        const {data,error}=await sb().from("documents").update({ocr:{...ocr,posting:{...entry,account:entry.account.trim()}}})
          .eq("id",id).eq("company_id",ctx.company.id).eq("doc_type","invoice").is("ocr->posting",null).select("id").maybeSingle();
        if (!error && data) count++;
      }
    } finally {
      await ctx.reload();setBusy(false);setPicked(new Set());
      ctx.toast(count+"件を保存しました"+(count!==selection.length?"。保存できなかった書類を確認してください":""),count!==selection.length);
      if (count===selection.length) close();
    }
  }
  return <section className="card pad stack" style={{gap:12}}>
    <div className="row wrap" style={{gap:8}}>
      <h2 className="h2 grow">未分類の請求書を再照合</h2>
      <button className="btn btn-sm" disabled={busy} onClick={close}>閉じる</button>
    </div>
    <span className="muted" style={{fontSize:13}}>{refs.syncing?"MF会計を参照中…":refs.status}　候補 {all.filter(x=>x.ready).length}件 ／ 全{all.length}件</span>
    <span style={{fontSize:13}}>計上日は請求日、ファイル名の日付、支払日の順に仮入力します。選択した行の科目と損益予算区分を保存します。支払日・支出予算・承認状態は変わりません。</span>
    <AccountOptions accounts={refs.accounts}/>
    <div className="row wrap" style={{gap:8}}>
      <input className="inp grow" style={{width:220}} value={q} placeholder="取引先・科目・ファイル名で検索" onChange={e=>setQ(e.target.value)}/>
      <label><input type="checkbox" checked={onlyUnknown} onChange={e=>setOnlyUnknown(e.target.checked)}/> 入力待ちのみ</label>
      <button disabled={busy || refs.syncing || !available.length} className="btn btn-sm" onClick={()=>setPicked(new Set(available.map(x=>x.id)))}>表示中の確定可能な行を選択（{available.length}件）</button>
      <button className="btn btn-sm" disabled={busy} onClick={()=>setPicked(new Set())}>選択解除</button>
    </div>
    <div className="stack" style={{gap:10,maxHeight:"54vh",overflowY:"auto"}}>
      {visible.map(x=><fieldset key={x.id} disabled={busy} className="stack" style={{gap:10,border:"1px solid #e5e3df",borderRadius:10,padding:12,minWidth:0}}>
        <div className="row wrap" style={{gap:8}}>
          <label className="grow" style={{fontWeight:600,fontSize:14}}><input type="checkbox" disabled={!x.ready} checked={x.ready && picked.has(x.id)} onChange={e=>{const n=new Set(picked);if(e.target.checked)n.add(x.id);else n.delete(x.id);setPicked(n);}}/> {x.row.party}　{yen(x.row.amount)}</label>
          <span className="muted" style={{fontSize:12}}>{x.reason}</span>
          <button className="btn btn-sm" onClick={()=>ctx.openDoc(x.id)}>原本</button>
        </div>
        <span style={{fontSize:12,overflowWrap:"anywhere"}}>{x.doc.file_name}</span>
        <div className="grid-auto" style={{gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10}}>
          <PostingFields lockedCash entry={x.entry} change={v=>setEdits(cur=>({...cur,[x.id]:v}))}/>
        </div>
      </fieldset>)}
    </div>
    <button className="btn btn-primary" disabled={busy || !selection.length || refs.syncing} onClick={save}>{busy?"保存中…":"選択した"+selection.length+"件の科目を保存"}</button>
  </section>;
}
