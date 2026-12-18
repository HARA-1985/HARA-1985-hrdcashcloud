import test from "node:test";
import assert from "node:assert/strict";
import { createClient, type Session } from "@supabase/supabase-js";
import { authenticate, authMessage, passwordError, sessionKey, verifyAuthLink } from "../lib/auth";
import { idleClock, IDLE_LIMIT_MS } from "../lib/idle";
import { POST as invite } from "../app/api/invite/route";

const origin = "https://app.example.test";
const email = "test@example.test";
const user = { id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", email, aud: "authenticated" };
const sample = "  sample value  ";
const token = (id: string, iat = 1) =>
  "eyJhbGciOiJIUzI1NiJ9." + Buffer.from(JSON.stringify({ session_id: id, iat, aal: "aal1", exp: 4102444800 })).toString("base64url") + ".eHl6";

function client() {
  const calls: { path: string; grant: string | null; body: Record<string, unknown> }[] = [];
  const { auth } = createClient("https://auth.example.test", "mock", {
    auth: { flowType: "pkce", persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (req, init) => {
      const u = new URL(req instanceof Request ? req.url : req);
      const path = u.pathname.replace("/auth/v1/", "");
      const body = JSON.parse(String(init?.body ?? "{}"));
      calls.push({ path, grant: u.searchParams.get("grant_type"), body });
      if (path === "signup" || path === "user") return Response.json(user);
      if (path === "recover") return Response.json({});
      if (path === "token" || path === "verify") return Response.json({
        access_token: token("one"), refresh_token: "mock", expires_in: 3600, token_type: "bearer", user
      });
      throw new Error("Unexpected request " + path);
    } }
  });
  return { auth, calls };
}

test("通常ログインはパスワードで認証し、メールを送らない", async () => {
  const { auth, calls } = client();
  const r = await authenticate(auth, "login", "  " + email, sample, null, origin);
  assert.equal(r.error, null);
  assert.equal(r.sent, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].grant, "password");
  assert.equal(calls[0].body.email, email);
  assert.equal(calls[0].body.password, sample);
  assert.equal((await auth.mfa.getAuthenticatorAssuranceLevel()).data?.currentLevel, "aal1");
  assert.equal(authMessage({code:"user_not_found"}, "login"), authMessage({code:"invalid_credentials"}, "login"));
});

test("新規登録はパスワードと登録の種類を保持。確認メールは再設定と区別する", async () => {
  const { auth, calls } = client();
  const r = await authenticate(auth, "signup", email, sample, "accounting_firm", origin);
  assert.equal(r.sent, true);
  assert.equal(calls[0].path, "signup");
  assert.equal(calls[0].body.password, sample);
  assert.deepEqual(calls[0].body.data, { signup_kind: "accounting_firm" });
  const result = await verifyAuthLink(auth, new URL(origin + "/?code=signup"));
  assert.equal(result?.setPassword, false);
});

test("初回設定と再設定にPKCEを利用。パスワードをメール送信時に渡さない", async () => {
  const { auth, calls } = client();
  const r = await authenticate(auth, "reset", email, sample, null, origin);
  assert.equal(r.sent, true);
  assert.equal(calls[0].path, "recover");
  assert.ok(calls[0].body.code_challenge);
  assert.equal(calls[0].body.password, undefined);
  const result = await verifyAuthLink(auth, new URL(origin + "/?code=recovery"));
  assert.equal(result?.setPassword, true);
  assert.equal(calls[1].grant, "pkce");
  assert.ok(calls[1].body.code_verifier);
  assert.equal((await auth.updateUser({password:sample})).error, null);
  assert.equal(calls.at(-1)?.body.password, sample);
  assert.ok(passwordError("short", "short"));
  assert.ok(passwordError(sample, sample.trim()));
  assert.equal(passwordError(sample, sample), "");
});

test("招待は初回設定に進む。旧ログインリンクや無効なコードでは進まない", async () => {
  const { auth, calls } = client();
  await assert.rejects(verifyAuthLink(auth, new URL(origin + "/?token_hash=old&type=magiclink")));
  await assert.rejects(verifyAuthLink(auth, new URL(origin + "/?error=expired")));
  await assert.rejects(verifyAuthLink(auth, new URL(origin + "/?code=missing-verifier")));
  assert.equal(calls.length, 0);
  const result = await verifyAuthLink(auth, new URL(origin + "/?token_hash=test&type=invite"));
  assert.equal(result?.setPassword, true);
  assert.equal(calls[0].body.type, "invite");
});

test("5時間の境界、再読込、他タブ、スリープ復帰、セッションの切替", () => {
  const store = new Map<string,string>();
  let time = 100;
  const open = (key: string) => idleClock(key, k => store.get(k) ?? null, (k,v) => store.set(k,v), () => time);
  const key = (id: string, n: number) => sessionKey({ access_token: token(id,n) } as Session);
  const first = open(key("a", 1));
  assert.equal(IDLE_LIMIT_MS, 18000000);
  time += 30 * 60 * 1000;
  assert.equal(first(false), 16200000);
  const second = open(key("a", 2));
  assert.equal(second(false), 16200000);
  time += 16199999;
  assert.equal(first(false), 1);
  assert.equal(second(true), IDLE_LIMIT_MS);
  time += 1;
  assert.equal(first(false), IDLE_LIMIT_MS - 1);
  time += IDLE_LIMIT_MS - 1;
  assert.equal(first(false), 0);
  assert.equal(open(key("a",3))(true), 0);
  time += 10 * IDLE_LIMIT_MS;
  assert.equal(second(true), 0);
  assert.equal(open(key("b",1))(false), IDLE_LIMIT_MS);
});

test("会社への招待では既存ユーザーの認証リンクを発行せず、初回設定用の秘密も招待者に返さない", async t => {
  const companyId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: origin, SUPABASE_SERVICE_ROLE_KEY: "test",
    APP_ORIGIN: origin, SMTP_HOST: "" });
  let existing = true, generated = 0;
  t.mock.method(globalThis, "fetch", async (req:RequestInfo | URL, init?:RequestInit) => {
    const u = new URL(req instanceof Request ? req.url : req), p = u.pathname;
    if (p === "/auth/v1/user") return Response.json({ id: companyId });
    if (p === "/rest/v1/profiles") return Response.json(u.searchParams.has("email") ? (existing ? [user] : []) : {is_hrd_staff:false});
    if (p === "/rest/v1/rpc/svc_company_role") return Response.json([{role:"owner",usable:true}]);
    if (p === "/auth/v1/admin/users/" + user.id) return Response.json(user);
    if (p === "/auth/v1/admin/generate_link") {
      generated++;
      assert.equal(JSON.parse(String(init?.body)).type, "invite");
      return Response.json({...user, hashed_token:"test-secret", verification_type:"invite"});
    }
    if (p === "/rest/v1/memberships" || p === "/rest/v1/audit_logs") return Response.json({});
    throw new Error("Unexpected request " + p);
  });
  for (existing of [true, false]) {
    const response = await invite(new Request(origin, {method:"POST",headers:{authorization:"Bearer test"},
      body:JSON.stringify({companyId, email, role:"member"})}));
    const result = await response.json();
    assert.equal(result.link, origin + "/?login");
    assert.equal(result.existing, existing);
    assert.equal(generated, existing ? 0 : 1);
    assert.doesNotMatch(JSON.stringify(result), /test-secret/);
  }
});
