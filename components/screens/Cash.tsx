"use client";
import { useMemo, useState } from "react";
import type { Ctx } from "../ctx";
import { md, pct, sameMonth, sum, yen, wd } from "@/lib/format";
import { CF_SECTIONS, cfItemOf, cfSectionOf, payeeCfMap, projectFixed, viewPayments } from "@/lib/view";
import { addMonths, type MonthFig } from "@/lib/pl";
import type { BankAccount, Payment } from "@/lib/types";
import Icon from "../Icon";
import BudgetPanel from "../BudgetPanel";
import { ConnectCard } from "../PlPanel";
import { useMf } from "../useMf";

const G = "#1C6A3E", O = "#E8743B", B = "#2440D8", R = "#C0262D", INK = "#17191E", LOAN = "#5B5F68";
const man = (v: number) => `${v < 0 ? "△" : ""}${Math.abs(Math.round(v / 10000)).toLocaleString("ja-JP")}`;
const keyOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
const dateOf = (k: string) => new Date(Number(k.slice(0, 4)), Number(k.slice(5, 7)) - 1, 1);
const endOf = (k: string) => new Date(Number(k.slice(0, 4)), Number(k.slice(5, 7)), 0);
const prevMonthKey = () => { const t = new Date(); return addMonths(keyOf(t), -1); };

type Ev = { d: Date; amount: number; kind: "pay" | "loan" | "in"; label: string; sub: string; fixed?: boolean; docId?: string | null };

export function buildPlan(figs: Map<string, MonthFig>, payments: Payment[], banks: BankAccount[]) {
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
    const evs: Ev[] = views.filter((p) => p.d >= start && p.d <= until)
      .map((p) => ({ d: p.d, amount: p.amount, kind: "pay" as const, label: p.payee_name, sub: [p.item, p.bankName].filter(Boolean).join("・"), fixed: p.kind === "fixed", docId: p.document_id }));
    if (repay > 0) for (const m of [m1, m2]) evs.push({ d: endOf(m), amount: repay, kind: "loan", label: "借入金の返済", sub: "" });
    if (f.ar && f.ar > 0) evs.push({ d: endOf(m1), amount: f.ar, kind: "in", label: "売掛金の入金", sub: `${Number(base.slice(5, 7))}月末の売掛金` });
    evs.sort((a, c) => a.d.getTime() - c.d.getTime());

    const balAt = (d: Date) => evs.filter((e) => e.d <= d).reduce((s, e) => s + (e.kind === "in" ? e.amount : -e.amount), f.cash!);
    const out1 = evs.filter((e) => e.d <= endOf(m1) && e.kind !== "in").reduce((s, e) => s + e.amount, 0);
    // 週ごと（月曜はじまり）
    const w0 = new Date(start); w0.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    const weeks: { st: Date; inc: number; pay: number; loan: number; bal: number }[] = [];
    for (let st = new Date(w0); st <= until; st = new Date(st.getTime() + 7 * 864e5)) {
      const en = new Date(st.getTime() + 7 * 864e5 - 1);
      const xs = evs.filter((e) => e.d >= st && e.d <= en);
      weeks.push({ st, inc: sum(xs.filter((e) => e.kind === "in"), (e) => e.amount), pay: sum(xs.filter((e) => e.kind === "pay"), (e) => e.amount), loan: sum(xs.filter((e) => e.kind === "loan"), (e) => e.amount), bal: balAt(en) });
    }
    const today = new Date(); today.setHours(0, 0, 0, 0);
    return { base, cash: f.cash!, ar: f.ar ?? 0, repay, safety, m1, m2, end1: balAt(endOf(m1)), end2: balAt(endOf(m2)), out1, weeks, evs,
      next: evs.filter((e) => e.kind !== "in" && e.d >= today).slice(0, 6), low: weeks.filter((w) => safety > 0 && w.bal < safety).length };
}
export type Plan = NonNullable<ReturnType<typeof buildPlan>>;

