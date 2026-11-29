/**
 * マネーフォワードの推移表（PL・BS）を月次の数字に直す（サーバー・画面の両方で使う）
 * 推移表は rows（勘定科目・決算書項目のツリー）と columns（月の並び）で返る。科目コードは無いので名前で拾う。
 */

export interface ReportRow { name?: string; type?: string; values?: (number | string | null)[] | null; rows?: ReportRow[] | null }
export interface Report { columns?: unknown[]; rows?: ReportRow[]; start_date?: string; end_date?: string; start_month?: number; end_month?: number }
export interface MfReportRec { report_type: "transition_pl" | "transition_bs"; period_start: string; period_end: string; fiscal_year: number | null; payload: Report; fetched_at: string }

/** "YYYY-MM-01" */
export const ymKey = (y: number, m: number) => { const d = new Date(y, m - 1, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`; };
export const addMonths = (k: string, n: number) => ymKey(Number(k.slice(0, 4)), Number(k.slice(5, 7)) + n);

interface Node { name: string; type: string; values: (number | null)[] | null; path: string[]; children: ReportRow[] }

function flatten(rows: ReportRow[] | null | undefined, path: string[] = [], out: Node[] = []): Node[] {
  for (const r of rows ?? []) {
    const name = String(r.name ?? "").trim();
    const values = Array.isArray(r.values) ? r.values.map((v) => (v === null || v === "" || v === undefined ? null : Number(v))) : null;
    out.push({ name, type: String(r.type ?? ""), values, path, children: r.rows ?? [] });
    if (r.rows?.length) flatten(r.rows, [...path, name], out);
  }
  return out;
}

/** 列の位置 → 月キー。列名から月が読めなければ、期首から順に並んでいるものとして扱う */
export function monthColumns(rep: Report, periodStart: string): Map<string, number> {
  const cols = (rep.columns ?? []).map((c) => String(c ?? ""));
  const start = (rep.start_date ?? periodStart).slice(0, 7) + "-01";
  const fyMonthOf = (mm: number) => { // 何月 → 期内の月キー
    for (let i = 0; i < 12; i++) { const k = addMonths(start, i); if (Number(k.slice(5, 7)) === mm) return k; }
    return null;
  };
  const m = new Map<string, number>();
  cols.forEach((c, i) => {
    let k: string | null = null;
    const ym = c.match(/^(\d{4})[-/](\d{1,2})/);
    const mo = c.match(/^(\d{1,2})\s*月?$/);
    if (ym) k = ymKey(Number(ym[1]), Number(ym[2]));
    else if (mo) k = fyMonthOf(Number(mo[1]));
    if (k && !m.has(k)) m.set(k, i);
  });
  if (m.size === 0) {
    let n = 0;
    cols.forEach((c, i) => { if (n < 12 && !/total|合計|settle|決算|balance|比/i.test(c)) m.set(addMonths(start, n++), i); });
  }
  return m;
}

const PERSONNEL = /役員報酬|給料|給与|賃金|賞与|雑給|法定福利|福利厚生|退職|専従者/;
const SGA = /販売費及び一般管理費|^経費/;

/** 名前で項目を探す。同名なら科目より集計行（決算書項目）を優先 */
function pick(nodes: Node[], pats: RegExp[]): Node | undefined {
  for (const p of pats) {
    const hits = nodes.filter((x) => p.test(x.name));
    const n = hits.find((x) => x.type !== "account") ?? hits[0];
    if (n) return n;
  }
  return undefined;
}
function val(n: Node | undefined, col: number): number | null {
  if (!n) return null;
  const v = n.values?.[col];
  if (v !== null && v !== undefined && !Number.isNaN(v)) return v;
  if (!n.children.length) return null;
  const kids = flatten(n.children).filter((x) => x.type === "account");
  if (!kids.length) return null;
  return kids.reduce((s, x) => s + (x.values?.[col] ?? 0), 0);
}
const sumAcc = (xs: Node[], col: number) => xs.reduce((s, x) => s + (x.values?.[col] ?? 0), 0);

export interface MonthFig {
  month: string;
  sales: number; cogs: number; gross: number; personnel: number; sga: number; other: number;
  op: number; ord: number; ni: number; dep: number;
  /** 販管費の勘定科目ごとの金額（突発的な費用の判定用） */
  expenses: Record<string, number>;
  hasPl: boolean;
  cash: number | null; debt: number | null;
  /** 売掛金（入金見込） */
  ar: number | null;
}

/** 推移表（複数年度）→ 月キーごとの数字 */
export function monthlyFigures(recs: MfReportRec[]): Map<string, MonthFig> {
  const out = new Map<string, MonthFig>();
  const blank = (month: string): MonthFig => ({ month, sales: 0, cogs: 0, gross: 0, personnel: 0, sga: 0, other: 0, op: 0, ord: 0, ni: 0, dep: 0, expenses: {}, hasPl: false, cash: null, debt: null, ar: null });
  for (const r of recs.filter((x) => x.report_type === "transition_pl")) {
    const nodes = flatten(r.payload.rows);
    const acc = nodes.filter((x) => x.type === "account");
    const sales = pick(nodes, [/^売上高合計$/, /^売上高$/, /^売上\(収入\)金額/, /^売上金額/, /^売上$/]);
    const cogs = pick(nodes, [/^売上原価合計$/, /^売上原価$/]);
    const gross = pick(nodes, [/^売上総利益/, /^売上総損益/]);
    const sga = pick(nodes, [/^販売費及び一般管理費合計$/, /^販売費及び一般管理費$/, /^経費合計$/, /^経費$/]);
    const op = pick(nodes, [/^営業利益/, /^営業損益/]);
    const ord = pick(nodes, [/^経常利益/, /^経常損益/, /^差引金額/, /所得金額/]);
    const ni = pick(nodes, [/^当期純利益/, /^当期純損益/, /^税引後当期純利益/]);
    const sgaAcc = acc.filter((x) => x.path.some((p) => SGA.test(p)));
    const pers = (sgaAcc.length ? sgaAcc : acc).filter((x) => PERSONNEL.test(x.name));
    const dep = acc.filter((x) => /減価償却費/.test(x.name));
    for (const [month, col] of monthColumns(r.payload, r.period_start)) {
      const f = out.get(month) ?? blank(month);
      f.sales = val(sales, col) ?? 0;
      f.cogs = val(cogs, col) ?? 0;
      f.gross = val(gross, col) ?? f.sales - f.cogs;
      f.sga = val(sga, col) ?? sumAcc(sgaAcc, col);
      f.personnel = sumAcc(pers, col);
      f.other = f.sga - f.personnel;
      f.op = val(op, col) ?? f.gross - f.sga;
      f.ord = val(ord, col) ?? f.op;
      f.ni = val(ni, col) ?? f.ord;
      f.dep = sumAcc(dep, col);
      f.expenses = {};
      for (const a of sgaAcc) { const v = a.values?.[col]; if (v) f.expenses[a.name] = (f.expenses[a.name] ?? 0) + v; }
      f.hasPl = acc.some((a) => (a.values?.[col] ?? 0) !== 0);
      out.set(month, f);
    }
  }
  for (const r of recs.filter((x) => x.report_type === "transition_bs")) {
    const nodes = flatten(r.payload.rows);
    const acc = nodes.filter((x) => x.type === "account");
    const cash = pick(nodes, [/^現金及び預金合計$/, /^現金及び預金$/, /^現金・預金/]);
    const cashAcc = acc.filter((x) => /現金|預金/.test(x.name));
    const debtAcc = acc.filter((x) => /借入金/.test(x.name) && !/役員|代表者|事業主|貸付/.test(x.name));
    const arAcc = acc.filter((x) => /^売掛金|^受取手形/.test(x.name));
    for (const [month, col] of monthColumns(r.payload, r.period_start)) {
      const f = out.get(month) ?? blank(month);
      f.cash = val(cash, col) ?? (cashAcc.length ? sumAcc(cashAcc, col) : null);
      f.debt = sumAcc(debtAcc, col);
      f.ar = arAcc.length ? sumAcc(arAcc, col) : null;
      out.set(month, f);
    }
  }
  return out;
}

/** その月を含む期の範囲（推移表の期間から） */
export function periodOf(recs: MfReportRec[], month: string): { start: string; end: string } | null {
  const r = recs.find((x) => x.period_start.slice(0, 7) + "-01" <= month && x.period_end >= month);
  return r ? { start: r.period_start.slice(0, 7) + "-01", end: r.period_end.slice(0, 7) + "-01" } : null;
}

export const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b), h = Math.floor(s.length / 2);
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
};

/** 損益予算の項目 */
export const PL_ITEMS = [["sales", "売上高"], ["cogs", "売上原価"], ["personnel", "人件費"], ["other", "その他経費"], ["nonop", "営業外損益"], ["tax", "法人税等"], ["cash", "月末資金残高"]] as const;
export type PlItem = (typeof PL_ITEMS)[number][0];
export interface PlBudgetLine { item: PlItem; month: string; amount: number }
