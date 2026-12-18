import { BUDGET_ITEMS, type BudgetLine } from "./budget";
import { PL_ITEMS, type PlBudgetLine, type PlItem } from "./pl";
import type { Sheet } from "./budget-file";

export const kinds = ["pl", "spend", "flow"] as const;
export type Kind = typeof kinds[number];
export type SourceRow = { row: number; label: string; payee: string; values: string[]; target: string };
export type Table = { name: string; months: number[]; years: number[]; rows: SourceRow[]; scale: number; scaled: boolean; kind: Kind };
export type CashRow = { label: string; values: number[]; balance: "open" | "close" | null };
const norm = (s = "") => s.normalize("NFKC").replace(/\s+/g, "").replace(/※.*/g, "");
const amount = (s: string) => {
  const raw = norm(s).replace(/^[¥￥]/, "").replace(/円$/, "").replace(/^[▲△−]/, "-").replace(/^\((.+)\)$/, "-$1");
  if (!raw || /^[-ー—–]$/.test(raw)) return 0;
  if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(raw)) return NaN;
  return Number(raw.replace(/,/g, ""));
};
function month(s: string) {
  const v = norm(s);
  if (/実績|差異|比率|累計|達成率/.test(v)) return null;
  const m = v.match(/^(?:(\d{4})[年/.-])?(1[0-2]|0?[1-9])月?(?:度|予算|計画)?$/);
  return m ? { m: +m[2], y: Number(m[1]) || 0 } : null;
}
const personnel = /^(人件費|役員報酬|給料手当|給与手当|給与|賃金|賞与|法定福利費|通勤費|雑給)$/;
const balanceType = (label: string) => /(?:現預金|現金|資金).*期末残高|月末資金残高/.test(label) ? "close" :
  /(?:現預金|現金|資金).*期首残高/.test(label) ? "open" : null;
const skip = /計$|合計|前年|前期|削減額|増減率|利益率|売上総利益|^経常利益|^営業利益|当期純利益|粗利|差異|^第\d+期/;
function targetFor(kind: Kind, label: string, sga: boolean) {
  const k = norm(label);
  if (kind === "flow") return "flow";
  if (/^(売上高|売上)合計$/.test(k) && kind === "pl") return "sales";
  if (skip.test(k)) return "";
  if (kind === "spend") {
    if (BUDGET_ITEMS.includes(label)) return label;
    if (/償却|引当金/.test(k)) return "";
    if (/租税|社会保険|法定福利/.test(k)) return "税金・社会保険";
    if (/利息/.test(k)) return "利息支払";
    if (personnel.test(k)) return "人件費";
    return sga ? "経費支払" : "";
  }
  if (/^(売上|売上高|売上金額|売上合計額|営業収益)$/.test(k)) return "sales";
  if (/^(原価|売上原価|仕入高)$/.test(k)) return "cogs";
  if (personnel.test(k)) return "personnel";
  if (/^(法人税等|法人税)$/.test(k)) return "tax";
  if (k === "営業外損益") return "nonop";
  if (k === "月末資金残高") return "cash";
  if (sga || /^その他(経常)?経費$/.test(k)) return "other";
  return "";
}