/** 資金繰り：マネーフォワードの前月末残高 ＋ 売掛金 − 支払予定 − 借入金の返済 で残高を見通す */
export default function Cash({ ctx }: { ctx: Ctx }) {
  const mf = useMf(ctx);
  const [pm, setPm] = useState(0);

  const plan = useMemo(() => buildPlan(mf.figs, ctx.payments, ctx.banks), [mf.figs, ctx.payments, ctx.banks]);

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

  return (
    <div className="stack" style={{ gap: 20 }}>
      {!plan ? (
        mf.recs === null ? <div className="skeleton" style={{ height: 160 }} />
          : !mf.connected ? <ConnectCard ctx={ctx} title="マネーフォワードと連携" />
          : mf.state === "scope" ? <ConnectCard ctx={ctx} title="マネーフォワードの再連携が必要です" again />
          : <section className="card pad muted" style={{ fontSize: 13 }}>{mf.state === "syncing" ? "取り込み中…" : "前月末の残高がありません"}</section>
      ) : (
        <>
          <div className="row wrap" style={{ gap: 12, justifyContent: "flex-end" }}>
            <span className="muted num" style={{ fontSize: 12 }}>マネーフォワード　{fmtTime}</span>
            {mf.connected && <button type="button" className="btn btn-sm" disabled={mf.state === "syncing"} onClick={() => mf.sync(true)}>{mf.state === "syncing" ? "更新中…" : "更新"}</button>}
          </div>
          <div className="grid-auto" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
            <div className="kpi-dark">
              <span style={{ fontSize: 12, fontWeight: 600, color: "#C9CBD1" }}>{ml(plan.m1)}末の残高見込</span>
              <span className="num kpi-big" style={{ fontWeight: 700 }}>{man(plan.end1)}<span style={{ fontSize: 13, marginLeft: 4, color: "#C9CBD1", fontWeight: 500 }}>万円</span></span>
              <span style={{ fontSize: 12, color: plan.safety && plan.end1 < plan.safety ? "#FFB4B4" : "#C9CBD1" }}>
                {plan.safety ? `安全ライン ${man(plan.safety)}万円まで ${plan.end1 >= plan.safety ? "+" : ""}${man(plan.end1 - plan.safety)}万円` : ""}
              </span>
              <span style={{ fontSize: 12, color: "#C9CBD1" }}>{ml(plan.m2)}末 {man(plan.end2)}万円</span>
            </div>
            {([
              ["現預金残高", man(plan.cash), `${ml(plan.base)}末`, INK],
              [`${ml(plan.m1)}の支払`, man(plan.out1), plan.repay ? `うち借入金の返済 ${man(plan.repay)}` : "", INK],
              ["入金見込", man(plan.ar), `${ml(plan.base)}末の売掛金`, G],
            ] as [string, string, string, string][]).map(([l, val, s, c]) => (
              <div key={l} className="card pad stack kpi-card" style={{ gap: 8 }}>
                <span className="lbl">{l}</span>
                <span className="num kpi-mid" style={{ fontWeight: 700, color: c }}>{val}<span className="muted" style={{ fontSize: 13, marginLeft: 4, fontWeight: 500 }}>万円</span></span>
                <span className="muted" style={{ fontSize: 12 }}>{s}</span>
              </div>
            ))}
          </div>

          <Outlook plan={plan} />

          <div className="grid-auto" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: 14 }}>
            <section className="card pad stack" style={{ gap: 4, minWidth: 0 }}>
              <div className="row" style={{ justifyContent: "space-between", paddingBottom: 8 }}>
                <h2 className="h2">直近の支払</h2>
                <button type="button" className="btn btn-sm" onClick={() => ctx.go("schedule")}>支払予定</button>
              </div>
              {plan.next.length === 0 && <span className="muted" style={{ fontSize: 13 }}>予定はありません</span>}
              {plan.next.map((e, i) => (
                <div key={i} className="list-row">
                  <div className="datebox"><span className="num" style={{ fontSize: 15, fontWeight: 700 }}>{md(e.d)}</span><span className="muted" style={{ fontSize: 11 }}>{wd(e.d)}</span></div>
                  <div className="stack grow" style={{ flex: "1 1 160px", gap: 2, minWidth: 0 }}>
                    <span style={{ fontSize: 14, fontWeight: 600 }}>{e.label}</span>
                    <span className="muted" style={{ fontSize: 12 }}>{e.sub}</span>
                  </div>
                  <span className={"chip " + (e.kind === "loan" ? "st-auto" : e.fixed ? "chip-fixed" : "chip-spot")}>{e.kind === "loan" ? "返済" : e.fixed ? "固定" : "臨時"}</span>
                  <span className="num r" style={{ width: 120, fontWeight: 700 }}>{yen(e.amount)}</span>
                  {e.docId ? <button type="button" className="btn btn-sm" onClick={() => ctx.openDoc(e.docId!)} aria-label={`${e.label}の書類`}><Icon name="doc" size={14} width={2} /></button> : <span style={{ width: 40 }} />}
                </div>
              ))}
            </section>
            <section className="card pad stack" style={{ gap: 4 }}>
              <h2 className="h2" style={{ paddingBottom: 8 }}>要対応</h2>
              {([
                ["承認待ち", `${v.wait}件`, "支払予定", "schedule", v.wait > 0],
                ["3日以内の支払", `${v.soon}件`, "支払予定", "schedule", v.soon > 0],
                ["安全ラインを下回る週", `${plan.low}週`, "", null, plan.low > 0],
              ] as [string, string, string, string | null, boolean][]).map(([a, b, c, go, hot]) => (
                <div key={a} className="row" style={{ justifyContent: "space-between", padding: "10px 0", borderBottom: "1px solid #EFEDE8", fontSize: 14 }}>
                  <span>{a}</span>
                  <span className="row" style={{ gap: 10 }}>
                    <strong className="num" style={{ color: hot ? R : undefined }}>{b}</strong>
                    {go && <button type="button" className="btn btn-sm" onClick={() => ctx.go(go as never)}>{c}</button>}
                  </span>
                </div>
              ))}
            </section>
          </div>
        </>
      )}

      {ctx.payments.length > 0 && (
        <>
          <BudgetPanel ctx={ctx} />
          <CfPanel ctx={ctx} />
          <div className="grid-auto" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))" }}>
            <section className="card pad stack" style={{ gap: 16 }}>
              <h2 className="h2">金融機関別　<span className="muted" style={{ fontWeight: 500 }}>{mLabel}</span></h2>
              {v.banks.length === 0 && <span className="muted" style={{ fontSize: 13 }}>今月の支払はありません</span>}
              {v.banks.map(([name, amt]) => (
                <div key={name} className="stack" style={{ gap: 6 }}>
                  <div className="row" style={{ justifyContent: "space-between", fontSize: 13 }}><span style={{ fontWeight: 600 }}>{name}</span><span className="num">{yen(amt)}</span></div>
                  <div className="bar" style={{ height: 8, background: "#EEEDE9" }}><div style={{ width: pct(amt, v.banks[0][1]), background: INK }} /></div>
                </div>
              ))}
            </section>
            <section className="card pad stack" style={{ gap: 12 }}>
              <div className="row wrap" style={{ justifyContent: "space-between", gap: 8 }}>
                <h2 className="h2">相手先別 上位5社　<span className="muted" style={{ fontWeight: 500 }}>{v.pmStart.getMonth() + 1}月</span></h2>
                <div className="seg" role="tablist" aria-label="対象月">
                  {["今月", "来月"].map((l, i) => <button key={l} type="button" role="tab" aria-selected={pm === i} onClick={() => setPm(i)}>{l}</button>)}
                </div>
              </div>
              {v.payees.length === 0 && <span className="muted" style={{ fontSize: 13 }}>この月の支払はありません</span>}
              {v.payees.map(([name, amt], i) => (
                <div key={name} className="row" style={{ gap: 12, fontSize: 13, padding: "6px 0", borderBottom: "1px solid #EFEDE8" }}>
                  <span className="num muted" style={{ width: 22, fontWeight: 600 }}>{i + 1}</span>
                  <span className="grow" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name}</span>
                  <span className="num muted" style={{ fontSize: 11 }}>{pct(amt, v.pmTotal)}</span>
                  <span className="num" style={{ fontWeight: 600 }}>{yen(amt)}</span>
                </div>
              ))}
            </section>
          </div>
        </>
      )}
      {ctx.payments.length === 0 && !ctx.loading && (
        <div className="card empty" style={{ padding: 40 }}>
          <p style={{ fontSize: 15, fontWeight: 700, color: INK, margin: "0 0 12px" }}>まだ支払予定がありません</p>
          {ctx.canWrite && <button className="btn btn-primary" type="button" onClick={() => ctx.go("invoice")}>書類を登録</button>}
        </div>
      )}
    </div>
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

