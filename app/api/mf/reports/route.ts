import { authorize, json } from "@/lib/server";
import { MfApiError, MfNotConnected, mfApi, mfConfig } from "@/lib/mf";
import { addMonths, type Report } from "@/lib/pl";
import type { SupabaseClient } from "@supabase/supabase-js";

export const maxDuration = 60;
const FRESH_MS = 6 * 3600 * 1000;
type Kind = "transition_pl" | "transition_bs";

/**
 * マネーフォワードの推移表（PL・BS）を取り込む。前月を含む期と、その前の期。
 * fiscal_year の数え方は事業者により違うため、候補を試して応答の期間で確かめる。
 */
export async function POST(req: Request) {
  const cfg = mfConfig();
  if (!cfg) return json({ error: "マネーフォワードAPIの接続情報が未設定です" }, 501);
  const body = await req.json().catch(() => ({}));
  const a = await authorize(req, body.companyId);
  if ("error" in a) return json({ error: a.error }, a.status);
  if (!a.role) return json({ error: "権限がありません" }, 403);
  const cid = body.companyId as string;

  if (!body.force) {
    const { data } = await a.admin.from("mf_reports").select("fetched_at").eq("company_id", cid).order("fetched_at", { ascending: false }).limit(1);
    const last = data?.[0]?.fetched_at;
    if (last && Date.now() - new Date(last).getTime() < FRESH_MS) return json({ ok: true, fresh: true });
  }

  try {
    const now = new Date();
    const prev = addMonths(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`, -1).slice(0, 7);
    const get = (kind: Kind, fy?: number) => mfApi<Report & { fiscal_year?: number }>(cfg, a.admin, cid, `/reports/${kind}?type=monthly${fy ? `&fiscal_year=${fy}` : ""}`);
    const soft = <T,>(p: Promise<T>) => p.catch((e) => { if (e instanceof MfApiError && [400, 404, 422].includes(e.status)) return null; throw e; });
    // 指定した年度と応答の年度がずれる事業者があるため、ずれた分を補正して取り直す
    const getFy = async (kind: Kind, target: number) => {
      const r = await soft(get(kind, target));
      if (!r || r.fiscal_year === undefined || Number(r.fiscal_year) === target) return r;
      return soft(get(kind, target - (Number(r.fiscal_year) - target)));
    };

    // 最新の会計年度 → 前月を含む年度までさかのぼる（応答の期間で確認）
    const latest = await get("transition_pl");
    let fy = Number(latest.fiscal_year ?? new Date(span(latest).s + "-01").getFullYear());
    let cur: Report | null = latest;
    for (let i = 0; i < 3 && cur && span(cur).s > prev; i++) { fy -= 1; cur = await getFy("transition_pl", fy); }
    if (!cur) return json({ error: "会計期間を特定できませんでした" }, 502);
    const before = await getFy("transition_pl", fy - 1);
    const rows: { fy: number; pl: Report }[] = [{ fy, pl: cur }];
    if (before && (!before.start_date || !cur.start_date || before.start_date < cur.start_date)) rows.push({ fy: fy - 1, pl: before });

    for (const x of rows) {
      const bs = await getFy("transition_bs", x.fy);
      await save(a.admin, cid, "transition_pl", x.fy, x.pl);
      if (bs && span(bs).s === span(x.pl).s) await save(a.admin, cid, "transition_bs", x.fy, bs);
    }
    return json({ ok: true });
  } catch (e) {
    if (e instanceof MfNotConnected) return json({ error: e.message, code: "not_connected" }, 409);
    if (e instanceof MfApiError && (e.status === 403 || e.status === 401)) return json({ error: "マネーフォワードの再連携が必要です", code: "scope" }, 403);
    return json({ error: (e as Error).message }, 502);
  }
}

/** 応答の期間（YYYY-MM）。start_date が無い古い応答は fiscal_year と start_month から求める */
function span(r: Report & { fiscal_year?: number }) {
  if (r.start_date && r.end_date) return { s: r.start_date.slice(0, 7), e: r.end_date.slice(0, 7) };
  const sm = r.start_month ?? 4, y = r.fiscal_year ?? new Date().getFullYear();
  const s = addMonths(`${y}-${String(sm).padStart(2, "0")}-01`, 0);
  return { s: s.slice(0, 7), e: addMonths(s, 11).slice(0, 7) };
}

async function save(admin: SupabaseClient, cid: string, kind: Kind, fy: number, r: Report) {
  const p = span(r);
  const s = `${p.s}-01`, last = new Date(Number(p.e.slice(0, 4)), Number(p.e.slice(5, 7)), 0);
  const e = r.end_date?.slice(0, 10) ?? `${p.e}-${String(last.getDate()).padStart(2, "0")}`;
  const { error } = await admin.from("mf_reports").upsert({
    company_id: cid, report_type: kind, period_start: s, period_end: e, fiscal_year: fy, payload: r, fetched_at: new Date().toISOString(),
  }, { onConflict: "company_id,report_type,period_start" });
  if (error) throw new Error(error.message);
}

