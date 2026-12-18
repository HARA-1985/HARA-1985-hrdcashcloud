"use client";
import { useEffect, useState } from "react";
import type { Ctx } from "../ctx";
import { authedPost } from "@/lib/authed";
import { sum, yen } from "@/lib/format";
import { cleanIncome, issuedFile, receivable, type Income, type Issued } from "@/lib/receivables";
import { unlinkedInvoice } from "@/lib/pending";

type FileRow={id:string;name:string;page?:number;folder:string;issued:Issued;imported:boolean};
type Draft={file:FileRow;values:Income;revision?:string;note:string;accounts:string[]};
const api="/api/mf/box/receivables";
export default function Receivables({ctx,register=false}:{ctx:Ctx;register?:boolean}) {
  const companyId=ctx.company.id;
  const today=new Date(Date.now()+9*36e5).toISOString().slice(0,10);
  const [open,setOpen]=useState(register);
  const [files,setFiles]=useState<FileRow[]>([]);
  const [next,setNext]=useState<number|null>(null);
  const [loaded,setLoaded]=useState(false);
  const [busy,setBusy]=useState("");
  const [error,setError]=useState("");
  const [review,setReview]=useState(false);
  const [q,setQ]=useState("");
  const [draft,setDraft]=useState<Draft|null>(null);
  const [confirmed,setConfirmed]=useState(false);
  const [status,setStatus]=useState("未入金");
  const [month,setMonth]=useState("");
  const linked=ctx.docs.filter(d=>d.company_id===companyId && d.mf_box_file_id);
  const existing=new Map(linked.map(d=>[d.mf_box_file_id,d]));
  const rows=linked.flatMap(d=>{
    const r=receivable(d);
    return r ? [{...r,doc:d,file:{id:d.mf_box_file_id!,name:d.file_name,imported:true,folder:"",issued:issuedFile(d.file_name,ctx.company.name)}}] : [];
  }).sort((a,b)=>a.due.localeCompare(b.due));
  const pending=rows.filter(r=>!r.cancelled && !r.received);
  const filtered=rows.filter(r=>(r.cancelled ? "取消" : r.received ? "入金済" : "未入金")===status && (r.received||r.due).startsWith(month)
    && [r.customer,r.number,r.doc.file_name].join(" ").toLowerCase().includes(ctx.q.toLowerCase()));
  const pool=new Map<string,FileRow>();
  for (const d of linked) if (unlinkedInvoice(d) && d.account_title===null)
    pool.set(d.mf_box_file_id!,{id:d.mf_box_file_id!,name:d.file_name,imported:true,folder:"",issued:issuedFile(d.file_name,ctx.company.name)});
  for (const f of files) if (!existing.has(f.id) && !f.imported) pool.set(f.id,f);
  const choices=[...pool.values()].filter(f=>f.issued.kind!=="exclude" && (f.name+" "+f.folder).toLowerCase().includes(q.trim().toLowerCase()));
  const candidates=choices.filter(f=>f.issued.kind==="candidate");
  const shown=review ? choices.filter(f=>f.issued.kind==="review") : candidates;
  const post=(payload:object)=>authedPost<{name:string;values:Income;reason:string;accounts:string[];textRead:boolean}>(api,{companyId,...payload});
  const connected=ctx.mf?.status==="connected";
  async function load(page=1) {
    setBusy("Box一覧を取得中…");setError("");
    try {
      const r=await authedPost<{items:FileRow[];nextPage:number|null}>("/api/mf/box/folder",{companyId,page});
      if (!r.ok || !Array.isArray(r.items)) throw Error(r.error || "一覧を取得できません");
      setFiles(prev=>page===1 ? r.items : [...prev,...r.items]);setNext(r.nextPage);setLoaded(true);
    } catch(e) {setError((e as Error).message);}
    finally {setBusy("");}
  }
  useEffect(()=>{ if (register && connected && ctx.canWrite) void load(); },[companyId,register,connected,ctx.canWrite]);
  async function preview(file:FileRow) {
    setBusy("原本とMF会計を確認中…");setError("");setConfirmed(false);
    try {
      const r=await post({action:"preview",fileId:file.id,page:file.page});
      if (!r.ok) throw Error(r.error || "確認に失敗しました");
      setDraft({file:{...file,name:r.name},values:r.values,accounts:r.accounts,note:(r.textRead ? "PDF本文を読み取りました。" : "本文を取得できないためBoxの情報とファイル名を使用しています。") + r.reason});
    } catch(e) {setError((e as Error).message);}
    finally {setBusy("");}
  }
  async function save(d:Draft,action:string) {
    if (busy || !ctx.canWrite) return;
    if (action==="cancel" && !window.confirm("入金予定を取り消しますか？ 原本は残ります。")) return;
    setBusy("保存中…");setError("");
    try {
      const r=await post({action,values:d.values,revision:d.revision,fileId:d.file.id,name:d.file.name,page:d.file.page,confirmed});
      if (!r.ok) throw Error(r.error || "保存できませんでした");
      await ctx.reload();
      setStatus(action==="cancel" ? "取消" : d.values.received ? "入金済" : "未入金");setMonth("");setDraft(null);setOpen(false);
      ctx.toast(action==="cancel" ? "入金予定を取り消しました" : "入金予定を保存しました");
    } catch(e) {setError((e as Error).message);}
    finally {setBusy("");}
  }
  const edit=(patch:Partial<Income>)=>setDraft(d=>d && {...d,values:{...d.values,...patch}});
  const v=draft?.values;
  const original=(f:FileRow)=><a className="btn btn-sm" target="_blank" rel="noopener noreferrer" href={"https://box.moneyforward.com/files/"+encodeURIComponent(f.id)}>Box原本</a>;
  const duplicate=v?.number && rows.some(r=>!r.cancelled && r.file.id!==draft?.file.id && r.number===v.number.trim() && r.customer===v.customer.trim());
  return <div className="stack" style={{gap:16}}>
    <section className="card pad row wrap" style={{gap:16}}>
      <div className="grow stack" style={{gap:4}}><span className="lbl">未入金　{pending.length}件</span>
        <strong className="num" style={{fontSize:24,color:"#1C6A3E"}}>{yen(sum(pending,r=>r.amount))}</strong></div>
      <span className="chip st-wait">期日超過 {pending.filter(r=>r.due<today).length}件</span>
      {ctx.canWrite && !draft && <button className="btn btn-primary" disabled={!!busy} onClick={()=>{setOpen(!open);if (!open && !loaded && connected) void load();}}>{open ? "候補を閉じる" : "クラウドBoxから入金予定を作成"}</button>}
      {register && <button className="btn" onClick={()=>ctx.go("receivables")}>入金予定一覧</button>}
    </section>
    {busy && <div role="status" className="muted">{busy}</div>}
    {error && <div role="alert" className="card pad" style={{color:"#9B1C1C"}}>{error}</div>}
    {open && !draft && ctx.canWrite && <section className="card pad stack" style={{gap:14}}>
      <div className="row wrap" style={{gap:10}}><h2 className="h2 grow">クラウドBox・自社発行の請求書</h2>
        {connected ? <button className="btn btn-sm" disabled={!!busy} onClick={()=>load()}>一覧を更新</button> : <button className="btn btn-sm" onClick={()=>ctx.go("settings")}>MF連携を確認</button>}</div>
      <span className="muted" style={{fontSize:13}}>取込済みで支払未登録の書類も選べます。原本で発行元と請求先を確認してから登録してください。</span>
      <div className="row wrap" style={{gap:8}}>
        <button className={"pill"+(!review?" is-on":"")} aria-pressed={!review} onClick={()=>setReview(false)}>発行候補 {candidates.length}件</button>
        <button className={"pill"+(review?" is-on":"")} aria-pressed={review} onClick={()=>setReview(true)}>発行元を要確認 {choices.length-candidates.length}件</button>
        <input className="inp grow" style={{width:200}} placeholder="ファイル名・フォルダで検索" value={q} onChange={e=>setQ(e.target.value)}/>
      </div>
      <div style={{maxHeight:370,overflow:"auto"}}>
        {shown.map(f=><div className="list-row wrap" key={f.id} style={{fontSize:13,gap:8}}>
          <div className="grow stack" style={{minWidth:140,flexBasis:240,gap:4,overflowWrap:"anywhere"}}><strong>{f.name}</strong>
            <span className="muted">{f.imported?"取込済み・":""}{f.issued.reason}　{f.folder}</span></div>
          {original(f)}<button className="btn btn-sm" disabled={!!busy} onClick={()=>preview(f)}>読み取って確認</button>
        </div>)}
        {!busy && !shown.length && <div className="empty">該当する請求書はありません</div>}
      </div>
      {next && <button className="btn" disabled={!!busy} onClick={()=>load(next)}>続きを読み込む</button>}
    </section>}
    {draft && v && ctx.canWrite && <section className="card pad stack" style={{gap:14}}>
      <div className="row wrap" style={{gap:8}}><h2 className="h2 grow">入金予定の確認</h2>{original(draft.file)}</div>
      <strong style={{overflowWrap:"anywhere"}}>{draft.file.name}</strong>
      <span className="muted" style={{fontSize:13}}>{draft.note}　発行日が空欄の場合は、売掛金残高に含まれるものとして見込みを計算します。</span>
      <div className="grid-auto" style={{gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:12}}>
        <label className="field"><span>請求先</span><input className="inp" value={v.customer} onChange={e=>edit({customer:e.target.value})}/></label>
        <label className="field"><span>入金額（税込・円）</span><input className="inp" inputMode="numeric" value={v.amount||""} onChange={e=>{const n=e.target.value.normalize("NFKC").replace(/,/g,"");if (/^\d*$/.test(n)) edit({amount:Number(n)});}}/></label>
        <label className="field"><span>入金予定日</span><input className="inp" type="date" value={v.due} onChange={e=>edit({due:e.target.value})}/></label>
        <label className="field"><span>請求書番号</span><input className="inp" value={v.number} onChange={e=>edit({number:e.target.value})}/></label>
        <label className="field"><span>発行日（計上日）</span><input className="inp" type="date" value={v.issue} onChange={e=>edit({issue:e.target.value})}/></label>
        <label className="field"><span>勘定科目 ／ 売上高予算</span><input className="inp" list="sales-accounts" value={v.account} onChange={e=>edit({account:e.target.value})}/></label>
        <datalist id="sales-accounts">{draft.accounts.map(a=><option key={a}>{a}</option>)}</datalist>
        <label className="field"><span>入金済の場合のみ実入金日</span><input className="inp" type="date" max={today} value={v.received} onChange={e=>edit({received:e.target.value})}/></label>
      </div>
      {duplicate && <strong role="alert">同じ請求先・請求書番号が登録済みです。入金予定をご確認ください。</strong>}
      {!draft.revision && <label className="row" style={{gap:8}}><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>{ctx.company.name}が発行した請求書で、請求先・金額・入金予定日を確認しました</label>}
      <div className="row wrap" style={{gap:10}}>
        <button className="btn btn-primary" disabled={!!busy || !!duplicate || (!draft.revision && !confirmed) || !cleanIncome(v,ctx.company.name,today)} onClick={()=>save(draft,draft.revision?"edit":"create")}>{draft.revision?"変更を保存":"入金予定に登録"}</button>
        <button className="btn" disabled={!!busy} onClick={()=>{setDraft(null);setError("");}}>戻る</button>
      </div>
    </section>}
    {!draft && <section className="card pad stack" style={{gap:12}}>
      <div className="row wrap" style={{gap:8}}><h2 className="h2 grow">入金予定</h2>{["未入金","入金済","取消"].map(s=><button key={s} aria-pressed={status===s} className={"pill"+(status===s?" is-on":"")} onClick={()=>setStatus(s)}>{s}</button>)}
        <input className="inp" type="month" aria-label="入金月" style={{width:160}} value={month} onChange={e=>setMonth(e.target.value)}/>
        {month && <button className="btn btn-sm" onClick={()=>setMonth("")}>全期間</button>}
        <strong className="num">{filtered.length}件　{yen(sum(filtered,r=>r.amount))}</strong></div>
      {!filtered.length ? <div className="empty">{status}の請求書はありません</div> : <div className="scroll-x"><table className="tbl">
        <thead><tr><th>予定日</th><th>請求先・番号</th><th>勘定科目</th><th className="r">金額</th><th>入金日</th><th>原本・操作</th></tr></thead>
        <tbody>{filtered.map(r=>{
          const d={file:r.file,values:r,revision:r.revision,note:"",accounts:["売上高",r.account].filter((a,i,arr)=>arr.indexOf(a)===i)};
          return <tr key={r.doc.id}><td className="nw" style={{color:!r.cancelled && !r.received && r.due<today?"#9B1C1C":undefined}}>{r.due}</td><td>{r.customer} {r.number}</td>
            <td>{r.account}</td><td className="r num">{yen(r.amount)}</td><td>{r.received||"—"}</td>
            <td><div className="row" style={{gap:6}}><button className="btn btn-sm" onClick={()=>ctx.openDoc(r.doc.id)}>原本</button>
            {ctx.canWrite && (r.cancelled ? <button className="btn btn-sm" disabled={!!busy} onClick={()=>save(d,"restore")}>復元</button> : <>
              <button className="btn btn-sm" disabled={!!busy} onClick={()=>{setDraft(d);setOpen(false);setError("");}}>編集・入金確認</button>
              <button className="btn btn-sm" disabled={!!busy} onClick={()=>save(d,"cancel")}>取消</button></>)}</div></td></tr>;
        })}</tbody></table></div>}
    </section>}
  </div>;
}
