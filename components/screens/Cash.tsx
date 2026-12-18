"use client";
import { useMemo, useState } from "react";
import type { Ctx, Screen } from "../ctx";
import { md, pct, sameMonth, sum, yen, wd } from "@/lib/format";
import { CF_SECTIONS, cfItemOf, cfSectionOf, payeeCfMap, projectFixed, viewPayments } from "@/lib/view";
import { addMonths, type MonthFig } from "@/lib/pl";
import { incomePlan, incoming } from "@/lib/receivables";
import { parseDate, toISO } from "@/lib/format";
import type { BankAccount, Payment, Doc } from "@/lib/types";
import BudgetPanel from "../BudgetPanel";
import { ConnectCard } from "../PlPanel";
import { useMf } from "../useMf";

const G = "#1C6A3E", O = "#E8743B", B = "#2440D8", R = "#C0262D", INK = "#17191E", LOAN = "#5B5F68";
const man = (v: number) => `${v < 0 ? "△" : ""}${Math.abs(Math.round(v / 10000)).toLocaleString("ja-JP")}`;
const keyOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
const dateOf = (k: string) => new Date(Number(k.slice(0, 4)), Number(k.slice(5, 7)) - 1, 1);
const endOf = (k: string) => new Date(Number(k.slice(0, 4)), Number(k.slice(5, 7)), 0);
const prevMonthKey = () => { const t = new Date(); return addMonths(keyOf(t), -1); };

type Sec = "op" | "inv" | "fin";
type Ev = { d: Date; amount: number; kind: "pay" | "loan" | "in"; sec: Sec; label: string; sub: string; fixed?: boolean; docId?: string | null };
const SECS: [Sec, string][] = [["op", "営業CF"], ["inv", "投資CF"], ["fin", "財務CF"]];