/** 支出をキャッシュフロー計算書の区分（営業・投資・財務）で見る */
function CfPanel({ ctx }: { ctx: Ctx }) {
  const [mi, setMi] = useState(0);
  const today = new Date();
  const months = [0, 1, 2].map((i) => new Date(today.getFullYear(), today.getMonth() + i, 1));
  const v = useMemo(() => {
    const all = viewPayments(ctx.payments, ctx.banks);
    const cfMap = payeeCfMap(ctx.payments);
    const proj = projectFixed(all, new Date(today.getFullYear(), today.getMonth() + 3, 0));
    const xs = proj.filter((p) => sameMonth(p.d, months[mi]));
    const total = sum(xs, (p) => p.amount);
    const secs = CF_SECTIONS.map((sec) => {
      const mine = xs.filter((p) => cfSectionOf(cfItemOf(p, cfMap)) === sec.key);
      const items = sec.items.map((it) => ({ it, v: sum(mine.filter((p) => cfItemOf(p, cfMap) === it), (p) => p.amount) })).filter((x) => x.v > 0).sort((a, b) => b.v - a.v);
      return { ...sec, v: sum(mine, (p) => p.amount), n: mine.length, items };
    });
    const est = sum(xs.filter((p) => p.est), (p) => p.amount);
    return { total, secs, est };
  }, [ctx.payments, ctx.banks, mi]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section className="card pad stack" style={{ gap: 16 }}>
      <div className="row wrap" style={{ justifyContent: "space-between", gap: 10 }}>
        <h2 className="h2">キャッシュフロー区分別の支出</h2>
        <div className="row" style={{ gap: 4 }} role="group" aria-label="対象月">
          {months.map((m, i) => (
            <button key={i} type="button" className={"btn btn-sm" + (mi === i ? " btn-primary" : "")} aria-pressed={mi === i} onClick={() => setMi(i)}>{m.getMonth() + 1}月</button>
          ))}
        </div>
      </div>
      <div className="row" style={{ height: 12, borderRadius: 999, overflow: "hidden", background: "#F5F4F0" }} role="img" aria-label="区分別の構成比">
        {v.secs.map((s) => s.v > 0 && <div key={s.key} title={`${s.label} ${yen(s.v)}`} style={{ width: pct(s.v, v.total), height: "100%", background: s.color }} />)}
      </div>
      <div className="grid-auto" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
        {v.secs.map((s) => (
          <div key={s.key} className="stack" style={{ gap: 8, padding: 16, borderRadius: 12, background: "#FAFAF8", border: "1px solid #EFEDE8", minWidth: 0 }}>
            <div className="row" style={{ justifyContent: "space-between", gap: 8 }}>
              <span className="row" style={{ gap: 6, fontSize: 13, fontWeight: 700 }}><span style={{ width: 10, height: 10, borderRadius: 3, background: s.color, display: "inline-block" }} />{s.label}</span>
              <span className="muted num" style={{ fontSize: 12 }}>{pct(s.v, v.total)}</span>
            </div>
            <span className="num" style={{ fontSize: 22, fontWeight: 700, color: s.v ? "#17191E" : "#9A9EA8" }}>{yen(s.v)}</span>
            <div className="stack" style={{ gap: 4 }}>
              {s.items.length === 0 && <span className="muted" style={{ fontSize: 12 }}>該当なし</span>}
              {s.items.slice(0, 5).map((x) => (
                <div key={x.it} className="row" style={{ justifyContent: "space-between", gap: 8, fontSize: 12 }}>
                  <span style={{ color: "#4A4E57" }}>{x.it}</span><span className="num">{yen(x.v)}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
