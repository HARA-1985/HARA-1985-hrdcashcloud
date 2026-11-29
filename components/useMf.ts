"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Ctx } from "./ctx";
import { sb } from "@/lib/supabase";
import { authedPost } from "@/lib/authed";
import { monthlyFigures, type MfReportRec } from "@/lib/pl";

export type MfState = "idle" | "syncing" | "scope" | "error";

/** マネーフォワードの推移表を読み込み、古ければ取り込み直す（予算・資金繰りのダッシュボードで共用） */
export function useMf(ctx: Ctx) {
  const [recs, setRecs] = useState<MfReportRec[] | null>(null);
  const [state, setState] = useState<MfState>("idle");
  const [err, setErr] = useState("");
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

  useEffect(() => { setRecs(null); load(); }, [load]);
  useEffect(() => { if (connected) sync(false); }, [connected, sync]);

  const figs = useMemo(() => monthlyFigures(recs ?? []), [recs]);
  const fetched = useMemo(() => (recs ?? []).map((r) => r.fetched_at).sort().pop() ?? null, [recs]);
  return { recs, figs, state, err, sync, connected, fetched };
}
