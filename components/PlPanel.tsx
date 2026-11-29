"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Ctx } from "./ctx";
import { sb } from "@/lib/supabase";
import { authedPost } from "@/lib/authed";
import { yen } from "@/lib/format";
import { diffRate, fmtRate, isLargeVariance, type Budget } from "@/lib/budget";
import { addMonths, median, monthlyFigures, periodOf, type MfReportRec, type MonthFig, type PlBudgetLine } from "@/lib/pl";
import { Bars, Legend, Lines } from "./Charts";
import { startMfConnect } from "./mfConnect";

const C = { blue: "#2440D8", orange: "#E8743B", green: "#1C6A3E", ink: "#17191E", grey: "#9A9EA8", red: "#9B1C1C" };
const ratio = (a: number, b: number) => (b ? a / b : null);
const p1 = (r: number | null) => (r === null ? "—" : `${(r * 100).toFixed(1)}%`);
const pt = (d: number) => (Math.abs(d) < 0.0005 ? "±0.0pt" : `${d > 0 ? "+" : "−"}${Math.abs(d * 100).toFixed(1)}pt`);
const signYen = (n: number) => `${n >= 0 ? "+" : "−"}${yen(Math.abs(n))}`;
const mm = (k: string) => `${Number(k.slice(5, 7))}月`;
const prevMonthKey = () => { const t = new Date(); return addMonths(`${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-01`, -1); };

type Bud = Record<string, { sales: number; cogs: number; personnel: number; other: number }>;

/** 経営ダッシュボード：マネーフォワードの推移表（前月末まで）と損益予算の比較 */
export default function PlPanel({ ctx }: { ctx: Ctx }) {
  const [recs, setRecs] = useState<MfReportRec[] | null>(null);
  const [state, setState] = useState<"idle" | "syncing" | "scope" | "error">("idle");
  const [err, setErr] = useState("");
  const [sel, setSel] = useState<string | null>(null);
  const [budget, setBudget] = useState<Budget | null>(null);
  const [bud, setBud] = useState<Bud>({});
  const connected = ctx.mf?.status === "connected";

  const load = useCallback(async () => {
    const { data } = await sb().from("mf_reports").select("report_type,period_start,period_end,fiscal_year,payload,fetched_at").eq("company_id", ctx.company.id);
    setRecs((data as MfReportRec[]) ?? []);
  }, [ctx.company.id]);

  const sync = useCallback(async (force: boolean) => {
    setState("syncing");
    const r = await authedPost<{ fresh?: boolean; code?: string }>("/api/mf/reports", { companyId: ctx.company.id, force });
    if (r.ok) { setState("idle"); if (!r.fresh) await load(); }
    else { setState(r.code === "scope" ? "scope" : "error"); setErr(r.error ?? ""); }
  }, [ctx.company.id, load]);

  useEffect(() => { setRecs(null); setSel(null); load(); }, [load]);
  useEffect(() => { if (connected) sync(false); }, [connected, sync]);

  const figs = useMemo(() => monthlyFigures(recs ?? []), [recs]);
  const last = useMemo(() => {
    const pm = prevMonthKey();
    return [...figs.values()].filter((f) => f.hasPl && f.month <= pm).map((f) => f.month).sort().pop() ?? null;
  }, [figs]);
  const month = sel ?? last;
  const period = useMemo(() => (month && recs ? periodOf(recs, month) : null), [recs, month]);
  const months = useMemo(() => (period ? Array.from({ length: 12 }, (_, i) => addMonths(period.start, i)).filter((k) => k <= period.end) : []), [period]);
  const avail = useMemo(() => months.filter((k) => k <= prevMonthKey() && figs.get(k)?.hasPl), [months, figs]);
  const fy = period ? Number(period.start.slice(0, 4)) : null;

  useEffect(() => {
    if (fy === null) return;
    let alive = true;
    (async () => {
      const { data } = await sb().from("budgets").select("*").eq("company_id", ctx.company.id).eq("fiscal_year", fy).order("updated_at", { ascending: false });
      const list = (data as Budget[]) ?? [];
      // 損益予算が入っている予算（承認済みを優先）
      const ids = list.map((b) => b.id);
      const { data: ls } = ids.length ? await sb().from("budget_pl_lines").select("budget_id,item,month,amount").in("budget_id", ids) : { data: [] };
      const rows = (ls as (PlBudgetLine & { budget_id: string })[]) ?? [];
      const withPl = list.filter((b) => rows.some((r) => r.budget_id === b.id));
      const b = withPl.find((x) => x.status === "approved") ?? withPl[0] ?? null;
      const m: Bud = {};
      for (const r of rows.filter((x) => x.budget_id === b?.id)) {
        const k = r.month.slice(0, 10);
        m[k] = m[k] ?? { sales: 0, cogs: 0, personnel: 0, other: 0 };
        m[k][r.item] += Number(r.amount);
      }
      if (alive) { setBudget(b); setBud(m); }
    })();
    return () => { alive = false; };
  }, [ctx.company.id, fy]);

  if (!connected && !(recs && recs.length)) return <ConnectCard ctx={ctx} title="マネーフォワードと連携" />;
  if (state === "scope" && !(recs && recs.length)) return <ConnectCard ctx={ctx} title="マネーフォワードの再連携が必要です" again />;
  if (recs === null || (!month && state === "syncing")) return <div className="skeleton" style={{ height: 360 }} />;
  if (!month || !period) {
    return (
      <section className="card pad row wrap" style={{ gap: 12 }}>
        <span className="grow" style={{ fontWeight: 600 }}>{state === "error" ? err || "取り込めませんでした" : "前月までの損益データがありません"}</span>
        {connected && <button type="button" className="btn btn-sm" onClick={() => sync(true)}>更新</button>}
      </section>
    );
  }

  return <View ctx={ctx} figs={figs} month={month} months={months} avail={avail} fy={fy!} bud={bud} budget={budget}
    fetched={(recs ?? []).map((r) => r.fetched_at).sort().pop() ?? null} state={state} onSel={setSel} onSync={() => sync(true)} connected={connected} />;
}

