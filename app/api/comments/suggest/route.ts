import { authorize, json } from "@/lib/server";

export const maxDuration = 30;

/** 月次の数字から、役員向けのコメント案を作る（ANTHROPIC_API_KEY 設定時のみ） */
export async function POST(req: Request) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return json({ error: "AIが未設定です", code: "no_ai" }, 501);
  const body = await req.json().catch(() => ({}));
  const a = await authorize(req, body.companyId);
  if ("error" in a) return json({ error: a.error }, a.status);
  if (!a.role) return json({ error: "権限がありません" }, 403);
  const facts = String(body.facts ?? "").slice(0, 4000);
  if (!facts) return json({ error: "数字がありません" }, 400);

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5",
      max_tokens: 500,
      system: "あなたは公認会計士です。役員会で読まれる月次の経営コメントを書きます。与えられた数字だけを根拠に、断定しすぎず、日本語で2〜3文・180字以内。良い点と課題を1つずつ含め、金額は万円単位で丸める。前置きや見出しは書かない。",
      messages: [{ role: "user", content: facts }],
    }),
    signal: AbortSignal.timeout(25_000),
  }).catch(() => null);
  if (!res?.ok) return json({ error: "AIの応答がありませんでした" }, 502);
  const j = (await res.json()) as { content?: { type: string; text?: string }[] };
  const text = (j.content?.find((c) => c.type === "text")?.text ?? "").trim().slice(0, 600);
  return text ? json({ ok: true, text }) : json({ error: "AIの応答が空でした" }, 502);
}
