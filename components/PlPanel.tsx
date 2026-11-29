"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Ctx } from "./ctx";
import { sb } from "@/lib/supabase";
import { authedPost } from "@/lib/authed";
import { isLargeVariance, type Budget } from "@/lib/budget";
import { addMonths, median, monthlyFigures, periodOf, type MfReportRec, type MonthFig, type PlBudgetLine, type PlItem } from "@/lib/pl";
import { Bars, Legend, Lines } from "./Charts";
import { startMfConnect } from "./mfConnect";

const C = { blue: "#2440D8", orange: "#E8743B", green: "#1C6A3E", ink: "#17191E", grey: "#9A9EA8", red: "#C0262D", mute: "#6B6F78" };
const mm = (k: string) => `${Number(k.slice(5, 7))}月`;
const prevMonthKey = () => { const t = new Date(); return addMonths(`${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-01`, -1); };

type BudM = Record<PlItem, number>;
type Bud = Record<string, BudM>;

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
        m[k] = m[k] ?? { sales: 0, cogs: 0, personnel: 0, other: 0, nonop: 0, tax: 0, cash: 0 };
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

/* ---------- 表示用 ---------- */
type Item = { k: string; n: string; up: boolean; ratio?: boolean; stock?: boolean; total?: boolean };
const ITEMS: Item[] = [
  { k: "s", n: "売上", up: true }, { k: "c", n: "売上原価", up: false }, { k: "g", n: "売上総利益", up: true, total: true },
  { k: "gr", n: "粗利益率", up: true, ratio: true }, { k: "x", n: "販管費", up: false }, { k: "o", n: "営業利益", up: true, total: true },
  { k: "r", n: "経常利益", up: true, total: true }, { k: "ni", n: "当期純利益", up: true, total: true }, { k: "cf", n: "CF残高", up: true, stock: true },
];
type Vals = Record<string, number | null>;
const th = (v: number) => `${v < 0 ? "△" : ""}${Math.abs(Math.round(v / 1000)).toLocaleString("ja-JP")}`;
const thd = (v: number) => `${v < 0 ? "△" : "+"}${Math.abs(Math.round(v / 1000)).toLocaleString("ja-JP")}`;
const rate = (a: number, b: number) => { const r = ((a - b) / Math.abs(b)) * 100; return `${r < 0 ? "△" : "+"}${Math.abs(r).toFixed(1)}%`; };
const ptd = (a: number, b: number) => `${a - b < 0 ? "△" : "+"}${Math.abs(a - b).toFixed(1)}pt`;
const tone = (it: Item, a: number, b: number) => (a === b ? C.mute : (it.up ? a < b : a > b) ? C.red : C.green);
const showV = (it: Item, v: number | null) => (v === null ? "—" : it.ratio ? `${v.toFixed(1)}%` : th(v));
const showD = (it: Item, a: number | null, b: number | null) => (a === null || b === null ? "" : it.ratio ? ptd(a, b) : thd(a - b));
const showR = (it: Item, a: number | null, b: number | null) => (a === null || b === null || it.ratio || !b ? "—" : rate(a, b));

function fromFigs(fs: MonthFig[], last: MonthFig | undefined): Vals | null {
  if (!fs.length || !last) return null;
  const S = (g: (x: MonthFig) => number) => fs.reduce((t, x) => t + g(x), 0);
  const s = S((x) => x.sales), g = S((x) => x.gross);
  return { s, c: S((x) => x.cogs), g, gr: s ? (g / s) * 100 : null, x: S((x) => x.sga), o: S((x) => x.op), r: S((x) => x.ord), ni: S((x) => x.ni), cf: last.cash };
}
function fromBud(bs: BudM[], last: BudM | undefined): Vals | null {
  if (!bs.length) return null;
  const S = (g: (x: BudM) => number) => bs.reduce((t, x) => t + g(x), 0);
  const s = S((x) => x.sales), c = S((x) => x.cogs), x = S((v) => v.personnel + v.other), o = s - c - x, r = o + S((v) => v.nonop);
  return { s, c, g: s - c, gr: s ? ((s - c) / s) * 100 : null, x, o, r, ni: r - S((v) => v.tax), cf: last?.cash ? last.cash : null };
}

