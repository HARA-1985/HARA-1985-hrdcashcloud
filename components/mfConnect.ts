"use client";
import type { Ctx } from "./ctx";
import { authedPost } from "@/lib/authed";

/** マネーフォワードの許可画面へ移動する（オーナーのみ）。戻るとダッシュボードが開く */
export async function startMfConnect(ctx: Ctx) {
  const r = await authedPost<{ url?: string }>("/api/mf/connect", { companyId: ctx.company.id });
  if (r.ok && r.url && r.url.startsWith("https://api.biz.moneyforward.com/")) window.location.href = r.url;
  else ctx.toast(r.error ?? "連携を開始できませんでした", true);
}
