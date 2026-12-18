"use client";
import { useMemo, useState } from "react";
import { BUDGET_ITEMS, fyLabel, fyMonths, mlabel, type Budget } from "@/lib/budget";
import { compile, kinds, tablesFromSheet, type CashRow, type Kind, type Table } from "@/lib/budget-import";
import { PL_ITEMS } from "@/lib/pl";
import { sb } from "@/lib/supabase";
import type { Ctx } from "./ctx";

const labels = { pl: "損益予算", spend: "支出予算・相手先別", flow: "CF予算" };
const scales = [[1,"円"],[1000,"千円"],[10000,"万円"],[1000000,"百万円"]] as const;
const format = (n: number) => n.toLocaleString("ja-JP");

function Grid({ rows, months }: { rows: CashRow[]; months: string[] }) {
  return <div className="scroll-x">
    <table className="tbl import-grid">
      <thead><tr><th>項目（円）</th><th className="r">年間・残高</th>{months.map((m) => <th key={m} className="r">{mlabel(m)}</th>)}</tr></thead>
      <tbody>{rows.map(({ label, values, balance }, i) => <tr key={i}>
        <td className="nw">{label}</td>
        <td className="num r"><strong>{format(balance === "open" ? values[0] : balance === "close" ? values[11] : values.reduce((a,b) => a+b, 0))}</strong></td>
        {values.map((n, j) => <td key={j} className="num r" style={{ color: n < 0 ? "#B3261E" : undefined }}>{format(n)}</td>)}
      </tr>)}</tbody>
    </table>
  </div>;
}

export function ImportedFlow({ budget, months }: { budget: Budget; months: string[] }) {
  const rows = budget.source?.cashFlow;
  if (!Array.isArray(rows) || !rows.length || !rows.every((r) => r && typeof r.label === "string" &&
    Array.isArray(r.values) && r.values.length === 12 && r.values.every(Number.isFinite))) return null;
  return <section className="card" style={{ minWidth: 0 }}>
    <div className="pad stack" style={{ gap: 6 }}>
      <h2 className="h2">CF予算（取込時点）</h2>
      <span className="muted" style={{ fontSize: 13 }}>増減額は符号付きで表示します。損益の月末資金残高を編集しても、この表は変わりません。</span>
    </div>
    <Grid rows={rows} months={months} />
  </section>;
}