function View({ ctx, figs, month, months, avail, fy, bud, budget, fetched, state, onSel, onSync, connected }: {
  ctx: Ctx; figs: Map<string, MonthFig>; month: string; months: string[]; avail: string[]; fy: number; bud: Bud; budget: Budget | null;
  fetched: string | null; state: string; onSel: (m: string) => void; onSync: () => void; connected: boolean;
}) {
  const [cmp, setCmp] = useState<"b" | "l">("b");
  const v = useMemo(() => {
    const ytdKeys = avail.filter((k) => k <= month);
    const lyKeys = ytdKeys.map((k) => addMonths(k, -12)).filter((k) => figs.get(k)?.hasPl);
    const f = figs.get(month)!;
    const ly = figs.get(addMonths(month, -12));
    const A = { m: fromFigs([f], f)!, y: fromFigs(ytdKeys.map((k) => figs.get(k)!), f)! };
    const bKeys = ytdKeys.filter((k) => bud[k]);
    const B = { m: bud[month] ? fromBud([bud[month]], bud[month]) : null, y: bKeys.length ? fromBud(bKeys.map((k) => bud[k]), bud[month]) : null };
    const L = { m: ly?.hasPl ? fromFigs([ly], ly) : null, y: lyKeys.length ? fromFigs(lyKeys.map((k) => figs.get(k)!), ly) : null };
    // 突発的な費用：その科目の過去12か月（計上のあった月）の中央値より 20% 以上かつ10万円以上多い
    const spikes = Object.entries(f.expenses).map(([name, amt]) => {
      const hist = Array.from({ length: 12 }, (_, i) => figs.get(addMonths(month, -1 - i))?.expenses[name] ?? 0).filter((x) => x > 0);
      const med = median(hist);
      return { name, amt, med, inc: amt - med, ok: hist.length >= 2 && med > 0 && isLargeVariance(amt, med) && amt > med };
    }).filter((x) => x.ok).sort((a, c) => c.inc - a.inc).slice(0, 3);
    return { A, B, L, spikes, first: ytdKeys[0] };
  }, [figs, month, avail, bud]);

  const { A, B, L } = v;
  const base = B.m ? B : L; // 概況は予算があれば予算と、なければ前年と比べる
  const baseLbl = B.m ? "予算" : "前年";
  const it = (k: string) => ITEMS.find((x) => x.k === k)!;
  const bad = (k: string) => { const a = A.m[k], b = base.m?.[k]; return a != null && b != null && b !== 0 && tone(it(k), a, b) === C.red && isLargeVariance(a, b); };
  const status = !base.m ? null : bad("s") || bad("o") ? "要注意" : "順調";
  const labels = months.map(mm);
  const si = months.indexOf(month);
  const series = (g: (x: MonthFig) => number | null) => months.map((k) => (avail.includes(k) ? g(figs.get(k)!) : null));
  const fmtTime = fetched ? new Date(fetched).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
  const period = `${mm(v.first)}〜${mm(month)}`;
  const tbl = cmp === "b" ? B : L;
  const lbl = cmp === "b" ? "予算" : "前年";

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="row wrap" style={{ gap: 12, justifyContent: "space-between" }}>
        <div className="seg" role="tablist" aria-label="対象月" style={{ maxWidth: "100%", overflowX: "auto" }}>
          {avail.map((k) => <button key={k} type="button" role="tab" aria-selected={k === month} onClick={() => onSel(k)}>{mm(k)}</button>)}
        </div>
        <div className="row muted" style={{ gap: 10, fontSize: 12 }}>
          {state === "scope" ? <span style={{ color: C.red, fontWeight: 600 }}>再連携が必要です</span> : <span className="num">マネーフォワード　{fmtTime}</span>}
          {state === "scope" && ctx.isOwner && <button type="button" className="btn btn-sm btn-primary" onClick={() => startMfConnect(ctx)}>再連携</button>}
          {connected && state !== "scope" && <button type="button" className="btn btn-sm" disabled={state === "syncing"} onClick={onSync}>{state === "syncing" ? "更新中…" : "更新"}</button>}
        </div>
      </div>

      <section className="card exec-top" style={{ padding: "22px 26px" }}>
        <div className="stack" style={{ gap: 10 }}>
          <div className="row" style={{ gap: 10 }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: C.mute }}>{month.slice(0, 4)}年{mm(month)}　概況</span>
            {status && <span className={"chip " + (status === "要注意" ? "st-err" : "st-ok")}>{status}</span>}
          </div>
          <div className="stack" style={{ gap: 6, fontSize: 14 }}>
            {[
              ["売上", it("s")], ["営業利益", it("o")], ["粗利益率", it("gr")],
            ].map(([n, x]) => {
              const i = x as Item, a = A.m[i.k], b = base.m?.[i.k] ?? null;
              const txt = a === null || b === null ? "—" : `${baseLbl} ${i.ratio ? ptd(a, b) : showR(i, a, b)}`;
              return <div key={n as string} className="row" style={{ justifyContent: "space-between", borderBottom: "1px solid #EFEDE8", paddingBottom: 6 }}><span style={{ fontWeight: 600 }}>{n as string}</span><span className="num" style={{ fontWeight: 700, color: a !== null && b !== null ? tone(i, a, b) : C.mute }}>{txt}</span></div>;
            })}
            <div className="row" style={{ justifyContent: "space-between", borderBottom: "1px solid #EFEDE8", paddingBottom: 6 }}><span style={{ fontWeight: 600 }}>CF残高</span><span className="num" style={{ fontWeight: 700 }}>{A.m.cf != null ? `${Math.round(A.m.cf / 10000).toLocaleString("ja-JP")}万円` : "—"}</span></div>
          </div>
        </div>
        <Comment ctx={ctx} month={month} A={A} B={B} L={L} />
      </section>

      <div className="grid-auto" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))", gap: 12 }}>
        {["s", "g", "o", "cf"].map((k) => {
          const i = it(k), a = A.m[k], ya = A.y[k];
          const chip = (lb: string, b: number | null | undefined) => {
            if (a == null || b == null || b === 0) return <span className="chip st-auto">{lb} —</span>;
            const c = tone(i, a, b);
            return <span className="chip" style={{ background: c === C.red ? "#FCE8E8" : c === C.green ? "#E3F3EA" : "#EEEDE9", color: c }}>{lb} {showR(i, a, b)}</span>;
          };
          const yb = B.y?.[k];
          return (
            <div key={k} className="card stack kpi-card" style={{ gap: 8, padding: "18px 20px" }}>
              <span style={{ fontSize: 13, fontWeight: 700, color: C.mute }}>{i.n}</span>
              <span className="row" style={{ alignItems: "baseline", gap: 6 }}>
                <span className="num kpi-big" style={{ fontWeight: 700, color: a != null && a < 0 ? C.red : C.ink }}>{showV(i, a)}</span>
                <span className="muted" style={{ fontSize: 12 }}>千円</span>
              </span>
              <div className="row wrap num" style={{ gap: 6 }}>{chip("予算", B.m?.[k])}{chip("前年", L.m?.[k])}</div>
              <div className="muted num" style={{ fontSize: 12, borderTop: "1px solid #EFEDE8", paddingTop: 8 }}>
                {i.stock ? `${mm(month)}末残高` : `累計 ${showV(i, ya)}`}
                {!i.stock && ya != null && yb != null && yb !== 0 && <span style={{ color: tone(i, ya, yb), fontWeight: 600, marginLeft: 10 }}>予算 {showR(i, ya, yb)}</span>}
              </div>
            </div>
          );
        })}
      </div>

      <div className="row wrap" style={{ gap: 12, marginTop: 8 }}>
        <h2 style={{ fontSize: 18, fontWeight: 700 }}>損益の比較</h2>
        <div className="seg" role="tablist" aria-label="比較">
          {([["b", "予算"], ["l", "前年同月"]] as const).map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={cmp === k} onClick={() => setCmp(k)}>{l}</button>)}
        </div>
        <span className="grow" />
        {cmp === "b" && budget && <span className="muted" style={{ fontSize: 12 }}>{budget.name}</span>}
        {cmp === "b" && budget && budget.status !== "approved" && <span className="chip st-wait">下書き</span>}
        <span className="muted" style={{ fontSize: 12 }}>単位：千円</span>
      </div>
      {cmp === "b" && !budget ? (
        <section className="card pad row wrap" style={{ gap: 12 }}>
          <span className="grow muted" style={{ fontSize: 13 }}>{fy}年度の損益予算がありません</span>
          {ctx.canWrite && <button type="button" className="btn btn-sm btn-primary" onClick={() => ctx.go("budget")}>作成</button>}
        </section>
      ) : (
        <div className="grid-auto" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(440px, 1fr))", gap: 14 }}>
          <CmpTable title={`当月　${mm(month)}`} a={A.m} b={tbl.m} lbl={lbl} />
          <CmpTable title={`累計　${period}`} a={A.y} b={tbl.y} lbl={lbl} />
        </div>
      )}

      <div className="grid-auto" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))", marginTop: 8 }}>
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
            <h2 className="h2">現金・預金と借入残高</h2>
            <Legend items={[{ name: "現金・預金", color: C.blue }, { name: "借入残高", color: C.grey }]} />
          </div>
          <Lines labels={labels} sel={si} aria="現金・預金と借入残高の推移"
            series={[{ name: "現金・預金", color: C.blue, values: series((x) => x.cash) }, { name: "借入残高", color: C.grey, values: series((x) => x.debt) }]} />
        </section>
      </div>

      {v.spikes.length > 0 && (
        <section className="card scroll-x">
          <div className="row" style={{ padding: "18px 22px 10px" }}><h2 className="h2 grow">突発的な費用</h2><span className="muted" style={{ fontSize: 12 }}>単位：千円</span></div>
          <table className="tbl">
            <thead><tr><th>科目</th><th className="r">{mm(month)}</th><th className="r">平常月</th><th className="r">増加</th><th className="r">倍率</th></tr></thead>
            <tbody>
              {v.spikes.map((s) => (
                <tr key={s.name}>
                  <td style={{ fontWeight: 600 }}>{s.name}</td>
                  <td className="r num" style={{ fontWeight: 700 }}>{th(s.amt)}</td>
                  <td className="r num muted">{th(s.med)}</td>
                  <td className="r num" style={{ color: C.red, fontWeight: 700 }}>{thd(s.inc)}</td>
                  <td className="r num muted">{(s.amt / s.med).toFixed(1)}倍</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}

function CmpTable({ title, a, b, lbl }: { title: string; a: Vals; b: Vals | null; lbl: string }) {
  return (
    <section className="card scroll-x" style={{ overflow: "hidden" }}>
      <div style={{ padding: "12px 18px", background: C.ink, color: "#FFFFFF", fontWeight: 700, fontSize: 14, textAlign: "center" }}>{title}</div>
      <table className="tbl" style={{ fontSize: 14 }}>
        <thead><tr><th /><th className="r">{lbl}</th><th className="r">実績</th><th className="r">増減額</th><th className="r">{lbl}比</th></tr></thead>
        <tbody>
          {ITEMS.map((i) => {
            const x = a[i.k], y = b?.[i.k] ?? null;
            const c = x !== null && y !== null ? tone(i, x, y) : C.mute;
            return (
              <tr key={i.k} style={i.total ? { background: "#FFF6EF" } : undefined}>
                <td className="nw" style={{ fontWeight: i.total ? 700 : 500 }}>{i.n}</td>
                <td className="r num muted">{showV(i, y)}</td>
                <td className="r num" style={{ fontWeight: 700, color: x !== null && x < 0 ? C.red : C.ink }}>{showV(i, x)}</td>
                <td className="r num" style={{ color: c }}>{i.stock ? "" : showD(i, x, y)}</td>
                <td className="r num" style={{ color: c, fontWeight: 600 }}>{i.stock || i.ratio ? "" : showR(i, x, y)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

/* ---------- コメント（AIの提案を元に編集・保存） ---------- */
type CommentRow = { body: string; ai: boolean; author_name: string | null; updated_at: string };
const man = (v: number) => `${v < 0 ? "△" : ""}${Math.abs(Math.round(v / 10000)).toLocaleString("ja-JP")}万円`;
function draft(month: string, A: { m: Vals; y: Vals }, B: { m: Vals | null; y: Vals | null }, L: { m: Vals | null; y: Vals | null }) {
  const a = A.m, b = B.m, l = L.m, out: string[] = [];
  const cmpTxt = (k: string) => [b?.[k] ? `予算比${rate(a[k]!, b[k]!)}` : "", l?.[k] ? `前年比${rate(a[k]!, l[k]!)}` : ""].filter(Boolean).join("、");
  out.push(`${mm(month)}の売上は${man(a.s!)}${cmpTxt("s") ? `で${cmpTxt("s")}` : ""}。`);
  if (a.gr != null) out.push(`粗利益率は${a.gr.toFixed(1)}%${b?.gr != null ? `で予算を${Math.abs(a.gr - b.gr).toFixed(1)}pt${a.gr >= b.gr ? "上回り" : "下回り"}` : ""}、営業利益は${man(a.o!)}${b?.o ? `、予算比${rate(a.o!, b.o)}` : ""}。`);
  if (b?.x && a.x! > b.x) out.push(`販管費が予算を${man(a.x! - b.x)}超過している。`);
  if (B.y?.o != null && A.y.o != null) out.push(`累計の営業利益は予算に対して${man(Math.abs(A.y.o - B.y.o))}${A.y.o >= B.y.o ? "の上振れ" : "の下振れ"}。`);
  return out.join("");
}
function facts(month: string, A: { m: Vals; y: Vals }, B: { m: Vals | null; y: Vals | null }, L: { m: Vals | null; y: Vals | null }) {
  const line = (n: string, k: string, ratioItem = false) => {
    const f = (v: number | null | undefined) => (v == null ? "—" : ratioItem ? `${v.toFixed(1)}%` : `${Math.round(v / 1000)}千円`);
    return `${n}: 当月 実績${f(A.m[k])} 予算${f(B.m?.[k])} 前年${f(L.m?.[k])} / 累計 実績${f(A.y[k])} 予算${f(B.y?.[k])} 前年${f(L.y?.[k])}`;
  };
  return [`${month.slice(0, 7)} の月次実績（累計は期首から）`, line("売上", "s"), line("売上原価", "c"), line("売上総利益", "g"), line("粗利益率", "gr", true), line("販管費", "x"), line("営業利益", "o"), line("経常利益", "r"), line("当期純利益", "ni"), `CF残高: ${A.m.cf == null ? "—" : Math.round(A.m.cf / 1000) + "千円"}`].join("\n");
}

function Comment({ ctx, month, A, B, L }: { ctx: Ctx; month: string; A: { m: Vals; y: Vals }; B: { m: Vals | null; y: Vals | null }; L: { m: Vals | null; y: Vals | null } }) {
  const [saved, setSaved] = useState<CommentRow | null | undefined>(undefined);
  const [sug, setSug] = useState<{ text: string; ai: boolean } | null>(null);
  const [edit, setEdit] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  const suggest = useCallback(async () => {
    setBusy(true);
    const r = await authedPost<{ text?: string }>("/api/comments/suggest", { companyId: ctx.company.id, facts: facts(month, A, B, L) });
    setBusy(false);
    setSug(r.ok && r.text ? { text: r.text, ai: true } : { text: draft(month, A, B, L), ai: false });
  }, [ctx.company.id, month, A, B, L]);

  useEffect(() => {
    let alive = true;
    setSaved(undefined); setSug(null); setEdit(false);
    sb().from("monthly_comments").select("body,ai,author_name,updated_at").eq("company_id", ctx.company.id).eq("month", month).maybeSingle()
      .then(({ data }) => { if (alive) setSaved((data as CommentRow) ?? null); }, () => { if (alive) setSaved(null); });
    return () => { alive = false; };
  }, [ctx.company.id, month]);
  useEffect(() => { if (saved === null && !sug && !busy) suggest(); }, [saved, sug, busy, suggest]);

  async function save() {
    setBusy(true);
    const author = ctx.me?.display_name || ctx.me?.email || null;
    const { error } = await sb().from("monthly_comments").upsert({ company_id: ctx.company.id, month, body: text.trim(), ai: false, author_name: author }, { onConflict: "company_id,month" });
    setBusy(false);
    if (error) { ctx.toast(error.message, true); return; }
    setSaved({ body: text.trim(), ai: false, author_name: author, updated_at: new Date().toISOString() });
    setEdit(false); ctx.toast("保存しました");
  }

  const body = saved?.body ?? sug?.text ?? "";
  const chip = saved ? null : sug ? (sug.ai ? "AIの提案" : "自動作成") : null;
  return (
    <div className="stack" style={{ gap: 10, padding: 18, borderRadius: 12, background: "#F7F8FE", border: "1px solid #DDE2FA", minWidth: 0 }}>
      <div className="row" style={{ justifyContent: "space-between", gap: 8 }}>
        <span className="row" style={{ gap: 8 }}><span style={{ fontSize: 13, fontWeight: 700 }}>コメント</span>{chip && <span className="chip chip-fixed">{chip}</span>}</span>
        {ctx.canWrite && (
          <span className="row" style={{ gap: 6 }}>
            {edit ? (
              <>
                <button className="btn btn-sm btn-ghost" type="button" onClick={() => setEdit(false)}>取消</button>
                <button className="btn btn-sm btn-primary" type="button" disabled={busy || !text.trim()} onClick={save}>保存</button>
              </>
            ) : (
              <>
                <button className="btn btn-sm" type="button" disabled={busy} onClick={suggest}>{busy ? "作成中…" : "再提案"}</button>
                <button className="btn btn-sm" type="button" onClick={() => { setText(sug && !saved ? sug.text : body); setEdit(true); }}>編集</button>
              </>
            )}
          </span>
        )}
      </div>
      {edit ? (
        <textarea className="inp" style={{ height: 120, padding: 10, lineHeight: 1.7, resize: "vertical" }} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />
      ) : saved === undefined || (!body && busy) ? (
        <div className="skeleton" style={{ height: 72 }} />
      ) : (
        <p style={{ margin: 0, fontSize: 14, lineHeight: 1.8, whiteSpace: "pre-wrap" }}>{body}</p>
      )}
      {!edit && sug && saved && <div className="stack" style={{ gap: 6, padding: 12, borderRadius: 10, background: "#FFFFFF", border: "1px dashed #C9D1F6" }}>
        <span className="row" style={{ gap: 8 }}><span className="chip chip-fixed">{sug.ai ? "AIの提案" : "自動作成"}</span><span className="grow" />
          {ctx.canWrite && <button className="btn btn-sm" type="button" onClick={() => { setText(`${saved.body}\n${sug.text}`); setEdit(true); }}>追記して編集</button>}</span>
        <span style={{ fontSize: 13, lineHeight: 1.7 }}>{sug.text}</span>
      </div>}
      {saved && <span className="muted" style={{ fontSize: 11 }}>{saved.author_name ?? ""}{saved.author_name ? "が編集　" : ""}{new Date(saved.updated_at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>}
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

