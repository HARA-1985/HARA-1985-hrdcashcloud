"use client";
import { Fragment, useEffect, useState } from "react";
import ReviewPostings from "./ReviewPostings";
import type { Ctx } from "./ctx";
import { sb } from "@/lib/supabase";
import { ledger, ledgerGroups, type LedgerRow } from "@/lib/posting";
import { PL_ITEMS, type PlBudgetLine } from "@/lib/pl";
import { type BudgetLine, ymlabel } from "@/lib/budget";
import { sum, yen } from "@/lib/format";

export default function InvoiceLedger({ctx,budgetId,months,lines}:{
  ctx:Ctx;budgetId?:string;months:string[];lines:BudgetLine[];
}) {
  const [review,setReview]=useState(false);
  const [pl,setPl]=useState<PlBudgetLine[]|null>(null);
  const [error,setError]=useState(false);
  const [cash,setCash]=useState(false);
  const [m,setM]=useState("");
  const [detail,setDetail]=useState("");
  useEffect(()=>{
    let active=true;
    setPl(null);setError(false);
    if (budgetId) void sb().from("budget_pl_lines").select("item,month,amount").eq("budget_id",budgetId).then(({data,error})=>{
      if (active) {setPl(data as PlBudgetLine[]);setError(!!error);}
    });
    return ()=>{active=false;};
  },[budgetId]);
  const period=m ? [m] : months;
  const entries=ledger(ctx.docs,ctx.payments);
  const unclassified=entries.filter(r=>ctx.docs.some(d=>d.id===r.docId && d.doc_type==="invoice") && !r.pl && period.includes((cash?r.cashDate:r.date).slice(0,7)+"-01"));
  const groups=ledgerGroups(entries,period,cash);
  const budget=new Map<string,number>();
  for (const l of cash ? lines : pl ?? []) if (period.includes(l.month)) {
    const k="cf_item" in l ? l.cf_item : l.item;
    if (k!=="cash") budget.set(k,(budget.get(k)??0)+Number(l.amount));
  }
  const keys=[...new Set([...budget.keys(),...groups.keys()])];
  const name=(k:string)=>cash ? k : PL_ITEMS.find(([id])=>id===k)?.[1] ?? (k==="off"?"損益対象外":"予算未分類");
  const available=[...new Set([...months,...entries.map(r=>(cash?r.cashDate:r.date).slice(0,7)+"-01")])].sort();
  const total=(xs:LedgerRow[])=>sum(xs,r=>r.pl==="nonop" && !cash ? -r.amount : r.amount);
  return <section className="card pad stack" style={{gap:14}}>
    <div className="row wrap" style={{gap:12}}>
      <h2 className="h2 grow">請求書の科目別集計</h2>
      <div className="seg">{["損益予算","支出予算"].map((s,i)=><button type="button" key={s} aria-selected={cash===!!i} role="tab" onClick={()=>{setCash(!!i);setDetail("");}}>{s}</button>)}</div>
      <select className="inp" style={{width:185}} aria-label="集計月" value={m} onChange={e=>setM(e.target.value)}>
        <option value="">年度合計</option>{available.map(k=><option key={k} value={k}>{ymlabel(k)}{months.includes(k)?"":"（期外）"}</option>)}
      </select>
    </div>
    <span className="muted" style={{fontSize:13}}>
      {cash?"支払月ごとに受取請求書を集計します。":"受取・発行請求書を計上月で集計します。発行日が不明な売上には入金予定日を使用します。"}
      登録した請求額（税込）のみを表示し、MFの実績や毎月固定の見込は加算しません。科目を開くと原本を確認できます。
    </span>
    {ctx.canWrite && !!unclassified.length && (review ? <ReviewPostings key={m+cash} ctx={ctx} items={unclassified} close={()=>setReview(false)}/> :
      <button className="btn" style={{alignSelf:"flex-start"}} onClick={()=>setReview(true)}>未分類を再照合（{unclassified.length}件）</button>)}
    {!cash && error && <span role="alert">損益予算を取得できませんでした</span>}
    {budgetId && !cash && !pl && !error ? <span>読込中…</span> : <div className="scroll-x">
      <table className="tbl"><thead><tr><th>予算区分 ／ 勘定科目</th><th className="r">件数</th><th className="r">請求書計上額</th><th className="r">予算</th><th className="r">計上額 − 予算</th></tr></thead>
        <tbody>{keys.map(k=>{
          const accounts=groups.get(k) ?? new Map<string,LedgerRow[]>();
          const docs=[...accounts.values()].flat();
          const actual=total(docs),target=budget.get(k);
          return <Fragment key={k}>
            <tr style={{background:"#F4F6FC",fontWeight:700}}><td>{name(k)}</td><td className="num r">{docs.length}</td>
              <td className="num r">{yen(actual)}</td><td className="num r">{target==null?"—":yen(target)}</td>
              <td className="num r">{target==null?"—":yen(actual-target)}</td></tr>
            {[...accounts].sort(([a],[b])=>a.localeCompare(b,"ja")).map(([account,items])=>{
              const id=JSON.stringify([k,account]),show=id===detail;
              return <Fragment key={id}><tr>
                <td style={{paddingLeft:22}}><button className="btn btn-sm" aria-expanded={show} onClick={()=>setDetail(show?"":id)}>{show?"▾":"▸"} {account}</button></td>
                <td className="num r">{items.length}</td><td className="num r">{yen(total(items))}</td><td colSpan={2}/>
              </tr>
              {show && items.map((r,i)=><tr key={r.docId+i}><td style={{paddingLeft:38}}>{r.party}</td><td className="r num">{cash?r.cashDate:r.date}</td>
                <td className="r num">{yen(total([r]))}</td><td colSpan={2}><button className="btn btn-sm" onClick={()=>ctx.openDoc(r.docId)}>請求書</button></td></tr>)}
              </Fragment>;
            })}
          </Fragment>;
        })}</tbody>
      </table>
      {!groups.size && <div className="empty">この期間に登録した請求書はありません。{ctx.canWrite && <button className="btn btn-sm" onClick={()=>ctx.go("invoice")}>書類を登録</button>}</div>}
    </div>}
  </section>;
}
