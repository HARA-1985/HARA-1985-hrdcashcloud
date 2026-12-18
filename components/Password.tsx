"use client";
import { useState } from "react";
import { authMessage, MIN_PASSWORD, passwordError } from "@/lib/auth";
import { sb } from "@/lib/supabase";

export function PasswordFields({ password, repeat, onPassword, onRepeat, current = false }: {
  password: string; repeat: string; onPassword: (v: string) => void; onRepeat: (v: string) => void; current?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  return <>
    <div className="field">
      <label htmlFor="account-password">{current ? "パスワード" : "新しいパスワード"}</label>
      <span style={{ position: "relative" }}>
        <input className="inp" name="password" id="account-password" type={visible ? "text" : "password"} required
          autoComplete={current ? "current-password" : "new-password"} minLength={current ? undefined : MIN_PASSWORD}
          placeholder={current ? undefined : MIN_PASSWORD + "文字以上"} style={{ paddingRight: 68 }}
          value={password} onChange={e => onPassword(e.target.value)} />
        <button className="btn btn-ghost btn-sm" type="button" aria-pressed={visible} aria-label="パスワードを表示"
          style={{ position: "absolute", right: 5, top: "50%", transform: "translateY(-50%)" }}
          onClick={() => setVisible(v => !v)}>{visible ? "隠す" : "表示"}</button>
      </span>
    </div>
    {!current && <label className="field">
      <span>新しいパスワード（確認）</span>
      <input className="inp" type={visible ? "text" : "password"} required autoComplete="new-password"
        minLength={MIN_PASSWORD} value={repeat} onChange={e => onRepeat(e.target.value)} />
    </label>}
  </>;
}

export function PasswordForm({ email, onDone, cancel }: { email: string; onDone: () => void; cancel: () => void }) {
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const problem = passwordError(password, repeat);
    if (problem) { setErr(problem); return; }
    setBusy(true); setErr("");
    try {
      const auth = sb().auth;
      const { data } = await auth.getSession();
      if (!email || data.session?.user.email !== email) { setErr("ログインし直してください"); return; }
      const { error } = await auth.updateUser({ password });
      if (error) { setErr(authMessage(error, "update")); return; }
      setPassword(""); setRepeat("");
      onDone();
    } catch { setErr("通信できませんでした。接続を確認してください"); }
    finally { setBusy(false); }
  }
  return <form className="stack" style={{ gap: 16, width: "100%", maxWidth: 400 }} onSubmit={save}>
    <label className="field"><span>メールアドレス</span><input className="inp" readOnly autoComplete="username" value={email} /></label>
    <PasswordFields {...{ password, repeat }} onPassword={setPassword} onRepeat={setRepeat} />
    {err && <p role="alert" style={{ color: "#9B1C1C", margin: 0, fontSize: 13 }}>{err}</p>}
    <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? "設定中…" : "パスワードを設定"}</button>
    <button className="btn btn-ghost" type="button" disabled={busy} onClick={cancel}>キャンセル</button>
  </form>;
}

export function PasswordSettings({ email, onDone }: { email: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  return <section className="card pad stack" style={{ gap: 12 }}>
    <h2 className="h2">ログインとパスワード</h2>
    <p className="muted" style={{ fontSize: 13, margin: 0 }}>最後の操作から5時間で自動ログアウトします。</p>
    {open ? <PasswordForm email={email} cancel={() => setOpen(false)} onDone={() => { setOpen(false); onDone(); }} />
      : <button type="button" className="btn" style={{ alignSelf: "flex-start" }} onClick={() => setOpen(true)}>パスワードを設定・変更</button>}
  </section>;
}