type Selection = Partial<Record<Kind, Table>>;
export default function BudgetImport({ ctx, start, curFy, onCreated }: {
  ctx: Ctx; start: number; curFy: number; onCreated: (id: string) => void;
}) {
  const [available, setAvailable] = useState<Table[]>([]);
  const [chosen, setChosen] = useState<Selection>({});
  const [fy, setFy] = useState(curFy);
  const [name, setName] = useState("取込予算");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState<string>();
  const [checked, setChecked] = useState(false);
  const months = useMemo(() => fyMonths(fy, start), [fy, start]);
  const result = useMemo(() => compile(Object.values(chosen), months), [chosen, months]);
  const files = available.length > 0;
  function choose(kind: Kind, t?: Table) {
    const next = { ...chosen };
    if (t) next[kind] = t; else delete next[kind];
    setChecked(false); setChosen(next);
  }
  async function read(inputs: File[]) {
    setBusy(true); setMessage(""); setChecked(false);
    try {
      const { readTables } = await import("@/lib/budget-file");
      const added: Table[] = [];
      for (const f of inputs) {
        if (f.size > 20 * 1024 * 1024) throw new Error("1ファイル20MB以内で選択してください");
        const found = readTables(new Uint8Array(await f.arrayBuffer()), f.name).flatMap(tablesFromSheet);
        if (!found.length) throw new Error(f.name + " に月別の表が見つかりません。見出し行を含めて貼り付けてください");
        added.push(...found);
      }
      const next = { ...chosen };
      for (const kind of kinds) {
        const options = added.filter((t) => t.kind === kind && !/実績|未更新|old/i.test(t.name.split(" ／ ").at(-1)!) && t.rows.some((r) => r.target));
        if (!next[kind] && options.length) {
          next[kind] = (kind === "pl" ? options.find((t) => t.rows.some((r) => r.target === "sales")) :
            kind === "flow" ? options.find((t) => t.name.includes("CF予算")) : undefined) ?? options[0];
        }
      }
      setAvailable([...available, ...added]); setChosen(next); setText("");
      setMessage(added.length + "表を追加しました。候補が複数ある場合は、各欄で採用する表を選んでください。");
    } catch (e) {
      setMessage(e instanceof Error && /[ぁ-んァ-ン一-龠]/.test(e.message) ? e.message : "資料を読み取れません。暗号化を解除したExcelか、表の貼り付けをお試しください。");
    } finally { setBusy(false); }
  }
  async function save() {
    if (busy || !ctx.canWrite || !checked || result.errors.length || !name.trim()) return;
    setBusy(true); setMessage("");
    let id = failed;
    try {
      if (!id) {
        const { data, error } = await sb().from("budgets").insert({
          company_id: ctx.company.id, fiscal_year: fy, name: name.trim(),
          source: { type: "file", cashFlow: result.cashFlow, sources: Object.values(chosen).map((t) => ({ kind: t.kind, name: t.name, scale: t.scale })) },
        }).select("id").single();
        if (error || !data) throw new Error(error?.code === "23505" ? "同じ年度・名前の予算があります。別の名前を指定してください" : error?.message || "予算を作成できません");
        id = data.id as string;
      }
      if (result.plLines.length) {
        const r = await sb().rpc("budget_replace_pl", { p_budget: id, p_lines: result.plLines });
        if (r.error || r.data !== result.plLines.length) throw new Error(r.error?.message || "損益の保存件数が一致しません");
      }
      if (result.lines.length) {
        const r = await sb().rpc("budget_replace_lines", { p_budget: id, p_lines: result.lines });
        if (r.error || r.data !== result.lines.length) throw new Error(r.error?.message || "支出の保存件数が一致しません");
      }
      ctx.toast("新しい予算を下書きとして保存しました");
      onCreated(id);
    } catch (e) {
      setFailed(id);
      setMessage((id ? "下書きの保存が途中です。再試行できます。 " : "") + (e as Error).message);
    } finally { setBusy(false); }
  }
  if (!ctx.canWrite) return null;
  return <div className="stack" style={{ gap: 16, minWidth: 0 }}>
    <fieldset className="stack import-options" disabled={busy || !!failed}>
      <section className="card pad stack" style={{ gap: 12 }}>
        <h2 className="h2">会社の予算資料を読み込む</h2>
        <span className="muted" style={{ fontSize: 13 }}>月が横に並ぶExcel・CSVと、PowerPointの表や埋め込みExcelに対応しています。資料はブラウザ内で読み取ります。</span>
        <div className="row wrap" style={{ gap: 12 }}>
          <label className="btn btn-primary" style={{ cursor: "pointer" }}>{files ? "資料を追加" : "資料を選択"}
            <input type="file" className="sr" multiple accept=".xlsx,.xlsm,.pptx,.csv,.tsv" onChange={(e) => {
              const fs = Array.from(e.target.files ?? []); e.target.value = ""; if (fs.length) read(fs);
            }} />
          </label>
          {files && <button className="btn" onClick={() => { setAvailable([]); setChosen({}); setChecked(false); setMessage(""); }}>選択をクリア</button>}
          <span style={{ fontSize: 13 }}>複数ファイルを選択できます</span>
        </div>
        <details>
          <summary style={{ cursor: "pointer" }}>Excelから表を貼り付ける</summary>
          <textarea className="inp" style={{ minHeight: 100, margin: "12px 0" }} placeholder="項目・5月・6月…の見出しを含む範囲をコピーして貼り付け" aria-label="月別予算表" value={text} onChange={(e) => setText(e.target.value)} />
          <button className="btn" disabled={!text.trim()} onClick={() => read([new File([text], "貼り付け" + (available.length + 1) + ".tsv")])}>表を追加</button>
        </details>
        <div className="row wrap" style={{ gap: 12, alignItems: "end" }}>
          <label className="field"><span>年度（期首年）</span><input className="inp" type="number" value={fy || ""} min={2000} max={2100} onChange={(e) => { setFy(+e.target.value); setChecked(false); }} /></label>
          <label className="field grow"><span>新しい予算の名前</span><input className="inp" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} /></label>
          <span>{fyLabel(fy, start)}</span>
        </div>
      </section>
      {kinds.map((kind) => {
        const options = available.filter((t) => t.kind === kind);
        if (!options.length) return null;
        const t = chosen[kind];
        return <section className="card pad stack" style={{ gap: 12, minWidth: 0 }} key={kind}>
          <h2 className="h2">{labels[kind]}</h2>
          <div className="row wrap" style={{ gap: 12 }}>
            <label className="field" style={{ flex: "1 1 300px", minWidth: 0 }}><span>使用する表</span>
              <select className="inp" value={options.findIndex((o) => o.name === t?.name)} onChange={(e) => choose(kind, options[+e.target.value])}>
                <option value={-1}>取り込まない</option>
                {options.map((o, i) => <option key={i} value={i}>{o.name}</option>)}
              </select>
            </label>
            {t && <label className="field"><span>セルの値の単位</span>
              <select className="inp" value={t.scale} onChange={(e) => choose(kind, { ...t, scale: +e.target.value })}>
                {scales.map(([n,l]) => <option value={n} key={n}>{l}</option>)}
              </select>
            </label>}
          </div>
          {t && <>
            {options.length > 1 && <strong style={{ fontSize: 13, overflowWrap: "anywhere" }}>選択中　{t.name}</strong>}
            <span style={{ fontSize: 13 }} className="muted">{t.months[0]}月から{t.months.length}か月　{t.rows.filter((r) => r.target).length}行を採用
              {t.scaled && "　Excelの表示は千円等に縮小されています。元のセル値に合わせてください。"}
              {kind === "flow" && "　増減の符号を保持し、期末残高は損益の月末資金残高にも反映します。"}
              {kind === "spend" && "　同じ区分・相手先・月は合算します。償却費は自動で対象外にします。"}
            </span>
            {kind === "flow" ? <Grid rows={result.cashFlow} months={months} /> :
              <details>
                <summary style={{ cursor: "pointer" }}>内訳を確認・科目を変更（対象外 {t.rows.filter((r) => !r.target).length}行）</summary>
                <div className="scroll-x" style={{ maxHeight: 340 }}>
                  <table className="tbl"><thead><tr><th>行</th><th>資料の科目</th><th>相手先</th><th>取込先</th><th>{t.months[0]}月の元の値</th></tr></thead>
                    <tbody>{t.rows.map((r,i) => <tr key={i}>
                      <td>{r.row}</td><td>{r.label}</td><td>{r.payee || "—"}</td>
                      <td><select className="inp" aria-label={r.row + "行目 " + r.label} value={r.target} onChange={(e) =>
                        choose(kind, { ...t, rows: t.rows.map((x,j) => j === i ? { ...x, target: e.target.value } : x) })}>
                        <option value="">対象外</option>
                        {(kind === "pl" ? PL_ITEMS : BUDGET_ITEMS.map((s) => [s,s])).map(([k,l]) => <option key={k} value={k}>{l}</option>)}
                      </select></td><td className="num">{r.values[0]}</td>
                    </tr>)}</tbody>
                  </table>
                </div>
              </details>}
          </>}
        </section>;
      })}
    </fieldset>
    {(message || busy) && <div className="card pad" role="status">{busy ? "処理中…" : message}</div>}
    {files && <section className="card stack" style={{ minWidth: 0 }}>
      <h2 className="h2 pad">保存前の確認　{ctx.company.name}</h2>
      <Grid rows={result.summary} months={months} />
      <div className="pad stack" style={{ gap: 12 }}>
        {chosen.pl && !chosen.pl.rows.some((r) => r.target === "sales") && <span style={{ color: "#895000" }}>売上高は含まれていません。販管費だけの場合、損益の売上高は0円になります。</span>}
        {result.warnings.map((w) => <span key={w} style={{ color: "#895000" }}>{w}</span>)}
        {result.errors.slice(0,5).map((s) => <span key={s} role="alert" style={{ color: "#B3261E" }}>{s}</span>)}
        <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={checked} disabled={busy || !!failed} onChange={(e) => setChecked(e.target.checked)} />対象会社・年度・単位・金額を確認しました。既存の予算は変更しません。</label>
        <button className="btn btn-primary" disabled={busy || !checked || !!result.errors.length || fy < 2000 || fy > 2100 || !Number.isInteger(fy) || !name.trim()} onClick={save}>
          {failed ? "保存を再試行" : "新しい下書きとして保存"}
        </button>
      </div>
    </section>}
  </div>;
}
