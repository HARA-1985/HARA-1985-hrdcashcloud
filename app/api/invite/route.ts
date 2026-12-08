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

  const origin = process.env.APP_ORIGIN || (req.headers.get("origin") ?? new URL(req.url).origin);
  // メールは送らず、ログイン用のリンクを発行して招待した人が自分で渡す（メール送信の上限に左右されない）
  const { data: existing } = await a.admin.from("profiles").select("id").ilike("email", email).maybeSingle();
  const gen = await a.admin.auth.admin.generateLink({ type: existing ? "magiclink" : "invite", email, options: { redirectTo: origin } });
  if (gen.error || !gen.data.user) return json({ error: "招待リンクを発行できませんでした：" + (gen.error?.message ?? "") }, 400);
  const userId = existing?.id ?? gen.data.user.id;
  // PKCE のクライアントでも使えるよう、トークンのハッシュをアプリに渡して画面側で確認する
  const p = gen.data.properties;
  const link = p?.hashed_token ? `${origin}/?token_hash=${encodeURIComponent(p.hashed_token)}&type=${p.verification_type === "invite" ? "invite" : "magiclink"}` : null;
  const { error } = await a.admin.from("memberships").upsert({ company_id: body.companyId, user_id: userId, role });
  if (error) return json({ error: error.message }, 400);
  await a.admin.from("audit_logs").insert({ company_id: body.companyId, actor: a.user.id, action: "insert", table_name: "memberships", detail: { email, role } });
  // 自社のメールサーバーが設定されていれば招待メールを送る（失敗してもリンクは返す）
  let sent = false, mailError: string | null = null;
  if (link && mailConfigured()) {
    const { data: co } = await a.admin.from("companies").select("name").eq("id", body.companyId).maybeSingle();
    const name = co?.name ?? "";
    try {
      await sendMail(email, `${name}　HRD資金繰りクラウドへの招待`,
        `${name} の HRD資金繰りクラウドに招待されました。\n\n下のリンクを開くとログインできます（1回限り有効）。\n${link}\n\nリンクの期限が切れた場合は、${origin}/?login からメールアドレスでログインしてください。\n\nHRD総合事務所株式会社`);
      sent = true;
    } catch (e) { mailError = (e as Error).message; }
  }
  return json({ ok: true, link, existing: !!existing, sent, mailError });
}
