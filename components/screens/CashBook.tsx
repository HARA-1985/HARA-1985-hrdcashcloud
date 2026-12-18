"use client";
import {useMemo,useState} from "react";
import type {Ctx} from "../ctx";
import {bookRows,filterBook,type BookRow} from "@/lib/cash-book";
import {blank,cashEntry,effective,label,origins,ready,todayJp,validEntry,amountInYen,type Side,type Entry,type Origin} from "@/lib/cash-entry";
import {categories,commonAccounts} from "@/lib/posting";
import {CF_ITEMS} from "@/lib/view";
import {PL_ITEMS} from "@/lib/pl";
import {sum,yen} from "@/lib/format";
import {changeRow,createRows,purgeable,type Change} from "../cashStore";
import {CashImport,type ImportMode} from "../CashImport";
import {usePostings} from "../PostingFields";
import Icon from "../Icon";

const states=[["all","すべて"],["open","予定"],["missing","要入力"],["done","入出金済"],["bin","ごみ箱"]];
const complete=(row:BookRow)=>ready(row.entry) && !row.waiting;
const total=(xs:BookRow[])=>sum(xs,x=>complete(x)?x.entry.amount:0);
const title=(s:Side)=>s==="in"?"入金":"支払";
const tag=(r:BookRow)=>r.bin?"削除済":!complete(r)?"要入力":r.entry.settled?title(r.entry.side)+"済":r.entry.origin==="invoice"?"ドラフト":"予定";
export default function CashBook({ctx,side,importing}:{ctx:Ctx;side:Side;importing:boolean}) {
  const [dir,setDir]=useState<Side>(side);
  const [month,setMonth]=useState("");
  const [state,setState]=useState("all");
  const [origin,setOrigin]=useState("");
  const [search,setSearch]=useState(ctx.q);
  const [picked,setPicked]=useState(new Set<string>());
  const [mode,setMode]=useState<ImportMode|null>(importing?"invoice":null);
  const [editor,setEditor]=useState<{row?:BookRow;value:Entry}|null>(null);
  const [busy,setBusy]=useState("");
  const [notice,setNotice]=useState("");
  const [batch,setBatch]=useState("");
  const [limit,setLimit]=useState(100);
  const rows=useMemo(()=>bookRows(ctx.company.id,ctx.company.name,ctx.docs,[...ctx.payments,...ctx.cancelled]),[ctx]);
  const visible=(s:Side)=>filterBook(rows,s,month,state,origin,search);
  const moneyIn=visible("in"),moneyOut=visible("out");
  const list=dir==="in"?moneyIn:moneyOut;
  const net=total(moneyIn)-total(moneyOut);
  const selectable=list.filter(x=>ctx.canWrite && !x.locked);
  const selected=selectable.filter(r=>picked.has(r.id));
  const all=!!selectable.length && selected.length===selectable.length;
  const isBin=state==="bin";
  const reset=()=>{setPicked(new Set());setLimit(100);setBatch("");setNotice("");};
  function switchSide(s:Side) {setDir(s);reset();}
  function clear() {reset();setMonth("");setOrigin("");setSearch("");setState("all");}
  function enter(s:Side) {clear();setDir(s);setMode(null);setEditor(null);}
  function add(o:Origin="manual") {
    const r=blank(o==="payroll"?"out":dir,o);
    setEditor({value:{...r,date:month?month+"-01":todayJp()}});setNotice("");setMode(null);
  }
  const waiting=rows.filter(x=>x.waiting && x.doc?.doc_type==="invoice");
  const hints=usePostings(ctx.company.id,ctx.canWrite?waiting.map(x=>x.doc!.id):[]);
  function withAccount(row:BookRow) {
    const r=row.entry,a=row.waiting && row.doc && hints.suggestions[row.doc.id];
    return a && a.account ? {...r,account:a.account,pl:a.pl,cf:a.cf}:r;
  }
  async function bulk(action:Change,targets:BookRow[]) {
    if (!targets.length || busy) return;
    if (action==="purge" && !window.confirm("選択した"+targets.length+"件を完全削除します。保管したPDFも削除され、復元はできません。Boxの原本は残ります。よろしいですか？")) return;
    if (action==="remove" && !window.confirm(targets.length+"件を資金繰りと集計から削除しますか？\nごみ箱から戻せます。Boxの原本・MF会計の仕訳は残ります。")) return;
    if (action==="settle" && !window.confirm(targets.length+"件を入出金済にしますか？ 銀行への送信はありません。")) return;
    setBusy("処理中…");setNotice("");
    let done=0,first="";
    try {
      for (let i=0;i<targets.length;i+=4) {
        await Promise.all(targets.slice(i,i+4).map(async x=>{
        try {
          const entry=action==="edit"?{...withAccount(x),date:batch}:action==="settle"?{...x.entry,settled:todayJp()}:action==="reopen"?{...x.entry,settled:""}:x.entry;
          await changeRow(ctx,x,action,entry);done++;
        } catch(e) {first||=(e as Error).message;}
        }));
        setBusy("処理中 "+done+" / "+targets.length);
      }
      await ctx.reload();reset();
      const result=done+"件"+({purge:"を完全削除しました",remove:"をごみ箱に移動しました",restore:"を復元しました",edit:"の日付を変更しました",settle:"を入出金済にしました",reopen:"を予定に戻しました"}[action]);
      setNotice(result+(first?"。未処理 "+(targets.length-done)+"件　"+first:""));
    } finally {setBusy("");}
  }
  async function save(v:Entry) {
    if (!editor || busy) return;
    setBusy("保存中…");setNotice("");
    try {
      const value={...v,party:v.party.trim()};
      if (editor.row) await changeRow(ctx,editor.row,"edit",value);
      else await createRows(ctx,[{entry:value}]);
      await ctx.reload();enter(value.side);setNotice(title(value.side)+"予定を保存しました");
    }catch(e){setNotice((e as Error).message);}
    finally {setBusy("");}
  }
  const pick=(id:string)=>setPicked(prev=>{const next=new Set(prev);if(next.has(id))next.delete(id);else next.add(id);return next;});
  return <div className="cb">
    <div className="cb-head">
      <div className="row wrap" style={{gap:6}}>
        {["全期間","今月","来月"].map((t,i)=>{
          const d=new Date(todayJp()+"T00:00:00Z");d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()+i-1);
          const key=i?d.toISOString().slice(0,7):"";
          return <button key={t} className="cb-period" aria-pressed={month===key} onClick={()=>{setMonth(key);reset();}}>{t}</button>;
        })}
        <input className="inp" type="month" aria-label="表示月" value={month} onChange={e=>{setMonth(e.target.value);reset();}}/>
      </div>
      {ctx.canWrite && <div className="row wrap" style={{gap:8}}>
        <button className="btn" onClick={()=>setMode("invoice")}><Icon name="invoice" size={16}/>請求書を取込</button>
        <button className="btn" onClick={()=>setMode("bank")}>預金明細</button>
        <button className="btn" onClick={()=>setMode("payroll")}>人件費</button>
        <button className="btn btn-primary" onClick={()=>add()}><Icon name="plus" size={16}/>{title(dir)}を追加</button>
      </div>}
    </div>
    {mode && <CashImport key={mode} ctx={ctx} rows={rows} initial={mode} close={()=>setMode(null)} finish={async(s,msg)=>{await ctx.reload();enter(s);setNotice(msg);}} addSalary={()=>add("payroll")}/>}
    <div className="cb-summary" aria-label="入出金の切り替え">
      {(["in","out"] as const).map(s=>{
        const xs=s==="in"?moneyIn:moneyOut;
        return <button key={s} className={"cb-switch "+s} aria-pressed={dir===s} onClick={()=>switchSide(s)}>
          <span className="cb-label"><span>{s==="in"?"↙":"↗"}</span>{title(s)}予定<small>{xs.length}件</small></span>
          <strong className="num">{yen(total(xs))}</strong>
        </button>;
      })}
      <div className="cb-balance"><span className="cb-label">{isBin?"削除分の差額":"表示条件の収支"}</span><strong className="num">{net>0?"+":""}{yen(net)}</strong></div>
    </div>
    <section className="cb-board">
      <div className="cb-head cb-filter">
        <div className="row wrap" style={{gap:4}}>{states.map(([k,t])=><button key={k} className="cb-filter-btn" aria-pressed={state===k} onClick={()=>{setState(k);reset();}}>{k==="done"?title(dir)+"済":t}</button>)}</div>
        <div className="row wrap" style={{gap:8}}>
          <select className="inp" aria-label="取込元" value={origin} onChange={e=>{setOrigin(e.target.value);reset();}}>
            <option value="">すべての取込元</option>{Object.entries(origins).map(([k,n])=><option key={k} value={k}>{n}</option>)}
          </select>
          <input className="inp" type="search" placeholder="相手先・内容で検索" aria-label="一覧を検索" value={search} onChange={e=>{setSearch(e.target.value);reset();}}/>
          <button className="btn btn-sm" disabled={!!busy || ctx.loading} onClick={()=>{reset();void ctx.reload();}}>更新</button>
        </div>
      </div>
      {(notice||busy) && !editor && <div className="cb-msg" role="status">{busy || notice}</div>}
      {selected.length>0 && <div className="cb-actions">
        <strong>{selected.length}件選択　{yen(sum(selected,x=>x.entry.amount))}</strong>
        <button className="btn btn-sm" onClick={reset} disabled={!!busy}>解除</button>
        <span className="grow"/>
        {!isBin && <>
          {selected.every(r=>!r.entry.settled) && <>
            <input aria-label="選択行の予定日" className="inp" type="date" value={batch} onChange={e=>setBatch(e.target.value)}/>
            <button className="btn btn-sm" disabled={!!busy||!batch} onClick={()=>bulk("edit",selected)}>予定日を変更</button>
            <button className="btn btn-sm" disabled={!!busy || !selected.every(complete)} onClick={()=>bulk("settle",selected)}>本日{title(dir)}済</button>
          </>}
          {selected.every(x=>!!x.entry.settled) && <button className="btn btn-sm" disabled={!!busy} onClick={()=>bulk("reopen",selected)}>予定に戻す</button>}
        </>}
        {isBin && selected.every(x=>purgeable(ctx,x)) && <button className="btn btn-sm cb-danger" disabled={!!busy} onClick={()=>bulk("purge",selected)}>完全削除</button>}
        <button className="btn btn-sm cb-danger" disabled={!!busy} onClick={()=>bulk(isBin?"restore":"remove",selected)}>{isBin?"一括復元":"一括削除"}</button>
      </div>}
      {isBin && <div className="cb-help">削除した行は残高・予算に含まれません。過去の支払登録は予定として復元されます。オーナーは、ここで新規作成した未連携の行だけを選ぶと完全削除できます。</div>}
      {!!list.some(r=>!complete(r)) && !isBin && <div className="cb-help">要入力 {list.filter(r=>!complete(r)).length}件は集計外です。日付・相手先・金額を補うと反映されます。</div>}
      <div className="cb-scroll">
        <table className="cb-tbl">
          <thead><tr>
            {ctx.canWrite && <th><input type="checkbox" aria-label="絞り込み結果を全選択" checked={all} disabled={!selectable.length||!!busy} ref={n=>{if(n)n.indeterminate=!!selected.length&&!all;}} onChange={()=>setPicked(new Set(all?[]:selectable.map(x=>x.id)))}/></th>}
            <th>{title(dir)}日</th><th>{dir==="in"?"入金元":"支払先"}・内容</th><th>取込元</th><th>勘定科目</th><th className="r">金額（円）</th><th>状態</th><th>操作</th>
          </tr></thead>
          <tbody>{list.slice(0,limit).map(x=>{
            const r=withAccount(x),d=effective(r),over=!r.settled && d && d<todayJp() && !x.bin;
            return <tr key={x.id} className={picked.has(x.id)?"cb-selected":""}>
              {ctx.canWrite && <td><input type="checkbox" disabled={x.locked||!!busy} aria-label={(r.party||x.doc?.file_name||"予定")+"を選択"} checked={picked.has(x.id)} onChange={()=>pick(x.id)}/></td>}
              <td className={"num"+(over?" cb-over":"")}>{d?d.replaceAll("-","/"):"未入力"}</td>
              <td className="cb-party"><strong>{r.party||"相手先未入力"}</strong><small title={x.doc?.file_name}>{r.memo||r.number||x.doc?.file_name||""}</small></td>
              <td>{label(r)}</td><td>{r.account||"—"}</td><td className="r num"><strong>{r.amount?r.amount.toLocaleString("ja-JP"):"—"}</strong></td>
              <td><span className={"chip "+(x.bin?"st-err":!complete(x)?"st-wait":r.settled?"st-ok":"chip-fixed")}>{tag(x)}</span></td>
              <td><div className="row" style={{gap:6}}>
                {x.doc && (x.doc.mf_box_file_id||x.doc.temp_path) && <button className="cb-link" onClick={()=>ctx.openDoc(x.doc!.id)}>原本</button>}
                {x.locked?<span className="muted">MF連携済</span>:ctx.canWrite && <>
                  {!isBin && <button className="cb-link" disabled={!!busy} onClick={()=>{setNotice("");setEditor({row:x,value:r});}}>編集</button>}
                  <button className="cb-link cb-danger" disabled={!!busy} onClick={()=>bulk(isBin?"restore":"remove",[x])}>{isBin?"復元":"削除"}</button>
                </>}
              </div></td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      {!list.length && <div className="cb-empty"><strong>{ctx.loading?"読込中…":isBin?"ごみ箱は空です":"該当する"+title(dir)+"予定はありません"}</strong>
        {(month||origin||search||state!=="all")?<button className="btn btn-sm" onClick={clear}>絞り込みを解除</button>:ctx.canWrite && <button className="btn btn-sm" onClick={()=>setMode("invoice")}>Box・PDFからドラフト作成</button>}
      </div>}
      {list.length>limit && <button className="btn btn-sm" style={{margin:14}} onClick={()=>setLimit(limit+100)}>さらに100件表示（残り{list.length-limit}件）</button>}
      <div className="cb-footer"><span>{list.length}件　{title(dir)}合計</span><strong className="num">{yen(total(list))}</strong></div>
    </section>
    {editor && <Editor ctx={ctx} initial={editor.value} row={editor.row} close={()=>{setEditor(null);setNotice("");}} busy={!!busy} error={notice} save={save}/>}
  </div>;
}

function Editor({ctx,initial,row,close,busy,error,save}:{ctx:Ctx;initial:Entry;row?:BookRow;close:()=>void;busy:boolean;error:string;save:(v:Entry)=>void}) {
  const [v,set]=useState(initial);
  const patch=(p:Partial<Entry>)=>set(prev=>({...prev,...p}));
  const out=v.side==="out",pay=!!row?.payment;
  const reasons=(row?.doc?.ocr as {reason?:unknown})?.reason;
  const editingDraft=!!row && !pay && (row.waiting || !!cashEntry(row.doc));
  const completeEnough=validEntry(v) && (ready(v)||editingDraft && !v.settled);
  return <div className="overlay cb-overlay" onKeyDown={e=>{if(e.key==="Escape"&&!busy)close();}}>
    <section role="dialog" aria-modal="true" aria-label="予定の編集" className="cb-edit">
      <div className="cb-head"><h2 className="h2">{title(v.side)}予定を{row?"編集":"追加"}</h2><button className="btn btn-sm" disabled={busy} onClick={close}>閉じる</button></div>
      <div className="cb-form">
        <label className="field"><span>入出金</span><select className="inp" disabled={pay||v.origin==="payroll"||v.origin==="expense"} value={v.side} onChange={e=>{
          const side=e.target.value as Side;patch({side,account:side==="in" && v.origin==="invoice"?"売上高":"",cf:"",pl:""});
        }}><option value="in">入金</option><option value="out">支払</option></select></label>
        <label className="field"><span>種類</span><select className="inp" value={v.origin} disabled={!!row || !out} onChange={e=>{const o=e.target.value as Origin;const d=blank(v.side,o);patch({origin:o,account:d.account,cf:d.cf,pl:d.pl});}}>
          {Object.entries(origins).filter(([k])=>row?k===v.origin:k==="manual"||out && k==="payroll").map(([k,n])=><option key={k} value={k}>{n}</option>)}
        </select></label>
        <label className="field"><span>{out?"支払先":"入金元"}</span><input className="inp" autoFocus value={v.party} maxLength={180} onChange={e=>patch({party:e.target.value})}/></label>
        <label className="field"><span>金額（円）</span><input className="inp num" inputMode="numeric" value={v.amount||""} onChange={e=>{const n=amountInYen(e.target.value);if (Number.isSafeInteger(n)&&n>=0)patch({amount:n});}}/></label>
        <label className="field"><span>{title(v.side)}予定日</span><input className="inp" type="date" value={v.date} onChange={e=>patch({date:e.target.value})}/></label>
        <label className="field"><span>実際の{title(v.side)}日（未処理は空欄）</span><input className="inp" type="date" max={todayJp()} value={v.settled} onChange={e=>patch({settled:e.target.value})}/></label>
        {!pay && <label className="field"><span>勘定科目</span><input className="inp" list="cb-accounts" value={v.account} onChange={e=>patch({account:e.target.value,...(out?categories(e.target.value):{})})}/><datalist id="cb-accounts">{[...commonAccounts,"売上高"].map(n=><option key={n}>{n}</option>)}</datalist></label>}
        {!pay && v.origin==="invoice" && <><label className="field"><span>発行日・計上日</span><input className="inp" type="date" value={v.issue} onChange={e=>patch({issue:e.target.value})}/></label>
          <label className="field"><span>請求書番号</span><input className="inp" value={v.number} onChange={e=>patch({number:e.target.value})}/></label></>}
        {out && !pay && v.origin==="invoice" && <label className="field"><span>損益予算</span><select className="inp" value={v.pl} onChange={e=>patch({pl:e.target.value})}><option value="">未指定</option>{PL_ITEMS.filter(([k])=>!["sales","cash"].includes(k)).map(([k,n])=><option key={k} value={k}>{n}</option>)}<option value="off">損益対象外</option></select></label>}
        {out && <label className="field"><span>支出予算</span><select className="inp" value={v.cf} onChange={e=>patch({cf:e.target.value})}><option value="">自動</option>{CF_ITEMS.map(k=><option key={k}>{k}</option>)}</select></label>}
        <label className="field"><span>預金口座</span><select className="inp" value={v.bank} onChange={e=>patch({bank:e.target.value})}><option value="">未指定</option>{ctx.banks.map(b=><option key={b.id} value={b.id}>{b.bank_name} {b.branch_name}</option>)}</select></label>
        <label className="field" style={{gridColumn:"1 / -1"}}><span>内容</span><input className="inp" maxLength={240} value={v.memo} onChange={e=>patch({memo:e.target.value})}/></label>
      </div>
      {row?.doc && <small className="muted" style={{overflowWrap:"anywhere"}}>{row.doc.file_name}　{typeof reasons==="string"?reasons:""}</small>}
      {!completeEnough && <span className="cb-over">取引先・金額・日付を確認してください。</span>}
      {error && <span role="alert" className="cb-over">{error}</span>}
      <button disabled={!completeEnough||busy} className="btn btn-primary" onClick={()=>save(v)}>{busy?"保存中…":ready(v)?"予定を保存":"入力途中で保存"}</button>
    </section>
  </div>;
}
