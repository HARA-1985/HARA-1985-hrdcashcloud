"use client";
import { useEffect, useState } from "react";
import { sb } from "@/lib/supabase";
import { authenticate, authMessage, passwordError, type Mode, type SignupKind } from "@/lib/auth";
import { PasswordFields } from "./Password";

const SIGNUP: Record<SignupKind, { title: string; lead: string }> = {
  client: { title: "企業", lead: "自社の資金繰りを管理" },
  accounting_firm: { title: "会計事務所", lead: "顧問先の資金繰りを管理" },
};

/** URL の ?signup= から初期状態を決める（LP の導線用：client / firm / 1） */
function fromUrl(): { mode: Mode; kind: SignupKind | null } {
  const q = new URL(window.location.href).searchParams;
  if (q.has("reset")) return { mode: "reset", kind: null };
  if (!q.has("signup")) return { mode: "login", kind: null };
  const v = q.get("signup");
  if (v === "client") return { mode: "signup", kind: "client" };
  if (v === "firm" || v === "accounting_firm") return { mode: "signup", kind: "accounting_firm" };
  return { mode: "signup", kind: null };
}

export default function Login({ notice = "" }: { notice?: string }) {
  const [mode, setMode] = useState<Mode>("login");
  const [kind, setKind] = useState<SignupKind | null>(null);
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(notice);
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");

  useEffect(() => { const s = fromUrl(); setMode(s.mode); setKind(s.kind); }, []);

  function changeMode(m: Mode) {
    setMode(m); setErr(""); setSent(false); setPassword(""); setRepeat(""); setKind(null);
    window.history.replaceState(null, "", "/?" + m);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || (mode === "signup" && !kind)) return;
    const problem = mode === "signup" && passwordError(password, repeat);
    if (problem) { setErr(problem); return; }
    setBusy(true); setErr("");
    try {
      const { error, sent } = await authenticate(sb().auth, mode, email, password, kind, window.location.origin);
      if (error) { setErr(authMessage(error, mode)); return; }
      setPassword(""); setRepeat(""); setSent(sent);
    } catch { setErr("通信できませんでした。接続を確認してください"); }
    finally { setBusy(false); }
  }

  const tabs = (
    <div className="row" role="tablist" aria-label="ログイン方法" style={{ gap: 6, background: "#F5F4F0", padding: 4, borderRadius: 12 }}>
      {(["login", "signup"] as Mode[]).map((m) => (
        <button key={m} type="button" role="tab" aria-selected={mode === m} disabled={busy} onClick={() => changeMode(m)}
          className="grow" style={{ minHeight: 40, border: 0, borderRadius: 9, fontSize: 14, fontWeight: 600, background: mode === m ? "#FFFFFF" : "transparent", color: mode === m ? "#17191E" : "#5B5F68", boxShadow: mode === m ? "0 1px 2px rgba(0,0,0,.08)" : "none" }}>
          {m === "login" ? "ログイン" : "新規登録"}
        </button>
      ))}
    </div>
  );

  return (
    <div className="login-wrap">
      <form className="login" onSubmit={submit} style={{ maxWidth: mode === "signup" && !kind ? 560 : 420 }}>
        <a href="/" className="row" style={{ gap: 10, textDecoration: "none", color: "inherit" }} aria-label="トップへ">
          <div className="logo" style={{ color: "#fff" }}>HRD</div>
          <div className="stack" style={{ gap: 2 }}>
            <strong style={{ fontSize: 16 }}>HRD資金繰りクラウド</strong>
            <span className="muted" style={{ fontSize: 12 }}>HRD総合事務所</span>
          </div>
        </a>

        {sent ? (
          <>
            <p role="status" style={{ lineHeight: 1.8, margin: 0, overflowWrap: "anywhere" }}>
              {mode === "reset" ? "登録済みのアドレスに設定メールを送信しました。" : "確認メールが届いたら、リンクを開いて登録を完了してください。登録済みの方はログインしてください。"}
              メールのリンクは、このブラウザで開いてください。
            </p>
            <button className="btn" type="button" onClick={() => changeMode("login")}>ログインに戻る</button>
          </>
        ) : mode === "signup" && !kind ? (
          <>
            {tabs}
            <div className="grid-auto" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(220px, 100%), 1fr))", gap: 12 }}>
              {(Object.keys(SIGNUP) as SignupKind[]).map((k) => (
                <button key={k} type="button" className="tile" onClick={() => setKind(k)} style={{ gap: 6, padding: 20 }}>
                  <strong style={{ fontSize: 16 }}>{SIGNUP[k].title}</strong>
                  <span className="muted" style={{ fontSize: 12 }}>{SIGNUP[k].lead}</span>
                </button>
              ))}
            </div>
            <p className="muted" style={{ fontSize: 12, margin: 0 }}>招待を受けた方は登録不要です</p>
          </>
        ) : (
          <>
            {mode === "reset" ? <>
              <h1 style={{ margin: 0, fontSize: 18 }}>パスワードの初回設定・再設定</h1>
              <p className="muted" style={{ margin: 0, fontSize: 13, lineHeight: 1.7 }}>登録済みのメールアドレスに設定用リンクを送ります。これまでメールのリンクでログインしていた方もこちらから設定できます。</p>
            </> : tabs}
            {mode === "signup" && kind && (
              <div className="row" style={{ gap: 8, padding: "12px 14px", borderRadius: 12, background: "#F5F4F0" }}>
                <strong className="grow" style={{ fontSize: 14 }}>{SIGNUP[kind].title}として登録</strong>
                <span className="muted" style={{ fontSize: 12 }}>30日間無料</span>
                <button type="button" disabled={busy} onClick={() => changeMode("signup")} style={{ border: 0, background: "none", color: "#2440D8", fontSize: 12, textDecoration: "underline", padding: 0 }}>変更</button>
              </div>
            )}
            <label className="field">
              <span>メールアドレス</span>
              <input className="inp" type="email" name="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
            </label>
            {mode !== "reset" && <PasswordFields key={mode} current={mode === "login"} {...{ password, repeat }} onPassword={setPassword} onRepeat={setRepeat} />}
            <button className="btn btn-primary" type="submit" disabled={busy}>
              {busy ? "処理中…" : mode === "login" ? "ログイン" : mode === "reset" ? "設定メールを送る" : "新規登録する"}
            </button>
            {mode !== "signup" && <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => changeMode(mode === "login" ? "reset" : "login")} style={{ color: "#2440D8", fontSize: 13 }}>
              {mode === "login" ? "パスワードの初回設定・再設定" : "ログインに戻る"}
            </button>}
          </>
        )}
        {err && <p role="alert" style={{ color: "#9B1C1C", margin: 0, fontSize: 13 }}>{err}</p>}
      </form>
    </div>
  );
}