export function buildPlan(figs: Map<string, MonthFig>, payments: Payment[], banks: BankAccount[], docs:Doc[] = []) {
    const pmk = prevMonthKey();
    const bsMonths = [...figs.values()].filter((f) => f.cash != null && f.month <= pmk).map((f) => f.month).sort();
    const base = bsMonths.pop();
    if (!base) return null;
    const f = figs.get(base)!;
    // 借入金の返済：直近6か月の残高の減少の平均（月末に返済）
    const drops = Array.from({ length: 6 }, (_, i) => { const a = figs.get(addMonths(base, -1 - i))?.debt, b = figs.get(addMonths(base, -i))?.debt; return a != null && b != null ? a - b : null; })
      .filter((x): x is number => x !== null);
    const repay = drops.length ? Math.max(0, Math.round(drops.reduce((s, x) => s + x, 0) / drops.length)) : 0;
    // 安全ライン：月次運転費用（売上原価＋販管費−減価償却費）の直近3か月平均 × 3
    const recent = [...figs.values()].filter((x) => x.hasPl && x.month <= base).sort((a, c) => a.month.localeCompare(c.month)).slice(-3);
    const opex = recent.length ? recent.reduce((s, x) => s + x.cogs + x.sga - x.dep, 0) / recent.length : 0;
    const safety = Math.round(opex * 3);

    const m1 = addMonths(base, 1), m2 = addMonths(base, 2);
    const start = dateOf(m1), until = endOf(m2);
    const views = projectFixed(viewPayments(payments.filter((p) => p.status !== "cancelled"), banks), until);
    const byPayee = payeeCfMap(payments);
    const evs: Ev[] = views.filter((p) => p.d >= start && p.d <= until)
      .map((p) => ({ d: p.d, amount: p.amount, kind: "pay" as const, sec: cfSectionOf(cfItemOf(p, byPayee)) as Sec, label: p.payee_name, sub: [p.item, p.bankName].filter(Boolean).join("・"), fixed: p.kind === "fixed", docId: p.document_id }));
    if (repay > 0) for (const m of [m1, m2]) evs.push({ d: endOf(m), amount: repay, kind: "loan", sec: "fin", label: "借入金の返済", sub: "" });
    const {events,residual}=incomePlan(docs,m1,toISO(until),f.ar??0);
    for (const r of events) evs.push({d:parseDate(r.date),amount:r.amount,kind:"in",sec:"op",label:r.customer,sub:r.received?"入金済":"入金予定",docId:r.docId});
    if (residual>0) evs.push({d:endOf(m1),amount:residual,kind:"in",sec:"op",label:"売掛金の入金",sub:"前月末の売掛金のうち請求書で日付を特定していない残額"});
    evs.sort((a, c) => a.d.getTime() - c.d.getTime());

    const balAt = (d: Date) => evs.filter((e) => e.d <= d).reduce((s, e) => s + (e.kind === "in" ? e.amount : -e.amount), f.cash!);
    const inM1 = (e: Ev) => e.d >= start && e.d <= endOf(m1);
    const out1 = evs.filter((e) => inM1(e) && e.kind !== "in").reduce((s, e) => s + e.amount, 0);
    const in1 = evs.filter((e) => inM1(e) && e.kind === "in").reduce((s, e) => s + e.amount, 0);
    // 週ごと（月曜はじまり）
    const w0 = new Date(start); w0.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    const weeks: { st: Date; inc: number; pay: number; loan: number; bal: number }[] = [];
    for (let st = new Date(w0); st <= until; st = new Date(st.getTime() + 7 * 864e5)) {
      const en = new Date(st.getTime() + 7 * 864e5 - 1);
      const xs = evs.filter((e) => e.d >= st && e.d <= en);
      weeks.push({ st, inc: sum(xs.filter((e) => e.kind === "in"), (e) => e.amount), pay: sum(xs.filter((e) => e.kind === "pay"), (e) => e.amount), loan: sum(xs.filter((e) => e.kind === "loan"), (e) => e.amount), bal: balAt(en) });
    }
    // 区分ごとの入金・出金（当月・翌月）
    const cf = [m1, m2].map((m) => {
      const xs = evs.filter((e) => e.d >= dateOf(m) && e.d <= endOf(m));
      return SECS.map(([k]) => ({ k, in: sum(xs.filter((e) => e.sec === k && e.kind === "in"), (e) => e.amount), out: sum(xs.filter((e) => e.sec === k && e.kind !== "in"), (e) => e.amount) }));
    });
    const today = new Date(); today.setHours(0, 0, 0, 0);
    return { cf, base, residual, events, cash: f.cash!, ar: f.ar ?? 0, repay, safety, m1, m2, end1: balAt(endOf(m1)), end2: balAt(endOf(m2)), out1, in1, weeks, evs,
      next: evs.filter((e) => e.kind !== "in" && e.d >= today).slice(0, 6), low: weeks.filter((w) => safety > 0 && w.bal < safety).length };
}
export type Plan = NonNullable<ReturnType<typeof buildPlan>>;

