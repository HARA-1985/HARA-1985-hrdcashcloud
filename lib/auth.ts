import type { Session, SupabaseClient } from "@supabase/supabase-js";

export type SignupKind = "client" | "accounting_firm";
export type Mode = "login" | "signup" | "reset";
export const MIN_PASSWORD = 8;
type Auth = SupabaseClient["auth"];

export function passwordError(password: string, repeat: string) {
  if (password.length < MIN_PASSWORD) return `パスワードは${MIN_PASSWORD}文字以上で入力してください`;
  if (password !== repeat) return "確認用のパスワードが一致しません";
  return "";
}

export function authMessage(error: { code?: string; status?: number }, mode: Mode | "update") {
  if (error.status === 429 || error.code?.startsWith("over_")) return "短時間の試行回数が上限に達しました。時間をおいてお試しください";
  if (error.status === 0 || (error.status ?? 0) >= 500) return "認証サービスに接続できません。時間をおいてお試しください";
  if (error.code === "email_not_confirmed") return "登録確認メールのリンクを開いてからログインしてください";
  if (error.code === "same_password") return "現在と異なるパスワードを入力してください";
  if (error.code === "weak_password") return "より長く、推測されにくいパスワードを設定してください";
  if (mode === "login") return "メールアドレスまたはパスワードを確認してください。未設定の方は初回設定をご利用ください";
  if (mode === "update") return "設定できませんでした。ログイン画面からパスワードの再設定をお試しください";
  if (mode === "reset") return "設定メールを送れませんでした。時間をおいてお試しください";
  return "登録できませんでした。登録済みの方はログインまたはパスワードの再設定をご利用ください";
}

export async function authenticate(auth: Auth, mode: Mode, address: string, password: string, kind: SignupKind | null, origin: string) {
  const email = address.trim();
  if (mode === "reset") {
    const { error } = await auth.resetPasswordForEmail(email, { redirectTo: origin });
    return { error, sent: !error };
  }
  if (mode === "signup") {
    if (!kind) throw new Error("登録の種類を選択してください");
    const { data, error } = await auth.signUp({ email, password, options: { emailRedirectTo: origin, data: { signup_kind: kind } } });
    return { error, sent: !error && !data.session };
  }
  const { error } = await auth.signInWithPassword({ email, password });
  return { error, sent: false };
}

// 招待・再設定と新規登録のメール確認だけを扱う。通常のログインはパスワードを使う。
export async function verifyAuthLink(auth: Auth, url: URL) {
  const q = url.searchParams;
  const code = q.get("code"), token = q.get("token_hash"), type = q.get("type");
  if (q.has("error") || new URLSearchParams(url.hash.slice(1)).has("error")) throw new Error("invalid link");
  if (token && (type === "invite" || type === "recovery")) {
    const { data, error } = await auth.verifyOtp({ token_hash: token, type });
    if (error || !data.session) throw new Error("invalid link");
    return { session: data.session, setPassword: true };
  }
  if (token) throw new Error("invalid link");
  if (code) {
    // Supabase が URL から PKCE の flow ID を読むため、交換後に URL を消す。
    const { data, error } = await auth.exchangeCodeForSession(code);
    if (error || !data.session) throw new Error("invalid code");
    return { session: data.session, setPassword: "redirectType" in data && data.redirectType === "recovery" };
  }
  return null;
}

// ローカルのタイマーを区別するためだけに利用し、認可判定には使わない。
export function sessionKey(s: Session) {
  try {
    const id = JSON.parse(atob(s.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).session_id;
    if (typeof id === "string" && id) return "hrd.session." + id;
  } catch { /* 旧形式のセッション */ }
  return "hrd.session." + s.user.id + "." + s.user.last_sign_in_at;
}
