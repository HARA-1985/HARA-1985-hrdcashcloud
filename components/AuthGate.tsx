"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { sb, supabaseConfigured } from "@/lib/supabase";
import { verifyAuthLink, sessionKey } from "@/lib/auth";
import { watchIdle } from "@/lib/idle";
import Landing from "./Landing";
import Login from "./Login";
import { MfaChallenge } from "./Mfa";
import { PasswordForm } from "./Password";

const waiting = <div className="login-wrap" aria-busy="true" />;
const passwordKey = (s: Session) => sessionKey(s) + ".setup";
function markSetup(s: Session, value: boolean) {
  try {
    if (value) localStorage.setItem(passwordKey(s), "1");
    else localStorage.removeItem(passwordKey(s));
  } catch { /* ストレージが無効な場合は画面の状態を使う */ }
}
function pending(s: Session) {
  try { return localStorage.getItem(passwordKey(s)) === "1"; } catch { return false; }
}

async function start() {
  const url = new URL(location.href);
  try {
    const link = await verifyAuthLink(sb().auth, url);
    if (link) {
      if (link.setPassword) markSetup(link.session, true);
      history.replaceState(null, "", "/?login");
    }
    return { link, notice: "" };
  } catch {
    history.replaceState(null, "", "/?login");
    return { link: null, notice: "リンクが無効か期限切れです。設定メールを再送し、送信を依頼したブラウザで開いてください。" };
  }
}

export default function AuthGate({ children }: { children: (session: Session) => ReactNode }) {
  const [session, setSession] = useState<Session | null>();
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState("");
  const [setup, setSetup] = useState(false);
  const startup = useRef<ReturnType<typeof start> | null>(null);
  useEffect(() => {
    if (!supabaseConfigured()) return;
    let active = true;
    const { data } = sb().auth.onAuthStateChange((event, s) => {
      if (!active) return;
      if (event === "SIGNED_OUT") {
        history.replaceState(null, "", "/?login");
        setSetup(false);
      }
      if (event === "SIGNED_IN" && s) setNotice("");
      if (s && event === "PASSWORD_RECOVERY") { markSetup(s, true); setSetup(true); }
      else if (s && (event === "SIGNED_IN" || event === "INITIAL_SESSION")) setSetup(pending(s));
      setSession(s);
    });
    // StrictMode で招待・リカバリーのワンタイムコードを二度使わない。
    startup.current ??= start();
    startup.current.then(({ link, notice }) => {
      if (!active) return;
      if (link) { setSession(link.session); setSetup(link.setPassword || pending(link.session)); }
      setNotice(notice);
      setReady(true);
    });
    return () => { active = false; data.subscription.unsubscribe(); };
  }, []);

  useEffect(() => {
    if (!session) return;
    const sync = (e: StorageEvent) => {
      if (e.key === passwordKey(session)) setSetup(e.newValue === "1");
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [session]);

  if (!supabaseConfigured()) return <div className="login-wrap"><div className="login">Supabase の接続設定が必要です。</div></div>;
  if (!ready || session === undefined) return waiting;
  if (!session) {
    const params = new URLSearchParams(location.search);
    return notice || ["login", "reset", "signup", "mf"].some(k => params.has(k)) ? <Login notice={notice} /> : <Landing />;
  }
  return <SessionGate key={sessionKey(session)} session={session} setup={setup}
    onDone={() => { markSetup(session, false); setSetup(false); setNotice(""); }}
    onExpire={() => setNotice("5時間操作がなかったためログアウトしました。もう一度ログインしてください。")}>
    {children(session)}
  </SessionGate>;
}

function SessionGate({ session, setup, onDone, onExpire, children }: {
  session: Session; setup: boolean; onDone: () => void; onExpire: () => void; children: ReactNode;
}) {
  const [status, setStatus] = useState<"loading" | "mfa" | "ok" | "error" | "expired">("loading");
  const key = sessionKey(session);
  const expire = useRef(onExpire);
  expire.current = onExpire;
  const signOut = () => sb().auth.signOut({ scope: "local" });
  useEffect(() => {
    let active = true;
    const stop = watchIdle(key, () => {
      active = false;
      setStatus("expired");
      expire.current();
      void signOut();
    });
    if (active) sb().auth.mfa.getAuthenticatorAssuranceLevel().then(({ data, error }) => {
      if (active) setStatus(error || !data?.currentLevel ? "error" :
        data.nextLevel === "aal2" && data.currentLevel !== "aal2" ? "mfa" : "ok");
    }).catch(() => { if (active) setStatus("error"); });
    return () => { active = false; stop(); };
  }, [key]);
  if (status === "loading") return waiting;
  if (status === "error" || status === "expired") return <div className="login-wrap"><div className="login">
    <p role="alert">{status === "expired" ? "5時間操作がなかったため、画面をロックしました。" : "認証状態を確認できませんでした。"}</p>
    <button className="btn" onClick={() => location.reload()}>再試行</button>
    <button className="btn" onClick={signOut}>ログアウト</button>
  </div></div>;
  if (status === "mfa") return <MfaChallenge onVerified={() => setStatus(s => s === "mfa" ? "ok" : s)} onSignOut={signOut} />;
  if (setup) return <div className="login-wrap"><div className="login">
    <h1 style={{ fontSize: 20, margin: 0 }}>パスワードの設定</h1>
    <p className="muted" style={{ margin: 0, fontSize: 13 }}>次回からメールアドレスとパスワードでログインできます。</p>
    <PasswordForm email={session.user.email ?? ""} onDone={onDone} cancel={signOut} />
  </div></div>;
  return children;
}