/** 資金繰り：マネーフォワードの前月末残高 ＋ 売掛金 − 支払予定 − 借入金の返済 で残高を見通す */
export default function Cash({ ctx }: { ctx: Ctx }) {
  const mf = useMf(ctx);
  const [pm, setPm] = useState(0);

  const plan = useMemo(() => buildPlan(mf.figs, ctx.payments, ctx.banks, ctx.docs), [mf.figs, ctx.payments, ctx.banks, ctx.docs]);
  const pending=incoming(ctx.docs).filter(r=>!r.received).sort((a,b)=>a.due.localeCompare(b.due));

  const v = useMemo(() => {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const all = viewPayments(ctx.payments, ctx.banks);
    const thisM = all.filter((p) => sameMonth(p.d, today));
    const soon = all.filter((p) => p.d >= today && (p.d.getTime() - today.getTime()) / 864e5 <= 3 && p.status !== "paid").length;
    const wait = all.filter((p) => p.status === "pending").length;
    const group = (xs: typeof all) => { const m = new Map<string, number>(); xs.forEach((p) => m.set(p.bankName, (m.get(p.bankName) ?? 0) + p.amount)); return [...m.entries()].sort((a, b) => b[1] - a[1]); };
    const pmStart = new Date(today.getFullYear(), today.getMonth() + pm, 1);
    const pmAll = projectFixed(all, new Date(today.getFullYear(), today.getMonth() + pm + 1, 0)).filter((p) => sameMonth(p.d, pmStart));
    const pg = new Map<string, number>(); pmAll.forEach((p) => pg.set(p.payee_name, (pg.get(p.payee_name) ?? 0) + p.amount));
    return { today, soon, wait, banks: group(thisM), payees: [...pg.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5), pmTotal: sum(pmAll, (p) => p.amount), pmStart };
  }, [ctx.payments, ctx.banks, pm]);

  const mLabel = `${v.today.getMonth() + 1}月`;
  const ml = (k: string) => `${Number(k.slice(5, 7))}月`;
  const fmtTime = mf.fetched ? new Date(mf.fetched).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";

  const alerts = ([
    ["承認待ち", v.wait, "件", "schedule"],
    ["3日以内の支払", v.soon, "件", "schedule"],
    ["安全ラインを下回る週", plan?.low ?? 0, "週", null],
  ] as [string, number, string, Screen | null][]).filter(([, n]) => n > 0);

  return (
    <div className="stack" style={{ gap: 20 }}>
      {alerts.length > 0 && (
        <section className="card row wrap" style={{ gap: 10, padding: "12px 16px", borderColor: "#F0C9AE", background: "#FFF8F3" }}>
          <span style={{ fontSize: 13, fontWeight: 700, color: "#9A420A", marginRight: 4 }}>要対応</span>
          {alerts.map(([l, n, u, go]) => (
            <button key={l} type="button" className="btn btn-sm" disabled={!go} onClick={() => go && ctx.go(go)} style={{ background: "#FFFFFF" }}>
              {l}<strong className="num" style={{ color: R, marginLeft: 6 }}>{n}{u}</strong>
            </button>
          ))}
        </section>
      )}

      {!plan ? (
        mf.recs === null ? <div className="skeleton" style={{ height: 160 }} />
          : !mf.connected ? <ConnectCard ctx={ctx} title="マネーフォワードと連携" />
          : mf.state === "scope" ? <ConnectCard ctx={ctx} title="マネーフォワードの再連携が必要です" again />
          : <section className="card pad muted" style={{ fontSize: 13 }}>{mf.state === "syncing" ? "取り込み中…" : "前月末の残高がありません"}</section>
      ) : (
        <>
          <div className="row wrap" style={{ gap: 12, justifyContent: "flex-end", marginBottom: -8 }}>
            <span className="muted num" style={{ fontSize: 12 }}>マネーフォワード　{fmtTime}</span>
            {mf.connected && <button type="button" className="btn btn-sm" disabled={mf.state === "syncing"} onClick={() => mf.sync(true)}>{mf.state === "syncing" ? "更新中…" : "更新"}</button>}
          </div>
          <CashTop plan={plan} />
        </>
      )}

      <section className="card pad stack" style={{gap:10}}>
        <div className="row wrap" style={{gap:10}}><h2 className="h2 grow">入金予定　{pending.length}件</h2>
          <strong className="num" style={{color:G}}>{yen(sum(pending,r=>r.amount))}</strong>
          <button className="btn btn-sm" onClick={()=>ctx.go("receivables")}>入金予定を開く</button></div>
        {pending.slice(0,4).map(r=><div className="row" key={r.docId} style={{gap:12,fontSize:13}}>
          <span className="num" style={{color:r.due<toISO(v.today)?R:INK}}>{r.due}</span><span className="grow">{r.customer}</span>
          <strong className="num">{yen(r.amount)}</strong><button className="btn btn-sm" onClick={()=>ctx.openDoc(r.docId)}>原本</button></div>)}
        {plan && <span className="muted" style={{fontSize:12}}>見込期間の請求書分（入金済を含む）{yen(sum(plan.events,r=>r.amount))}。前月末の売掛金から発行済み・発行日不明の請求額を差し引き、残りの{yen(plan.residual)}を{ml(plan.m1)}末の入金見込としています。</span>}
      </section>
      {ctx.payments.length > 0 ? (
        <>
          <div className="grid-auto" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 14 }}>
            <section className="card pad stack" style={{ gap: 10, minWidth: 0 }}>
              <div className="row" style={{ justifyContent: "space-between" }}>
                <h2 className="h2">直近の支払</h2>
                <button type="button" className="btn btn-sm" onClick={() => ctx.go("schedule")}>すべて</button>
              </div>
              {(plan?.next.length ?? 0) === 0 && <span className="muted" style={{ fontSize: 13 }}>予定はありません</span>}
              <div className="stack" style={{ gap: 0 }}>
                {plan?.next.slice(0, 5).map((e, i) => (
                  <div key={i} className="row" style={{ gap: 10, fontSize: 13, padding: "7px 0", borderBottom: "1px solid #EFEDE8" }}>
                    <span className="num muted" style={{ width: 40 }}>{md(e.d)}</span>
                    <span className="grow" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>{e.label}</span>
                    <span className={"chip " + (e.kind === "loan" ? "st-auto" : e.fixed ? "chip-fixed" : "chip-spot")} style={{ height: 20, fontSize: 11 }}>{e.kind === "loan" ? "返済" : e.fixed ? "固定" : "臨時"}</span>
                    <span className="num" style={{ width: 96, textAlign: "right", fontWeight: 600 }}>{yen(e.amount)}</span>
                  </div>
                ))}
              </div>
            </section>
            <section className="card pad stack" style={{ gap: 10, minWidth: 0 }}>
              <div className="row wrap" style={{ justifyContent: "space-between", gap: 8 }}>
                <h2 className="h2">相手先別　<span className="muted" style={{ fontWeight: 500 }}>{v.pmStart.getMonth() + 1}月</span></h2>
                <div className="seg" role="tablist" aria-label="対象月">
                  {["今月", "来月"].map((l, i) => <button key={l} type="button" role="tab" aria-selected={pm === i} onClick={() => setPm(i)}>{l}</button>)}
                </div>
              </div>
              {v.payees.length === 0 && <span className="muted" style={{ fontSize: 13 }}>支払はありません</span>}
              <div className="stack" style={{ gap: 0 }}>
                {v.payees.map(([name, amt]) => (
                  <div key={name} className="row" style={{ gap: 10, fontSize: 13, padding: "7px 0", borderBottom: "1px solid #EFEDE8" }}>
                    <span className="grow" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>{name}</span>
                    <span className="num muted" style={{ fontSize: 11 }}>{pct(amt, v.pmTotal)}</span>
                    <span className="num" style={{ width: 96, textAlign: "right", fontWeight: 600 }}>{yen(amt)}</span>
                  </div>
                ))}
              </div>
            </section>
            <section className="card pad stack" style={{ gap: 12, minWidth: 0 }}>
              <h2 className="h2">金融機関別　<span className="muted" style={{ fontWeight: 500 }}>{mLabel}</span></h2>
              {v.banks.length === 0 && <span className="muted" style={{ fontSize: 13 }}>支払はありません</span>}
              {v.banks.map(([name, amt]) => (
                <div key={name} className="stack" style={{ gap: 5 }}>
                  <div className="row" style={{ justifyContent: "space-between", fontSize: 13 }}><span style={{ fontWeight: 600 }}>{name}</span><span className="num">{yen(amt)}</span></div>
                  <div className="bar" style={{ height: 6, background: "#EEEDE9" }}><div style={{ width: pct(amt, v.banks[0][1]), background: INK }} /></div>
                </div>
              ))}
            </section>
          </div>
          <BudgetPanel ctx={ctx} />
        </>
      ) : !ctx.loading && (
        <div className="card empty" style={{ padding: 40 }}>
          <p style={{ fontSize: 15, fontWeight: 700, color: INK, margin: "0 0 12px" }}>支払予定がありません</p>
          {ctx.canWrite && <button className="btn btn-primary" type="button" onClick={() => ctx.go("invoice")}>書類を登録</button>}
        </div>
      )}
    </div>
  );
}

