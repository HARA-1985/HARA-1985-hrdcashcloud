import { authorize, json } from "@/lib/server";
import { extractInvoice } from "@/lib/extract";
import { eligible } from "@/lib/billing-document";

/** アップロード済みの請求書から支払情報を読み取る（サーバー側で一時保管ファイルを読む） */
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const a = await authorize(req, body.companyId);
  if ("error" in a) return json({ error: a.error }, a.status);
  if (!a.role || a.role === "viewer") return json({ error: "権限がありません" }, 403);
  // 書類行を作る前に、この会社の一時保管先で内容を判定する。
  if (typeof body.uploadId === "string") {
    if (!/^[0-9a-f-]{36}$/i.test(body.uploadId) || typeof body.fileName !== "string") return json({ error: "ファイルの指定が不正です" }, 400);
    const path = body.companyId + "/" + body.uploadId + "-screen";
    const dl = await a.admin.storage.from("inbox").download(path);
    if (dl.error || !dl.data) return json({ error: "書類の内容を確認できませんでした" }, 400);
    if (dl.data.size > 20 * 1024 * 1024) return json({ error: "ファイルが大きすぎます" }, 400);
    const mime = dl.data.type.split(";")[0];
    if (!/^(application\/pdf|image\/(jpeg|png|webp|heic))$/.test(mime)) return json({ error: "PDF・画像を指定してください" }, 400);
    const { data: co } = await a.admin.from("companies").select("name").eq("id", body.companyId).single();
    const extracted = await extractInvoice(new Uint8Array(await dl.data.arrayBuffer()), mime, null, [co?.name ?? ""], body.fileName, body.confirmedInvoice === true);
    return json({ ok: true, extracted });
  }
  if (typeof body.docId !== "string" || !/^[0-9a-f-]{36}$/i.test(body.docId)) return json({ error: "書類の指定が不正です" }, 400);

  const { data: doc } = await a.admin.from("documents").select("id,company_id,temp_path,mime_type,size_bytes,file_name,doc_type").eq("id", body.docId).eq("company_id", body.companyId).maybeSingle();
  if (!doc?.temp_path) return json({ error: "書類が見つかりません" }, 404);
  if (doc.doc_type !== "invoice" || !doc.temp_path.startsWith(body.companyId + "/")) return json({ error: "請求書以外は対象外です" }, 400);
  if ((doc.size_bytes ?? 0) > 20 * 1024 * 1024) return json({ error: "ファイルが大きすぎます" }, 400);
  const dl = await a.admin.storage.from("inbox").download(doc.temp_path);
  if (dl.error || !dl.data) return json({ error: "ファイルを読めませんでした" }, 500);
  const bytes = new Uint8Array(await dl.data.arrayBuffer());
  const { data: co } = await a.admin.from("companies").select("name").eq("id", body.companyId).single();
  const extracted = await extractInvoice(bytes, doc.mime_type ?? "application/pdf", null, [co?.name ?? ""].filter(Boolean), doc.file_name);
  await a.admin.from("documents").update({ ocr: extracted }).eq("doc_type","invoice").is("account_title",null).eq("id", doc.id).eq("company_id", body.companyId);
  if (!eligible(extracted.screening)) return json({ ok: false, error: extracted.screening.reason, skipped: extracted.screening }, 422);
  return json({ ok: true, extracted });
}