/** 同じ行で数量・予算・実績が繰り返される場合は、金額（予算）に対応する月ブロックを選ぶ。 */
export function tablesFromSheet(sheet: Sheet): Table[] {
  const { rows, name } = sheet;
  const tables: Table[] = [];
  const headers: { index: number; cols: number[] }[] = [];
  rows.forEach((r, index) => {
    const blocks: number[][] = [];
    let current: number[] = [];
    r.forEach((v, col) => {
      const val = month(v);
      if (!val) return;
      if (current.some((i) => month(r[i])!.m === val.m)) current = [];
      if (!current.length) blocks.push(current);
      current.push(col);
    });
    const valid = blocks.filter((cols) => cols.length >= 2 && cols.some((c) => /月|予算|[年/-]/.test(norm(r[c]))));
    const title = (c: number[]) => norm(rows[index - 1]?.[c[0]]);
    const cols = valid.find((c) => /金額.*予算/.test(title(c))) ?? valid.find((c) => !/実績|数量|キット数/.test(title(c)));
    if (cols) headers.push({ index, cols });
  });
  headers.forEach(({ index, cols }, h) => {
    const head = rows[index], end = headers[h + 1]?.index ?? rows.length;
    const months = cols.map((c) => month(head[c])!.m), years = cols.map((c) => month(head[c])!.y);
    const before = rows.slice(Math.max(0, index - 2), index + 1).flat().join("");
    const scaled = !!sheet.scaled;
    const scale = scaled ? 1 : /百万円/.test(before) ? 1000000 : /千円/.test(before) ? 1000 : /万円/.test(before) ? 10000 : 1;
    const labelCol = head.findIndex((x) => /^(勘定科目名?|項目|区分|支出項目|科目名?|内訳)$/.test(norm(x)));
    const payCol = head.findIndex((x) => /^(相手先|支払先|取引先)$/.test(norm(x)));
    const dept = head.findIndex((x) => norm(x) === "担当部署");
    const detail = dept >= 0 && payCol >= 0;
    const accounts = head.some((x) => norm(x) === "勘定科目CD");
    const plan = norm(head[0]) === "売上" && labelCol < 0;
    const desc = (r: string[] = []) => r.slice(0, Math.min(cols[0], 7)).filter(Boolean).join("");
    const range = rows.slice(index + 1, end);
    const flow = range.some((r) => balanceType(desc(r)) === "close") && range.some((r) => /営業CF|営業活動による/.test(norm(desc(r))));
    const kind: Kind = flow ? "flow" : payCol >= 0 || head.some((s) => /^(支出項目|区分)$/.test(norm(s))) ? "spend" : "pl";
    const lines: SourceRow[] = [];
    function emit() {
      if (lines.length) tables.push({ name: name + "　" + lines[0].row + "〜" + lines.at(-1)!.row + "行", months, years, kind, scaled, scale, rows: lines.splice(0) });
    }
    let start = index + 1;
    if (flow) {
      const cashStart = range.findIndex((r) => norm(desc(r)) === "資金繰り表");
      if (cashStart >= 0) start += cashStart + 1;
    }
    let inExpenses = false, lastAccount = "";
    for (let i = start; i < end; i++) {
      const r = rows[i];
      if (!r) continue;
      const vals = cols.map((c) => r[c] ?? "");
      const base = norm(r[0]);
      let label = (labelCol >= 0 ? r[labelCol] : cols[0] === 1 ? r[0] : r[1] || r[0]) || "";
      if (flow) label = r[labelCol] || r[labelCol - 1] || desc(r);
      if (accounts && /販売費.*一般管理費.*計/.test(norm(label))) break;
      if (plan && base === "営業利益") inExpenses = false;
      if (plan && /販売管理費|販管費/.test(base)) inExpenses = true;
      if (plan && !label && /^(売上)?原価$/.test(norm(rows[i + 1]?.[0]))) label = "売上高";
      if (detail) {
        // 部署・相手先・内容がすべて空白の行は科目小計。
        if (!r[dept] && !r[payCol] && !r[payCol + 1]) continue;
        label ||= lastAccount;
        lastAccount = label;
      }
      if (!label.trim() || !vals.some(Boolean)) continue;
      if (accounts && !/^\d+$/.test(base)) continue;
      const payee = payCol < 0 || r[payCol] === "区分全体" ? "" : (r[payCol] ?? "").trim();
      const target = targetFor(kind, label, accounts || detail || inExpenses);
      lines.push({ row: i + 1, label: label.trim(), payee, values: vals, target });
      if (flow && balanceType(label) === "close") emit();
    }
    if (!flow) emit();
  });
  return tables;
}