/** 残高見込・キャッシュフロー表・見通しグラフ */
export function CashTop({ plan }: { plan: Plan }) {
  const ml = (k: string) => `${Number(k.slice(5, 7))}月`;
  return (
    <>
      <div className="cash-top">
        <div className="stack" style={{ gap: 12 }}>
          <div className="kpi-dark">
            <span style={{ fontSize: 12, fontWeight: 600, color: "#C9CBD1" }}>{ml(plan.m1)}末の残高見込</span>
            <span className="num kpi-big" style={{ fontWeight: 700 }}>{man(plan.end1)}<span style={{ fontSize: 13, marginLeft: 4, color: "#C9CBD1", fontWeight: 500 }}>万円</span></span>
            {plan.safety > 0 && <span className="num" style={{ fontSize: 12, color: plan.end1 < plan.safety ? "#FFB4B4" : "#C9CBD1" }}>安全ラインまで {plan.end1 >= plan.safety ? "+" : ""}{man(plan.end1 - plan.safety)}万円</span>}
          </div>
          <div className="card pad stack kpi-card" style={{ gap: 8 }}>
            <span className="lbl">現預金残高　{ml(plan.base)}末</span>
            <span className="num kpi-mid" style={{ fontWeight: 700 }}>{man(plan.cash)}<span className="muted" style={{ fontSize: 13, marginLeft: 4, fontWeight: 500 }}>万円</span></span>
          </div>
        </div>
        <section className="card scroll-x" style={{ minWidth: 0 }}>
          <div className="row" style={{ padding: "16px 20px 6px" }}><h2 className="h2 grow">キャッシュフロー</h2><span className="muted" style={{ fontSize: 12 }}>単位：万円</span></div>
          <table className="tbl" style={{ fontSize: 14 }}>
            <thead>
              <tr><th rowSpan={2} /><th colSpan={3} className="r" style={{ borderRight: "1px solid #E4E2DC" }}>{ml(plan.m1)}</th><th colSpan={3} className="r">{ml(plan.m2)}</th></tr>
              <tr>{[0, 1].flatMap((n) => ["入金", "出金", "収支"].map((h, hi) => <th key={`${n}${h}`} className="r" style={n === 0 && hi === 2 ? { borderRight: "1px solid #E4E2DC" } : undefined}>{h}</th>))}</tr>
            </thead>
            <tbody>
              {SECS.map(([k, l], si) => (
                <tr key={k}>
                  <td className="nw" style={{ fontWeight: 600 }}>{l}</td>
                  {plan.cf.flatMap((m, n) => { const x = m[si], net = x.in - x.out; return [
                    <td key={`${n}i`} className="r num" style={{ color: x.in ? G : "#9A9EA8" }}>{x.in ? man(x.in) : "—"}</td>,
                    <td key={`${n}o`} className="r num" style={{ color: x.out ? INK : "#9A9EA8" }}>{x.out ? man(x.out) : "—"}</td>,
                    <td key={`${n}n`} className="r num" style={{ fontWeight: 700, color: net < 0 ? R : INK, ...(n === 0 ? { borderRight: "1px solid #E4E2DC" } : {}) }}>{x.in || x.out ? man(net) : "—"}</td>,
                  ]; })}
                </tr>
              ))}
              <tr style={{ background: "#FAF9F6" }}>
                <td style={{ fontWeight: 700 }}>合計</td>
                {plan.cf.flatMap((m, n) => { const i2 = sum(m, (x) => x.in), o2 = sum(m, (x) => x.out); return [
                  <td key={`${n}i`} className="r num" style={{ fontWeight: 700, color: G }}>{man(i2)}</td>,
                  <td key={`${n}o`} className="r num" style={{ fontWeight: 700 }}>{man(o2)}</td>,
                  <td key={`${n}n`} className="r num" style={{ fontWeight: 700, color: i2 - o2 < 0 ? R : INK, ...(n === 0 ? { borderRight: "1px solid #E4E2DC" } : {}) }}>{man(i2 - o2)}</td>,
                ]; })}
              </tr>
            </tbody>
          </table>
        </section>
      </div>
      <Outlook plan={plan} />
    </>
  );
}

