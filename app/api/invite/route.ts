import { authorize, json } from "@/lib/server";
import { mailConfigured, sendMail } from "@/lib/mail";

// Xserver の「SMTP認証の国外アクセス制限」に掛からないよう、東京リージョンで実行する
export const preferredRegion = "hnd1";

const ROLES = ["owner", "approver", "member", "viewer"];

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const email = String(body.email ?? "").trim().toLowerCase();
  const role = String(body.role ?? "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "メールアドレスが正しくありません" }, 400);
  if (!ROLES.includes(role)) return json({ error: "権限の指定が正しくありません" }, 400);

  const a = await authorize(req, body.companyId);
  if ("error" in a) return json({ error: a.error }, a.status);
  if (a.role !== "owner") return json({ error: "メンバーの招待はオーナーのみできます" }, 403);

  const origin = new URL(process.env.APP_ORIGIN || "https://studio.cpa-hara.com").origin;
  const link = `${origin}/?login`;
  const { data: existing, error: lookupError } = await a.admin.from("profiles").select("id").eq("email", email).maybeSingle();
  if (lookupError) return json({ error: "アカウントを確認できませんでした" }, 500);
  let userId: string, destination = link;
  if (existing) {
    // 既存ユーザーには本人以外が使える認証リンクを発行しない。
    const { data, error } = await a.admin.auth.admin.getUserById(existing.id);
    if (error || data.user?.email?.toLowerCase() !== email) return json({ error: "アカウントを確認できませんでした" }, 400);
    userId = existing.id;
  } else {
    const gen = await a.admin.auth.admin.generateLink({ type: "invite", email, options: { redirectTo: origin } });
    if (gen.error || !gen.data.user || !gen.data.properties?.hashed_token) return json({ error: "招待を作成できませんでした" }, 400);
    userId = gen.data.user.id;
    // 招待された本人にだけ設定リンクを送る。招待者には共通のログインページだけを返す。
    destination = `${origin}/?token_hash=${encodeURIComponent(gen.data.properties.hashed_token)}&type=invite`;
  }
  const { error } = await a.admin.from("memberships").upsert({ company_id: body.companyId, user_id: userId, role });
  if (error) return json({ error: error.message }, 400);
  await a.admin.from("audit_logs").insert({ company_id: body.companyId, actor: a.user.id, action: "insert", table_name: "memberships", detail: { email, role } });
  // 自社のメールサーバーが設定されていれば招待メールを送る
  let sent = false, mailError: string | null = null;
  if (mailConfigured()) {
    const { data: co } = await a.admin.from("companies").select("name").eq("id", body.companyId).maybeSingle();
    const name = co?.name ?? "";
    try {
      await sendMail(email, `${name}　HRD資金繰りクラウドへの招待`,
        `${name} の HRD資金繰りクラウドに招待されました。\n\n${existing ? "メールアドレスとパスワードでログインしてください。" : "リンクから初回のパスワードを設定してください。"}\n${destination}\n\nパスワード未設定の場合やリンクの有効期限が切れた場合は、${link} の「パスワードの初回設定・再設定」をご利用ください。\n\nHRD総合事務所株式会社`);
      sent = true;
    } catch { mailError = "招待メールを送信できませんでした"; }
  }
  return json({ ok: true, link, existing: !!existing, sent, mailError });
}