function View({ ctx, figs, month, months, avail, fy, bud, budget, fetched, state, onSel, onSync, connected }: {
  ctx: Ctx; figs: Map<string, MonthFig>; month: string; months: string[]; avail: string[]; fy: number; bud: Bud; budget: Budget | null;
  fetched: string | null; state: string; onSel: (m: string) => void; onSync: () => void; connected: boolean;
}) {
  const v = useMemo(() => {
    const f = figs.get(month)!;
    const pm = figs.get(addMonths(month, -1));
    const ly = figs.get(addMonths(month, -12));
    const ytd = avail.filter((k) => k <= month).map((k) => figs.get(k)!);
    const S = (g: (x: MonthFig) => number) => ytd.reduce((s, x) => s + g(x), 0);
    const repay = (k: string) => { const a = figs.get(addMonths(k, -1))?.debt, b = figs.get(k)?.debt; return a != null && b != null ? Math.max(0, a - b) : 0; };
    const fcf = f.ord + f.dep - repay(month);
    const fcfYtd = ytd.reduce((s, x) => s + x.ord + x.dep - repay(x.month), 0);
    const annual = ((S((x) => x.ord) + S((x) => x.dep)) * 12) / Math.max(1, ytd.length);
    const years = f.debt && annual > 0 ? f.debt / annual : f.debt ? null : 0;
    const avg = { cost: ratio(S((x) => x.cogs), S((x) => x.sales)), gross: ratio(S((x) => x.gross), S((x) => x.sales)), labor: ratio(S((x) => x.personnel), S((x) => x.gross)) };
    const b = bud[month];
    const bOp = b ? b.sales - b.cogs - b.personnel - b.other : null;
    const bY = Object.entries(bud).filter(([k]) => k >= months[0] && k <= month).map(([, x]) => x);
    const bYS = (g: (x: Bud[string]) => number) => bY.reduce((s, x) => s + g(x), 0);
    // 突発的な費用：その科目の過去12か月（計上のあった月）の中央値より 20% 以上かつ10万円以上多い
    const spikes = Object.entries(f.expenses).map(([name, amt]) => {
      const hist = Array.from({ length: 12 }, (_, i) => figs.get(addMonths(month, -1 - i))?.expenses[name] ?? 0).filter((x) => x > 0);
      const med = median(hist);
      return { name, amt, med, inc: amt - med, ok: hist.length >= 2 && med > 0 && isLargeVariance(amt, med) && amt > med };
    }).filter((x) => x.ok).sort((a, c) => c.inc - a.inc).slice(0, 3);
    return { f, pm, ly, fcf, fcfYtd, years, avg, b, bOp, bY: bY.length ? bYS : null, S, spikes };
  }, [figs, month, avail, bud, months]);

  const { f, pm, ly, b, bOp, avg } = v;
  const r = { cost: ratio(f.cogs, f.sales), gross: ratio(f.gross, f.sales), labor: ratio(f.personnel, f.gross) };
  const bR = b ? { cost: ratio(b.cogs, b.sales), gross: ratio(b.sales - b.cogs, b.sales), labor: ratio(b.personnel, b.sales - b.cogs) } : null;
  const cashDiff = f.cash != null && pm?.cash != null ? f.cash - pm.cash : null;

  const sentence = [
    `売上 ${yen(f.sales)}${b ? `　予算比 ${fmtRate(diffRate(f.sales, b.sales))}` : ""}`,
    `営業利益 ${yen(f.op)}${bOp !== null ? `　予算差 ${signYen(f.op - bOp)}` : ""}`,
    ...(cashDiff !== null ? [`現金・預金 前月比 ${signYen(cashDiff)}`] : []),
    ...(v.spikes[0] ? [`突発的な費用 ${v.spikes[0].name} ${signYen(v.spikes[0].inc)}`] : []),
  ].join("　/　");

  const labels = months.map(mm);
  const si = months.indexOf(month);
  const series = (g: (x: MonthFig) => number | null) => months.map((k) => (avail.includes(k) ? g(figs.get(k)!) : null));
  const fmtTime = fetched ? new Date(fetched).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="row wrap" style={{ gap: 12, justifyContent: "space-between" }}>
        <div className="seg" role="tablist" aria-label="対象月" style={{ maxWidth: "100%", overflowX: "auto" }}>
          {avail.map((k) => <button key={k} type="button" role="tab" aria-selected={k === month} onClick={() => onSel(k)}>{mm(k)}</button>)}
        </div>
        <div className="row muted" style={{ gap: 10, fontSize: 12 }}>
          {state === "scope" ? <span style={{ color: C.red, fontWeight: 600 }}>再連携が必要です</span> : <span className="num">マネーフォワード　{fmtTime}</span>}
          {state === "scope" && ctx.isOwner && <button type="button" className="btn btn-sm btn-primary" onClick={() => startMfConnect(ctx)}>再連携</button>}
          {connected && <button type="button" className="btn btn-sm" disabled={state === "syncing"} onClick={onSync}>{state === "syncing" ? "更新中…" : "更新"}</button>}
        </div>
      </div>

      <section className="card pad" style={{ fontSize: 15, fontWeight: 600, lineHeight: 1.7 }}>
        <span className="muted" style={{ marginRight: 12 }}>{mm(month)}</span>{sentence}
      </section>

      <div className="grid-auto" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))", gap: 12 }}>
        <Kpi label="売上" value={yen(f.sales)}
          lines={[b && `予算 ${yen(b.sales)}　${fmtRate(diffRate(f.sales, b.sales))}`, ly?.hasPl && `前年同月 ${fmtRate(diffRate(f.sales, ly.sales))}`, pm?.hasPl && `前月 ${signYen(f.sales - pm.sales)}`]}
          flag={b && f.sales < b.sales && isLargeVariance(f.sales, b.sales) ? "予算未達" : null} />
        <Kpi label="原価率" value={p1(r.cost)}
          lines={[`原価 ${yen(f.cogs)}`, bR && r.cost !== null && bR.cost !== null && `予算 ${p1(bR.cost)}　${pt(r.cost - bR.cost)}`, r.cost !== null && avg.cost !== null && `平均 ${p1(avg.cost)}　${pt(r.cost - avg.cost)}`]}
          flag={r.cost !== null && avg.cost !== null && r.cost - avg.cost > 0.005 ? "平均より高い" : null} />
        <Kpi label="粗利率" value={p1(r.gross)}
          lines={[`粗利 ${yen(f.gross)}`, bR && r.gross !== null && bR.gross !== null && `予算 ${p1(bR.gross)}　${pt(r.gross - bR.gross)}`, r.gross !== null && avg.gross !== null && `平均 ${p1(avg.gross)}　${pt(r.gross - avg.gross)}`]}
          flag={r.gross !== null && avg.gross !== null && avg.gross - r.gross > 0.005 ? "平均より低い" : null} />
        <Kpi label="労働分配率" value={p1(r.labor)}
          lines={[`人件費 ${yen(f.personnel)}`, bR && r.labor !== null && bR.labor !== null && `予算 ${p1(bR.labor)}　${pt(r.labor - bR.labor)}`, r.labor !== null && avg.labor !== null && `平均 ${p1(avg.labor)}　${pt(r.labor - avg.labor)}`]}
          flag={r.labor !== null && avg.labor !== null && r.labor - avg.labor > 0.005 ? "平均より高い" : null} />
        <Kpi label="営業利益" value={yen(f.op)}
          lines={[bOp !== null && `予算 ${yen(bOp)}　${signYen(f.op - bOp)}`, `累計 ${yen(v.S((x) => x.op))}`, ly?.hasPl && `前年同月 ${signYen(f.op - ly.op)}`]}
          flag={bOp !== null && f.op < bOp && isLargeVariance(f.op, bOp) ? "予算未達" : null} />
        <Kpi label="フリーキャッシュフロー" value={yen(v.fcf)} lines={[`累計 ${yen(v.fcfYtd)}`, `経常利益 ${yen(f.ord)}　減価償却 ${yen(f.dep)}`]} />
        <Kpi label="現金・預金" value={f.cash != null ? yen(f.cash) : "—"} lines={[cashDiff !== null && `前月比 ${signYen(cashDiff)}`]} />
        <Kpi label="債務償還年数" value={v.years === null ? "—" : `${v.years.toFixed(2)}年`} lines={[f.debt != null && `借入残高 ${yen(f.debt)}`]}
          flag={v.years !== null && v.years >= 10 ? "10年以上" : null} gauge={v.years} />
      </div>

      <BudgetTable ctx={ctx} month={month} fy={fy} budget={budget} b={b} f={f} ytd={v.S} bYtd={v.bY} />

      <div className="grid-auto" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))" }}>
        <section className="card pad stack" style={{ gap: 12, minWidth: 0 }}>
          <div className="row wrap" style={{ justifyContent: "space-between", gap: 8 }}>
            <h2 className="h2">売上と原価</h2>
            <Legend items={[{ name: "売上", color: C.blue }, { name: "原価", color: C.orange }, ...(Object.keys(bud).length ? [{ name: "売上予算", color: C.ink, dash: true }] : [])]} />
          </div>
          <Bars labels={labels} sel={si} aria="月別の売上と原価"
            bars={[{ name: "売上", color: C.blue, values: series((x) => x.sales) }, { name: "原価", color: C.orange, values: series((x) => x.cogs) }]}
            line={Object.keys(bud).length ? { name: "売上予算", color: C.ink, dash: true, values: months.map((k) => bud[k]?.sales ?? null) } : undefined} />
        </section>
        <section className="card pad stack" style={{ gap: 12, minWidth: 0 }}>
          <div className="row wrap" style={{ justifyContent: "space-between", gap: 8 }}>
            <h2 className="h2">利益率</h2>
            <Legend items={[{ name: "粗利率", color: C.green }, { name: "原価率", color: C.orange }, { name: "労働分配率", color: C.blue }]} />
          </div>
          <Lines labels={labels} sel={si} aria="粗利率・原価率・労働分配率の推移" fmt={(x) => `${Math.round(x * 100)}%`} pad={0.02}
            series={[{ name: "粗利率", color: C.green, values: series((x) => ratio(x.gross, x.sales)) }, { name: "原価率", color: C.orange, values: series((x) => ratio(x.cogs, x.sales)) }, { name: "労働分配率", color: C.blue, values: series((x) => ratio(x.personnel, x.gross)) }]} />
        </section>
      </div>

      <section className="card pad stack" style={{ gap: 12 }}>
        <div className="row wrap" style={{ justifyContent: "space-between", gap: 8 }}>
          <h2 className="h2">現金・預金と借入残高</h2>
          <Legend items={[{ name: "現金・預金", color: C.blue }, { name: "借入残高", color: C.grey }]} />
        </div>
        <Lines labels={labels} sel={si} aria="現金・預金と借入残高の推移" W={1280}
          series={[{ name: "現金・預金", color: C.blue, values: series((x) => x.cash) }, { name: "借入残高", color: C.grey, values: series((x) => x.debt) }]} />
      </section>

      {v.spikes.length > 0 && (
        <section className="card scroll-x">
          <h2 className="h2" style={{ padding: "18px 22px 10px" }}>突発的な費用</h2>
          <table className="tbl">
            <thead><tr><th>科目</th><th className="r">{mm(month)}</th><th className="r">平常月</th><th className="r">増加</th></tr></thead>
            <tbody>
              {v.spikes.map((s) => (
                <tr key={s.name}>
                  <td style={{ fontWeight: 600 }}>{s.name}</td>
                  <td className="r num">{yen(s.amt)}</td>
                  <td className="r num muted">{yen(s.med)}</td>
                  <td className="r num" style={{ color: C.red, fontWeight: 700 }}>{signYen(s.inc)}<span className="muted" style={{ fontWeight: 500, marginLeft: 8 }}>{(s.amt / s.med).toFixed(1)}倍</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}

/** 未連携・再連携のときの案内。ボタンでそのままマネーフォワードの許可画面へ */
function ConnectCard({ ctx, title, again }: { ctx: Ctx; title: string; again?: boolean }) {
  const [busy, setBusy] = useState(false);
  return (
    <section className="card row wrap" style={{ gap: 16, padding: "22px 24px", borderColor: "#C9D1F6", background: "#F7F8FE" }}>
      <div className="stack grow" style={{ gap: 4, minWidth: 220 }}>
        <span style={{ fontSize: 16, fontWeight: 700 }}>{title}</span>
        <span className="muted" style={{ fontSize: 13 }}>{ctx.isOwner ? "損益・資金・予算実績を表示します" : "オーナーが連携できます"}</span>
      </div>
      {ctx.isOwner && (
        <button type="button" className="btn btn-primary" disabled={busy} onClick={async () => { setBusy(true); await startMfConnect(ctx); setBusy(false); }}>
          {busy ? "移動中…" : again ? "再連携する" : "連携する"}
        </button>
      )}
    </section>
  );
}

function Kpi({ label, value, lines, flag, gauge }: { label: string; value: string; lines: (string | false | null | undefined | 0)[]; flag?: string | null; gauge?: number | null }) {
  const warn = !!flag;
  return (
    <div className="card pad stack kpi-card" style={{ gap: 6, ...(warn ? { borderColor: "#F2C4C4", background: "#FFF7F7" } : {}) }}>
      <div className="row" style={{ justifyContent: "space-between", gap: 8 }}>
        <span className="lbl">{label}</span>
        {flag && <span className="chip st-err">{flag}</span>}
      </div>
      <span className="num kpi-mid" style={{ fontWeight: 700, color: warn ? C.red : C.ink }}>{value}</span>
      {gauge !== undefined && gauge !== null && (
        <div style={{ position: "relative", height: 6, borderRadius: 999, background: "linear-gradient(90deg,#DDEFE4 0 30%,#FBF0D4 30% 60%,#F8DADA 60% 100%)", margin: "4px 0" }}>
          <span style={{ position: "absolute", left: `${Math.min(100, (gauge / 10) * 100)}%`, top: -4, width: 2, height: 14, background: C.ink, borderRadius: 1 }} />
        </div>
      )}
      <div className="stack muted num" style={{ gap: 2, fontSize: 12 }}>
        {lines.filter(Boolean).map((l, i) => <span key={i}>{l}</span>)}
      </div>
    </div>
  );
}

function BudgetTable({ ctx, month, fy, budget, b, f, ytd, bYtd }: {
  ctx: Ctx; month: string; fy: number; budget: Budget | null; b: Bud[string] | undefined; f: MonthFig;
  ytd: (g: (x: MonthFig) => number) => number; bYtd: ((g: (x: Bud[string]) => number) => number) | null;
}) {
  if (!budget) {
    return (
      <section className="card pad row wrap" style={{ gap: 12 }}>
        <h2 className="h2 grow">予算実績</h2>
        <span className="muted" style={{ fontSize: 13 }}>{fy}年度の損益予算がありません</span>
        {ctx.canWrite && <button type="button" className="btn btn-sm btn-primary" onClick={() => ctx.go("budget")}>作成</button>}
      </section>
    );
  }
  const z = { sales: 0, cogs: 0, personnel: 0, other: 0 };
  const bm = b ?? z;
  const by = (g: (x: Bud[string]) => number) => (bYtd ? bYtd(g) : 0);
  const rows: [string, number, number, number, number, boolean, boolean][] = [
    ["売上高", bm.sales, f.sales, by((x) => x.sales), ytd((x) => x.sales), true, false],
    ["売上原価", bm.cogs, f.cogs, by((x) => x.cogs), ytd((x) => x.cogs), false, false],
    ["売上総利益", bm.sales - bm.cogs, f.gross, by((x) => x.sales - x.cogs), ytd((x) => x.gross), true, true],
    ["人件費", bm.personnel, f.personnel, by((x) => x.personnel), ytd((x) => x.personnel), false, false],
    ["その他経費", bm.other, f.other, by((x) => x.other), ytd((x) => x.other), false, false],
    ["営業利益", bm.sales - bm.cogs - bm.personnel - bm.other, f.op, by((x) => x.sales - x.cogs - x.personnel - x.other), ytd((x) => x.op), true, true],
  ];
  const cell = (bv: number, av: number, up: boolean) => {
    const d = av - bv, bad = up ? d < 0 : d > 0;
    const color = isLargeVariance(av, bv) ? (bad ? C.red : C.green) : undefined;
    return (
      <>
        <td className="r num muted">{yen(bv)}</td>
        <td className="r num">{yen(av)}</td>
        <td className="r num" style={{ color, fontWeight: color ? 700 : 500 }}>{signYen(d)}</td>
        <td className="r num" style={{ color, fontSize: 12 }}>{bv ? fmtRate(diffRate(av, bv)) : "—"}</td>
      </>
    );
  };
  return (
    <section className="card scroll-x">
      <div className="row wrap" style={{ padding: "18px 22px 10px", gap: 10 }}>
        <h2 className="h2 grow">予算実績</h2>
        <span className="muted" style={{ fontSize: 12 }}>{budget.name}</span>
        {budget.status !== "approved" && <span className="chip st-wait">下書き</span>}
        <button type="button" className="btn btn-sm" onClick={() => ctx.go("budget")}>予算</button>
      </div>
      <table className="tbl">
        <thead>
          <tr><th rowSpan={2} /><th colSpan={4} className="r" style={{ borderRight: "1px solid #E4E2DC" }}>{mm(month)}</th><th colSpan={4} className="r">累計</th></tr>
          <tr><th className="r">予算</th><th className="r">実績</th><th className="r">差異</th><th className="r" style={{ borderRight: "1px solid #E4E2DC" }}>比</th><th className="r">予算</th><th className="r">実績</th><th className="r">差異</th><th className="r">比</th></tr>
        </thead>
        <tbody>
          {rows.map(([n, bv, av, byv, ayv, up, total]) => (
            <tr key={n} style={total ? { background: "#FAF9F6" } : undefined}>
              <td className="nw" style={{ fontWeight: total ? 700 : 600 }}>{n}</td>
              {cell(bv, av, up)}
              {cell(byv, ayv, up)}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
