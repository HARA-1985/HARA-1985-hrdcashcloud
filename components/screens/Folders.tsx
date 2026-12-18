"use client";
import { cashEntry, isHidden, label as cashLabel } from "@/lib/cash-entry";
import { receivable } from "@/lib/receivables";
import { posting } from "@/lib/posting";
import { awaitingPayment, docScreening, unlinkedInvoice } from "@/lib/pending";
import { useMemo, useState } from "react";
import type { Ctx } from "../ctx";
import { parseDate, sum, yen, ymLabel } from "@/lib/format";
import Icon from "../Icon";

const UNSORTED = "未仕分け";

export default function Folders({ ctx }: { ctx: Ctx }) {
  const visibleDocs=useMemo(()=>{
    const removed=new Set(ctx.cancelled.map(p=>p.id));
    return ctx.docs.filter(d=>!isHidden(d) && !(d.payments?.length && d.payments.every(p=>removed.has(p.id))));
  },[ctx.docs,ctx.cancelled]);
  const months = useMemo(() => {
    const s = new Set(visibleDocs.map((d) => d.folder_month ?? UNSORTED));
    return [...s].sort((a, b) => (a === UNSORTED ? 1 : b === UNSORTED ? -1 : b.localeCompare(a)));
  }, [visibleDocs]);
  const [month, setMonth] = useState<string | null>(null);
  const [acc, setAcc] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [at, setAt] = useState<Date>(() => new Date());
  async function refresh() { setBusy(true); await ctx.reload(); setAt(new Date()); setBusy(false); ctx.toast("最新の状態にしました"); }
  const bar = (
    <div className="row" style={{ gap: 10, justifyContent: "flex-end" }}>
      <span className="muted num" style={{ fontSize: 12 }}>{at.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })} 時点</span>
      <button type="button" className="btn btn-sm" disabled={busy} onClick={refresh}><Icon name="sync" size={14} />{busy ? "更新中…" : "更新"}</button>
    </div>
  );
  const waiting = visibleDocs.filter(d => awaitingPayment(d, ctx.company.name));
  function label(d: Ctx["docs"][number]) {
    const draft=cashEntry(d);
    if (draft) return cashLabel(draft);
    const r=receivable(d);
    if (r) return r.cancelled ? "発行取消" : r.received ? "発行・入金済" : "発行・入金予定";
    if (unlinkedInvoice(d)) return {invoice:"請求書", payment:"支払データ", review:"要確認", exclude:"対象外"}[docScreening(d, ctx.company.name).kind];
    return d.doc_type === "invoice" ? "請求書" : d.doc_type === "receipt" ? "領収書" : "その他";
  }
  const m = month === "登録待ち" && waiting.length ? month : month && months.includes(month) ? month : months[0] ?? null;

  const inMonth = m === "登録待ち" ? waiting : visibleDocs.filter((d) => (d.folder_month ?? UNSORTED) === m);
  const accs = [...new Set(inMonth.map((d) => posting(d)?.account ?? d.account_title ?? "未設定"))];
  const a = acc && accs.includes(acc) ? acc : accs[0] ?? null;
  const files = inMonth.filter((d) => (posting(d)?.account ?? d.account_title ?? "未設定") === a);
  const amountOf = (d:Ctx["docs"][number]) => {
    const r=receivable(d);
    if (cashEntry(d)) return cashEntry(d)!.amount;
    return r ? (r.cancelled ? 0 : r.amount) : sum(ctx.payments.filter(p=>p.document_id===d.id),p=>p.amount);
  };

  if (visibleDocs.length === 0) return <div className="stack" style={{ gap: 16 }}>{bar}<div className="card empty">書類がありません</div></div>;

  return (
    <div className="stack" style={{ gap: 16 }}>
      {bar}
      {waiting.length > 0 && <button aria-pressed={m === "登録待ち"} className={m === "登録待ち" ? "btn btn-primary" : "btn"} style={{ alignSelf: "flex-start" }} onClick={() => { setMonth("登録待ち"); setAcc(null); }}>支払予定の登録待ち {waiting.length}件</button>}
      <div className="row wrap" style={{ gap: 8 }}>
        {months.map((x) => (
          <button key={x} type="button" className={"pill" + (x === m ? " is-on" : "")} onClick={() => { setMonth(x); setAcc(null); }}>
            {x === UNSORTED ? UNSORTED : ymLabel(parseDate(x))}
          </button>
        ))}
      </div>
      <div className="grid-auto" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 }}>
        {accs.map((x) => {
          const ds = inMonth.filter((d) => (posting(d)?.account ?? d.account_title ?? "未設定") === x);
          return (
            <button key={x} type="button" className={"tile" + (x === a ? " is-on" : "")} onClick={() => setAcc(x)} aria-pressed={x === a}>
              <Icon name="folders" size={26} color="#2440D8" />
              <span style={{ fontSize: 15, fontWeight: 700 }}>{x}</span>
              <span className="num muted" style={{ fontSize: 12 }}>{ds.length}ファイル ・ {yen(sum(ds, (d) => amountOf(d)))}</span>
            </button>
          );
        })}
      </div>
      <section className="card scroll-x">
        <table className="tbl">
          <thead><tr><th>ファイル名</th><th>種類</th><th className="r">金額</th><th>MF クラウドBox</th><th>登録日</th><th /></tr></thead>
          <tbody>
            {files.map((d) => (
              <tr key={d.id}>
                <td className="nw" style={{ fontWeight: 600 }}>{d.file_name}</td>
                <td>{label(d)}</td>
                <td className="num r" style={{ fontWeight: 700 }}>{amountOf(d) ? yen(amountOf(d)) : "—"}</td>
                <td><span className={"chip " + (d.mf_box_status === "stored" ? "st-ok" : d.mf_box_status === "failed" ? "st-err" : "st-wait")}>{d.mf_box_status === "stored" ? "保存済" : d.mf_box_status === "failed" ? "失敗" : "保存待ち"}</span></td>
                <td className="num muted">{new Date(d.created_at).toLocaleDateString("ja-JP")}</td>
                <td><button type="button" className="btn btn-sm" onClick={() => ctx.openDoc(d.id)}>開く</button>
                {ctx.canWrite && awaitingPayment(d, ctx.company.name) && <button className="btn btn-sm" onClick={() => ctx.go(d.doc_type === "receipt" ? "expense" : "schedule")}>登録待ちを確認</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
