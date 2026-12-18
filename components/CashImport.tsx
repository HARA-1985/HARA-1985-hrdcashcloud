"use client";
import {useState} from "react";
import {authedPost} from "@/lib/authed";
import {sb} from "@/lib/supabase";
import {yen,sum} from "@/lib/format";
import {eligible,type Screening} from "@/lib/billing-document";
import {unlinkedInvoice} from "@/lib/pending";
import {effective,rowKey,todayJp,type Entry,type Side} from "@/lib/cash-entry";
import type {BookRow} from "@/lib/cash-book";
import {parseStatement,type SourceRow} from "@/lib/statement";
import {readTables,type Sheet} from "@/lib/budget-file";
import type {Ctx} from "./ctx";
import {createRows,changeRow,fileKey,documentId,type InputRow} from "./cashStore";

export type ImportMode="invoice"|"bank"|"payroll";
type Box={id:string;page:number;name:string;folder:string;imported:boolean;screening:Screening;issued:{kind:string}};
type Result={entry:Entry;file:string;reason:string;error?:string;method:string};
type Choice=SourceRow & {duplicate:boolean;conflict:boolean};
const api="/api/cash/read";
const sideName=(side:Side)=>side==="in"?"入金":"支払";
export function CashImport({ctx,rows,initial,close,finish,addSalary}:{ctx:Ctx;rows:BookRow[];initial:ImportMode;close:()=>void;finish:(side:Side,msg:string)=>Promise<void>;addSalary:()=>void}) {
  const companyId=ctx.company.id;
  const [busy,setBusy]=useState("");
  const [msg,setMsg]=useState("");
  const [box,setBox]=useState<Box[]|null>(null);
  const [next,setNext]=useState<number|null>(null);
  const [q,setQ]=useState("");
  const [dir,setDir]=useState("");
  const [selected,setSelected]=useState(new Set<string>());
  const [files,setFiles]=useState<File[]>([]);
  const [choices,setChoices]=useState<Choice[]>([]);
  const [sheets,setSheets]=useState<Sheet[]>([]);
  const [index,setIndex]=useState(0);
  const [month,setMonth]=useState(todayJp().slice(0,7));
  const [payDate,setPayDate]=useState("");
  const [bank,setBank]=useState("");
  const invoice=initial==="invoice",payroll=initial==="payroll";
  const docs=new Map(ctx.docs.map(d=>[d.mf_box_file_id,d]));
  const canUse=(f:Box)=>{
    const d=docs.get(f.id);
    return f.imported||d ? !!d && unlinkedInvoice(d) && !d.account_title : true;
  };
  const incoming=(f:Box)=>f.issued.kind==="candidate";
  const shown=(box||[]).filter(f=>canUse(f) && (incoming(f)||eligible(f.screening))
    && (!dir || (incoming(f)?"in":"out")===dir) && (f.name+" "+f.folder).toLowerCase().includes(q.toLowerCase()));
  const chosen=shown.filter(f=>selected.has(f.id));
  const picked=choices.filter(x=>selected.has(x.key)&&!x.duplicate);
  function pick(key:string) {setSelected(last=>{const set=new Set(last);if(set.has(key))set.delete(key);else set.add(key);return set;});}
  async function run(label:string,fn:()=>Promise<void>) {
    if (busy) return;
    setBusy(label);setMsg("");
    try {await fn();} catch(e) {setMsg((e as Error).message);await ctx.reload();} finally {setBusy("");}
  }
  const load=(page=1)=>run("Boxの一覧を取得中…",async()=>{
    const r=await authedPost<{items:Box[];nextPage:number|null}>("/api/mf/box/folder",{companyId,page});
    if (!r.ok || !Array.isArray(r.items)) throw Error(r.error||"Box一覧を取得できません");
    setBox([...new Map([...(page===1?[]:box||[]),...r.items].map(f=>[f.id,f])).values()]);setNext(r.nextPage);
    setFiles([]);if (page===1)setSelected(new Set());
  });
  async function invoiceImport() {
    const items:InputRow[]=[],failed:string[]=[];
    let duplicates=0;
    const sources:(File|Box)[]=files.length?files:chosen;
    for (let i=0;i<sources.length;) {
      const group=sources.slice(i,i+(files.length?1:5));i+=group.length;
      setBusy("請求書を読み取り中　"+i+" / "+sources.length);
      const f=group[0];
      let path="",uploaded=false,keep=false;
      try {
        let key="",uploadId="";
        if (f instanceof File) {
          if (!/\.pdf$/i.test(f.name) || f.size>20*1024*1024) throw Error("20MB以内のPDFを選んでください");
          key=await fileKey(f);
          const id=await documentId(companyId,key);
          if (ctx.docs.some(d=>d.id===id)) {duplicates++;continue;}
          uploadId=crypto.randomUUID();path=companyId+"/"+uploadId+"-screen";
          const up=await sb().storage.from("inbox").upload(path,f,{contentType:"application/pdf",upsert:false});
          if (up.error) throw Error("PDFを一時保管できません");
          uploaded=true;
        }
        const r=await authedPost<{items:Result[]}>(api,{companyId,files:group.map(x=>x instanceof File?{name:x.name,uploadId}:{fileId:x.id,page:x.page})});
        if (!r.ok || !r.items) throw Error(r.error||"読取に失敗しました");
        for (const [n,x] of group.entries()) {
          const result=r.items[n];
          if (!result?.entry || result.error) {failed.push(x.name+"　"+(result?.error||"読取できません"));continue;}
          const input:InputRow={entry:result.entry,file:result.file,reason:result.method+"　"+result.reason};
          try {
            if (x instanceof File) {
              const [added]=await createRows(ctx,[{...input,key,path}]);keep=added;
              if (!added) {duplicates++;continue;}
            } else {
              const d=docs.get(x.id);
              if (d && unlinkedInvoice(d)) await changeRow(ctx,{doc:d,id:"d"+d.id,entry:result.entry,waiting:true,bin:false,locked:false},"edit",result.entry);
              else {
                const [added]=await createRows(ctx,[{...input,box:x.id,key:"box|"+x.id}]);
                if (!added) {duplicates++;continue;}
              }
            }
            items.push(input);
          }catch(e){failed.push(x.name+"　"+(e as Error).message);}
        }
      } catch(e){failed.push(group.length+"件　"+(e as Error).message);}
      finally {if (uploaded && !keep) await sb().storage.from("inbox").remove([path]);}
    }
    const ins=items.filter(x=>x.entry.side==="in").length;
    const summary="入金 "+ins+"件・支払 "+(items.length-ins)+"件のドラフトを作成。重複 "+duplicates+"件、対象外・失敗 "+failed.length+"件"+(failed.length?"　"+failed.slice(0,3).join(" / "):"");
    if (items.length) await finish(ins?"in":"out",summary);else setMsg(summary+"　取込済みなら一覧・ごみ箱をご確認ください。");
  }
  async function review(items:SourceRow[],note:string) {
    const have=new Set(ctx.docs.map(d=>d.id));
    const existing=new Set(rows.filter(r=>!r.bin).map(x=>rowKey(x.entry)));
    const figures=new Set(rows.filter(r=>!r.bin).map(({entry:r})=>[r.side,effective(r),r.amount].join("|")));
    const list=await Promise.all(items.map(async x=>{
      const duplicate=have.has(await documentId(companyId,x.key));
      const r=x.entry;
      const conflict=existing.has(rowKey(r))||figures.has([r.side,effective(r),r.amount].join("|"))||
        !!(r.origin==="bank" && rows.some(v=>!v.bin && v.entry.origin!=="bank" && !v.entry.settled && v.entry.side===r.side && v.entry.amount===r.amount));
      return {...x,duplicate,conflict};
    }));
    setSelected(new Set(list.filter(x=>!x.duplicate&&!x.conflict).map(x=>x.key)));setChoices(list);
    setMsg((!list.length?"対象明細はありません。":"")+note);
  }
  const readSheet=(tabs:Sheet[],i:number,id=bank,date=payDate)=>run("明細を確認中…",async()=>{
    setChoices([]);setSelected(new Set());setIndex(i);
    const r=parseStatement(tabs[i].rows,payroll,id,date);
    await review(r.items,r.errors.length?"日付・金額などの不備で除外 "+r.errors.length+"件（"+r.errors.slice(0,8).join("、")+"行目）":"");
  });
  async function readFile(f:File) {
    setMsg("");setChoices([]);setSheets([]);
    try {
      const tabs=readTables(new Uint8Array(await f.arrayBuffer()),f.name);
      if (!tabs.length) throw Error("読めるシートがありません");
      setSheets(tabs);await readSheet(tabs,0);
    } catch(e){setMsg((e as Error).message);}
  }
  function mf() {void run("MF会計の預金仕訳を取得中…",async()=>{
    setChoices([]);setSheets([]);
    const r=await authedPost<{items:SourceRow[];more:boolean}>(api,{companyId,month});
    if (!r.ok||!Array.isArray(r.items)) throw Error(r.error||"明細を取得できません");
    await review(r.items,r.more?"取得上限のため一部のみ表示。全件は銀行明細から取り込めます。":"");
  });}
  async function statements() {
    const added=await createRows(ctx,picked);
    const count=picked.filter((_,i)=>added[i]);
    const ins=count.filter(x=>x.entry.side==="in").length;
    await finish(ins?"in":"out","入金 "+ins+"件・支払 "+(count.length-ins)+"件を追加しました。重複 "+(added.length-count.length)+"件");
  }
  const summary=(s:Side)=>{const xs=picked.filter(x=>x.entry.side===s);return sideName(s)+" "+xs.length+"件　"+yen(sum(xs,x=>x.entry.amount));};
  return <div className="overlay cb-overlay" onKeyDown={e=>{if (e.key==="Escape"&&!busy)close();}}>
    <section role="dialog" aria-modal="true" aria-label="資料の取込" className="cb-edit cb-import">
      <div className="cb-head"><h2 className="h2">{invoice?"請求書からドラフト作成":payroll?"人件費の追加":"預金明細の取込"}</h2>
        <button className="btn btn-sm" disabled={!!busy} onClick={close}>閉じる</button></div>
      <fieldset className="cb-inputs" disabled={!!busy}>
      {invoice ? <>
        <span className="muted">発行分は入金、受取分は支払に振り分けます。作成後も一覧で編集・削除できます。</span>
        <div className="row wrap" style={{gap:10}}>
          {ctx.mf?.status==="connected" && <button className="btn" onClick={()=>load()}>クラウドBoxを開く</button>}
          <label className="btn">PDFを選択（複数可）<input type="file" className="sr" accept=".pdf" multiple onChange={e=>{setFiles(Array.from(e.target.files??[]));setBox(null);setMsg("");setSelected(new Set());e.target.value="";}}/></label>
        </div>
        {files.length>0 && <div className="cb-scroll">{files.map((f,i)=><div className="cb-file" key={i}><span className="grow">{f.name}</span><button className="cb-link" onClick={()=>setFiles(files.filter((_,j)=>i!==j))}>外す</button></div>)}</div>}
        {box && <>
          <div className="row wrap" style={{gap:10}}>
            <select className="inp" aria-label="請求の向き" value={dir} onChange={e=>{setDir(e.target.value);setSelected(new Set());}}>
              <option value="">発行・受取</option><option value="in">発行（入金）</option><option value="out">受取（支払）</option>
            </select>
            <input className="inp grow" type="search" placeholder="ファイル名・フォルダで検索" value={q} onChange={e=>{setQ(e.target.value);setSelected(new Set());}}/>
            <label><input type="checkbox" disabled={!shown.length} checked={shown.length>0 && shown.length===chosen.length} onChange={e=>setSelected(new Set(e.target.checked?shown.map(f=>f.id):[]))}/>全選択 {shown.length}件</label>
          </div>
          <div className="cb-scroll">{shown.map(f=><label key={f.id} className="cb-file">
            <input type="checkbox" checked={selected.has(f.id)} onChange={()=>pick(f.id)}/><span className={"chip "+(incoming(f)?"st-ok":"chip-fixed")}>{incoming(f)?"入金候補":"支払候補"}</span>
            <span className="grow">{f.name}{f.imported?"　（取込済・未登録）":""}</span>
          </label>)}{!shown.length && <span className="muted">対象の請求書はありません</span>}</div>
          {next && <button className="btn btn-sm" onClick={()=>load(next)}>続きを読み込む</button>}
        </>}
      </>:<>
        {payroll?<div className="row wrap" style={{gap:12}}><button className="btn" onClick={addSalary}>人件費を手入力</button>
          <label>支払日がない行に使用　<input className="inp" type="date" value={payDate} onChange={e=>{setPayDate(e.target.value);if(sheets.length)void readSheet(sheets,index,bank,e.target.value);}}/></label></div>:
          ctx.mf?.status==="connected" && <div className="row wrap" style={{gap:10}}><input type="month" className="inp" value={month} aria-label="MF会計の対象月" onChange={e=>{setMonth(e.target.value);setChoices([]);setSheets([]);}}/><button className="btn" onClick={mf}>MF会計の預金仕訳を取得</button></div>}
        <span className="muted">{payroll?"給与一覧の「氏名」「支払日」「振込支給額」などを使用します。":"銀行明細の「日付」「摘要」「入金額」「出金額」を使用します。金額が1列ならプラスは入金、マイナスは出金です。過去の取引は入出金済として扱います。"}</span>
        <div className="row wrap" style={{gap:10}}>
          <label className="btn">Excel・CSVを選択<input className="sr" type="file" accept=".csv,.xlsx,.tsv,.xlsm" onChange={e=>{const f=e.target.files?.[0];if(f)void readFile(f);e.target.value="";}}/></label>
          {sheets.length>1 && <select className="inp" aria-label="対象シート" value={index} onChange={e=>readSheet(sheets,+e.target.value)}>{sheets.map((s,i)=><option key={i} value={i}>{s.name}</option>)}</select>}
          {!!sheets.length && <select className="inp" aria-label="明細の口座" value={bank} onChange={e=>{setBank(e.target.value);void readSheet(sheets,index,e.target.value);}}><option value="">口座未指定</option>{ctx.banks.map(b=><option key={b.id} value={b.id}>{b.bank_name} {b.branch_name}</option>)}</select>}
        </div>
        {!!choices.length && <>
          <div className="row wrap" style={{gap:8}}><button className="btn btn-sm" onClick={()=>setSelected(new Set(choices.filter(x=>!x.duplicate&&!x.conflict).map(x=>x.key)))}>重複候補を除き全選択</button>
            <button className="btn btn-sm" onClick={()=>setSelected(new Set())}>全解除</button><span>{summary("in")}　{summary("out")}</span></div>
          <div className="cb-scroll">{choices.map(x=><label className="cb-file" key={x.key}>
            <input type="checkbox" disabled={x.duplicate} checked={selected.has(x.key)} onChange={()=>pick(x.key)}/>
            <span className={"chip "+(x.entry.side==="in"?"st-ok":"chip-fixed")}>{sideName(x.entry.side)}</span><span>{x.entry.date}</span>
            <span className="grow">{x.entry.party}</span><small className="cb-over">{x.duplicate?"取込済・ごみ箱含む":x.conflict?"重複候補":""}</small><strong className="num">{yen(x.entry.amount)}</strong>
          </label>)}</div>
        </>}
      </>}
      </fieldset>
      {(busy||msg) && <div className="cb-msg" role="status">{busy||msg}</div>}
      <button className="btn btn-primary" disabled={!!busy || !(invoice?files.length+chosen.length:picked.length)} onClick={()=>run("取込中…",invoice?invoiceImport:statements)}>
        {invoice?(files.length+chosen.length)+"件のドラフトを作成":picked.length+"件を追加"}</button>
    </section>
  </div>;
}