export function compile(tables: Table[], months: string[]) {
  const pl = new Map<string, PlBudgetLine>(), spend = new Map<string, BudgetLine>();
  const cashFlow: CashRow[] = [], errors = new Set<string>(), warnings = new Set<string>();
  for (const t of tables) {
    const indexes = t.months.map((m) => months.findIndex((s) => +s.slice(5,7) === m));
    if (t.months.length === 12 && indexes[0] !== 0) errors.add("資料の開始月と会社の期首月が異なります。設定の期首月を確認してください");
    if (indexes.some((n, i) => n < 0 || (t.years[i] && t.years[i] !== Number(months[n].slice(0,4))))) errors.add("資料の年月と対象年度が異なります");
    if (t.months.length < 12) warnings.add("12か月未満の表があります。対象外の月は空欄になります");
    if (t.rows.some((r) => !r.target)) warnings.add("対象外の行があります。内訳で科目の割り当てを確認してください");
    if (!t.rows.some((r) => r.target)) errors.add("取込先の科目を選択してください");
    for (const r of t.rows) {
      if (!r.target) continue;
      const values = months.map(() => 0);
      const balance = t.kind === "flow" ? balanceType(r.label) : null;
      if (r.payee.length > 200) errors.add(r.row + "行目の相手先名が長すぎます");
      r.values.forEach((v, i) => {
        const index = indexes[i], month = months[index], n = amount(v) * t.scale;
        if (!Number.isSafeInteger(Math.round(n)) || (n < 0 && t.kind !== "flow" && !["nonop","cash"].includes(r.target))) {
          errors.add(r.row + "行目「" + r.label + "」の" + t.months[i] + "月の値を確認してください");
          return;
        }
        values[index] = Math.round(n);
        if (t.kind === "flow" && balance !== "close") return;
        const item = balance === "close" ? "cash" : r.target;
        if (t.kind === "spend") {
          const k = JSON.stringify([item, r.payee, month]);
          spend.set(k, { cf_item: item, payee_name: r.payee, month, amount: (spend.get(k)?.amount ?? 0) + n });
        } else {
          const k = item + month;
          if (item === "cash" && pl.has(k)) errors.add("月末残高が重複しています。一方を対象外にしてください");
          pl.set(k, { item: item as PlItem, month, amount: (pl.get(k)?.amount ?? 0) + n });
        }
      });
      if (t.kind === "flow") cashFlow.push({ label: r.label, values, balance });
    }
  }
  const round = <T extends { amount: number }>(line: T) => ({ ...line, amount: Math.round(line.amount) });
  const plLines = [...pl.values()].map(round).filter((l) => l.amount !== 0);
  const lines = [...spend.values()].map(round).filter((l) => l.amount !== 0);
  if (lines.length > 20000 || cashFlow.length > 150) errors.add("明細が多すぎます。範囲を絞ってください");
  if ([...lines, ...plLines].some((r) => !Number.isSafeInteger(r.amount))) errors.add("金額が大きすぎます");
  if (!lines.length && !plLines.length) errors.add("登録できる金額がありません");
  const closing = cashFlow.find((r) => r.balance === "close"), opening = cashFlow.find((r) => r.balance === "open");
  if (closing && opening && closing.values.slice(0, -1).some((x, i) => Math.abs(x - opening.values[i+1]) > 1))
    warnings.add("期末残高と翌月の期首残高に差があります。単位と対象表を確認してください");
  const summary = [
    ...PL_ITEMS.map(([k, label]) => ({ label, balance: k === "cash" ? "close" as const : null,
      values: months.map((m) => Math.round(pl.get(k + m)?.amount ?? 0)) })),
    ...BUDGET_ITEMS.map((label) => ({ label: "支出 ／ " + label, balance: null,
      values: months.map((m) => lines.filter((l) => l.month === m && l.cf_item === label).reduce((s,l) => s + l.amount, 0)) })),
  ].filter((r) => r.values.some(Boolean));
  return { plLines, lines, cashFlow, summary, errors: [...errors], warnings: [...warnings] };
}
