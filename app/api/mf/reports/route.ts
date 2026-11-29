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
    const prev = addMonths(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`, -1);
    const get = (kind: Kind, fy?: number) => mfApi<Report>(cfg, a.admin, cid, `/reports/${kind}${fy ? `?fiscal_year=${fy}` : ""}`);
    const span = (r: Report) => ({ s: (r.start_date ?? "").slice(0, 7), e: (r.end_date ?? "").slice(0, 7) });

    // 期首が startYm の期を探す（fiscal_year の候補を試す）
    async function findFy(startYm: string): Promise<{ fy: number; pl: Report } | null> {
      const y = Number(startYm.slice(0, 4));
      for (const fy of [y, y - 1, y + 1, y - 2]) {
        const r = await get("transition_pl", fy).catch((e) => { if (e instanceof MfApiError && [400, 404, 422].includes(e.status)) return null; throw e; });
        if (r && span(r).s === startYm) return { fy, pl: r };
      }
      return null;
    }

    // 最新の期から、前月を含む期を特定
    const latest = await get("transition_pl");
    let curStart = span(latest).s;
    if (!curStart) return json({ error: "推移表の期間を読み取れませんでした" }, 502);
    while (curStart > prev.slice(0, 7)) curStart = addMonths(curStart + "-01", -12).slice(0, 7);
    const cur = await findFy(curStart);
    if (!cur) return json({ error: "会計期間を特定できませんでした" }, 502);
    const before = await findFy(addMonths(curStart + "-01", -12).slice(0, 7));

    const rows: { fy: number; pl: Report }[] = [cur, ...(before ? [before] : [])];
    for (const x of rows) {
      const bs = await get("transition_bs", x.fy);
      await save(a.admin, cid, "transition_pl", x.fy, x.pl);
      await save(a.admin, cid, "transition_bs", x.fy, bs);
    }
    return json({ ok: true });
  } catch (e) {
    if (e instanceof MfNotConnected) return json({ error: e.message, code: "not_connected" }, 409);
    if (e instanceof MfApiError && (e.status === 403 || e.status === 401)) return json({ error: "マネーフォワードの再連携が必要です", code: "scope" }, 403);
    return json({ error: (e as Error).message }, 502);
  }
}

async function save(admin: SupabaseClient, cid: string, kind: Kind, fy: number, r: Report) {
  const s = (r.start_date ?? "").slice(0, 10), e = (r.end_date ?? "").slice(0, 10);
  if (!s || !e) return;
  const { error } = await admin.from("mf_reports").upsert({
    company_id: cid, report_type: kind, period_start: s, period_end: e, fiscal_year: fy, payload: r, fetched_at: new Date().toISOString(),
  }, { onConflict: "company_id,report_type,period_start" });
  if (error) throw new Error(error.message);
}