/** 残高の見通し：週ごとの入金・支払・返済と残高、安全ライン */
export function Outlook({ plan }: { plan: Plan }) {
  const W = 1100, H = 250, L = 60, Rr = 12, T = 16, Bt = 28;
  const ws = plan.weeks;
  const vals = ws.flatMap((w) => [w.inc, w.pay + w.loan, w.bal]).concat(plan.safety ? [plan.safety] : []);
  const lo = Math.min(0, ...vals), hi = Math.max(1, ...vals) * 1.08;
  const y = (v: number) => T + (H - T - Bt) * (1 - (v - lo) / (hi - lo));
  const bw = (W - L - Rr) / Math.max(1, ws.length);
  const step = 10 ** Math.floor(Math.log10((hi - lo) / 4)); const tick = [1, 2, 2.5, 5, 10].map((m) => m * step).find((s) => (hi - lo) / s <= 5) ?? step;
  const ticks: number[] = []; for (let t = Math.ceil(lo / tick) * tick; t <= hi; t += tick) ticks.push(t);
  return (
    <section className="card pad stack" style={{ gap: 12 }}>
      <div className="row wrap" style={{ justifyContent: "space-between", gap: 8 }}>
        <h2 className="h2">残高の見通し　<span className="muted" style={{ fontWeight: 500 }}>{Number(plan.m1.slice(5, 7))}月〜{Number(plan.m2.slice(5, 7))}月</span></h2>
        <div className="row wrap muted" style={{ gap: 14, fontSize: 12 }}>
          <span className="row" style={{ gap: 6 }}><span style={{ width: 10, height: 10, borderRadius: 3, background: G }} />入金</span>
          <span className="row" style={{ gap: 6 }}><span style={{ width: 10, height: 10, borderRadius: 3, background: O }} />支払</span>
          <span className="row" style={{ gap: 6 }}><span style={{ width: 10, height: 10, borderRadius: 3, background: LOAN }} />返済</span>
          <span className="row" style={{ gap: 6 }}><span style={{ width: 14, height: 2, background: B }} />残高</span>
          {plan.safety > 0 && <span className="row" style={{ gap: 6 }}><span style={{ width: 14, borderTop: `2px dashed ${R}` }} />安全ライン</span>}
        </div>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="週ごとの残高の見通し" style={{ display: "block" }}>
        {ticks.map((t) => <g key={t}><line x1={L} x2={W - Rr} y1={y(t)} y2={y(t)} stroke={t === 0 ? "#C9C6BE" : "#EFEDE8"} /><text x={L - 8} y={y(t) + 4} textAnchor="end" fontSize="11" fill="#8A8E97">{man(t)}万</text></g>)}
        {ws.map((w, i) => {
          const x = L + bw * i, cw = Math.min(bw * 0.3, 26);
          return (
            <g key={i}>
              {w.inc > 0 && <rect x={x + bw / 2 - cw - 1} width={cw} y={y(w.inc)} height={y(0) - y(w.inc)} fill={G} rx={2}><title>{`入金 ${yen(w.inc)}`}</title></rect>}
              {w.pay > 0 && <rect x={x + bw / 2 + 1} width={cw} y={y(w.pay)} height={y(0) - y(w.pay)} fill={O} rx={2}><title>{`支払 ${yen(w.pay)}`}</title></rect>}
              {w.loan > 0 && <rect x={x + bw / 2 + 1} width={cw} y={y(w.pay + w.loan)} height={y(w.pay) - y(w.pay + w.loan)} fill={LOAN} rx={2}><title>{`返済 ${yen(w.loan)}`}</title></rect>}
              <text x={x + bw / 2} y={H - 8} textAnchor="middle" fontSize="11" fill="#8A8E97">{md(w.st)}</text>
            </g>
          );
        })}
        {plan.safety > 0 && <line x1={L} x2={W - Rr} y1={y(plan.safety)} y2={y(plan.safety)} stroke={R} strokeDasharray="5 4" />}
        <path d={ws.map((w, i) => `${i ? "L" : "M"}${(L + bw * i + bw / 2).toFixed(1)},${y(w.bal).toFixed(1)}`).join("")} fill="none" stroke={B} strokeWidth={2.5} strokeLinejoin="round" />
        {ws.map((w, i) => <circle key={i} cx={L + bw * i + bw / 2} cy={y(w.bal)} r={3.5} fill={plan.safety && w.bal < plan.safety ? R : B}><title>{`週末残高 ${yen(w.bal)}`}</title></circle>)}
      </svg>
    </section>
  );
}
