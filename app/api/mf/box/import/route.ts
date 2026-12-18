import crypto from "node:crypto";
import { authorize, json } from "@/lib/server";
import { parseBoxName } from "@/lib/boxname";
import { extractInvoice, fromBoxMeta, type Extracted } from "@/lib/extract";
import { BoxInternalFile, BoxScopeMissing, MfApiError, MfNotConnected, boxDownload, boxErrorCode, boxRequest, mfConfig } from "@/lib/mf";

const MAX_BYTES = 20 * 1024 * 1024; // 一時保管バケットの上限に合わせる

function sniff(b: Uint8Array): string | null {
  const head = Buffer.from(b.subarray(0, 12));
  if (head.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (head.subarray(4, 12).toString("latin1").startsWith("ftypheic") || head.subarray(4, 12).toString("latin1").startsWith("ftypmif1")) return "image/heic";
  return null;
}

/** 選んだBoxファイルを取り込み、請求書として登録待ちにする（原本はBoxにあるので保存済み扱い） */
export async function POST(req: Request) {
  const cfg = mfConfig();
  if (!cfg) return json({ error: "マネーフォワードAPIの接続情報が未設定です" }, 501);
  const body = await req.json().catch(() => ({}));
  const a = await authorize(req, body.companyId);
  if ("error" in a) return json({ error: a.error }, a.status);
  if (!a.role || a.role === "viewer") return json({ error: "権限がありません" }, 403);
  const ids: string[] = Array.isArray(body.fileIds) ? body.fileIds.filter((x: unknown) => typeof x === "string" && /^[0-9a-f-]{36}$/i.test(x)).slice(0, 20) : [];
  if (!ids.length) return json({ error: "取り込むファイルを選んでください" }, 400);
  const docType = body.docType === "receipt" ? "receipt" : "invoice";

  const results: { fileId: string; ok: boolean; docId?: string; fileName?: string; message?: string; internal?: boolean; extracted?: Extracted; linked?: boolean; exists?: boolean }[] = [];
  const checkOnly = body.checkOnly === true;
  const linkOnly = body.linkOnly === true;
  const bucket = await a.admin.storage.getBucket("inbox");
  const privateBucket = !!bucket.data && bucket.data.public === false;
  if (checkOnly && ids.length !== 1) return json({ error: "確認する資料を1件選択してください" }, 400);
  const { data: co } = await a.admin.from("companies").select("name").eq("id", body.companyId).single();
  const ownNames = [co?.name ?? ""].filter(Boolean);
  for (const fid of ids) {
    try {
      const { data: exists, error: lookupError } = await a.admin.from("documents").select("id").eq("company_id", body.companyId).eq("mf_box_file_id", fid).maybeSingle();
      if (lookupError) throw new Error("取込済みの確認に失敗しました");
      if (exists) { results.push({ fileId: fid, ok: false, exists: true, message: "取り込み済みです" }); continue; }
      const meta = await boxRequest(cfg, a.admin, body.companyId, `/${fid}`);
      if (!meta.ok) throw new MfApiError(meta.status, (await boxErrorCode(meta)) || "ファイル情報を取得できませんでした");
      const mj = (await meta.json()) as Record<string, unknown> & { file?: Record<string, unknown> };
      const f = (mj.file ?? mj) as Record<string, unknown>;
      if (String(f.file_id ?? "") !== fid) throw new Error("Boxの応答が要求と一致しません");
      if (f.is_trashed === true) throw new Error("ゴミ箱にあるファイルです");
      if (Number(f.content_length ?? 0) > MAX_BYTES && !linkOnly) throw new Error("20MBを超えるため原本リンクで登録してください");
      const name = String(f.file_name ?? "box-file").replace(/[\x00-\x1f\x7f/\\]/g, "_").slice(0, 200);

      let path: string | null = null;
      let size = Number(f.content_length) || null;
      let mime: string | null = null;
      let extracted: Extracted | undefined;
      // Boxの本人認証済みメタデータのみで原本へのリンクを登録することもできる。
      if (linkOnly) {
        if (!/\.(pdf|png|jpe?g|heic|webp)$/i.test(name)) throw new Error("PDF・画像を選んでください");
        if (docType === "invoice") extracted = { ...fromBoxMeta(f), method: "box" };
      } else {
        if (!privateBucket) throw new Error("非公開の一時保管先 inbox を確認できません。原本リンクで登録できます");
        const bytes = await boxDownload(cfg, a.admin, body.companyId, fid, MAX_BYTES);
        size = bytes.byteLength;
        mime = sniff(bytes);
        if (!mime) throw new Error("PDF・画像以外のファイルは取り込めません");
        if (!checkOnly) {
          if (docType === "invoice") extracted = await extractInvoice(bytes, mime, f, ownNames).catch(() => ({ method: "none" as const }));
          path = `${body.companyId}/${crypto.randomUUID()}-${name.replace(/[^\w.\-]+/g, "_")}`;
          const up = await a.admin.storage.from("inbox").upload(path, bytes, { contentType: mime, upsert: false });
          if (up.error) throw new Error("一時保管に失敗しました。原本リンクで登録できます");
        }
      }
      if (checkOnly) {
        results.push({ fileId: fid, ok: true, message: "Boxの原本を取得できました。一時保管先は非公開です。書類は保存していません" });
        continue;
      }
      if (extracted) {
        const uploaded = new Date(String(f.uploaded_at ?? ""));
        const year = uploaded.getUTCFullYear();
        const parsed = parseBoxName({ fileName: name, folder: "", boxId: fid }, year);
        if (!parsed.skip && parsed.due && Number.isFinite(year)) {
          // 年をまたぐ振込日を、アップロード月の近くの年に合わせる。
          const delta = Number(parsed.due.slice(5, 7)) - (uploaded.getUTCMonth() + 1);
          const due = String(year + (delta < -6 ? 1 : delta > 6 ? -1 : 0)) + parsed.due.slice(4);
          if (new Date(due).toISOString().slice(0, 10) === due) {
            if (!extracted.due) extracted.due = due;
            if (!extracted.payee && parsed.payee) extracted.payee = parsed.payee;
            if (!extracted.amount && parsed.amount) extracted.amount = parsed.amount;
            extracted.note = "ファイル名を含む推定です。原本で金額と支払日をご確認ください";
            if (extracted.method === "none" || linkOnly) extracted.method = "filename";
          }
        } else if (linkOnly && !extracted.payee && !extracted.amount) extracted.method = "none";
      }
      const { data: doc, error } = await a.admin.from("documents").insert({
        company_id: body.companyId, doc_type: docType, file_name: name, mime_type: mime, size_bytes: size,
        temp_path: path, mf_box_file_id: fid, mf_box_status: "stored", source: "mf_box", uploaded_by: a.user.id, ocr: extracted ?? null,
      }).select("id").single();
      if (error || !doc) {
        if (path) await a.admin.storage.from("inbox").remove([path]);
        if (error?.code === "23505") { results.push({ fileId: fid, ok: false, exists: true, message: "取り込み済みです" }); continue; }
        throw new Error("書類の保存に失敗しました（" + (error?.code ?? "応答なし") + "）");
      }
      results.push({ fileId: fid, ok: true, docId: doc.id, fileName: name, extracted, linked: linkOnly });
    } catch (e) {
      results.push({ fileId: fid, ok: false, message: (e as Error).message.slice(0, 200), internal: e instanceof BoxInternalFile });
      if (e instanceof MfNotConnected || e instanceof BoxScopeMissing) break;
    }
  }
  if (checkOnly) return json({ ok: true, results });
  console.info(JSON.stringify({ tag: "box_import", requested: ids.length, saved: results.filter((r) => r.ok).length, linkOnly, privateBucket }));
  await a.admin.from("audit_logs").insert({ company_id: body.companyId, actor: a.user.id, action: "insert", table_name: "documents", detail: { event: "mf_box_import", results: results.map((r) => ({ fileId: r.fileId, ok: r.ok, message: r.message })) } });
  return json({ ok: true, results });
}
