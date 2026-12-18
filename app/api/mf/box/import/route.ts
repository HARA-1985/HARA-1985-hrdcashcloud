import crypto from "node:crypto";
import { authorize, json } from "@/lib/server";
import { folderPathOf, listBoxFiles, type BoxFile } from "@/lib/box-list";
import { confirmedInvoice, eligible, screenBox, type Screening } from "@/lib/billing-document";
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

  const results: { fileId: string; ok: boolean; docId?: string; fileName?: string; message?: string; internal?: boolean; extracted?: Extracted; linked?: boolean; exists?: boolean; skipped?: Screening }[] = [];
  const checkOnly = body.checkOnly === true;
  const linkOnly = !checkOnly && body.linkOnly === true;
  const confirmed = !checkOnly && ids.length === 1 && body.confirmedInvoiceId === ids[0];
  const expected = body.group === "payment" ? "payment" : "invoice";
  const inScope = (s: Screening) => eligible(s) && (confirmed || s.kind === expected);
  const pageCache = new Map<number, BoxFile[]>();
  const bucket = await a.admin.storage.getBucket("inbox");
  const privateBucket = !!bucket.data && bucket.data.public === false;
  if (checkOnly && ids.length !== 1) return json({ error: "確認する資料を1件選択してください" }, 400);
  const { data: co } = await a.admin.from("companies").select("name").eq("id", body.companyId).single();
  const ownNames = [co?.name ?? ""].filter(Boolean);
  for (const fid of ids) {
    let verifiedLink = false;
    try {
      const { data: exists, error: lookupError } = await a.admin.from("documents").select("id").eq("company_id", body.companyId).eq("mf_box_file_id", fid).maybeSingle();
      if (lookupError) throw new Error("取込済みの確認に失敗しました");
      if (exists) { results.push({ fileId: fid, ok: false, exists: true, message: "取り込み済みです" }); continue; }
      let f: BoxFile;
      let listOnly = false;
      try {
        const meta = await boxRequest(cfg, a.admin, body.companyId, `/${fid}`);
        if (!meta.ok) throw new MfApiError(meta.status, (await boxErrorCode(meta)) || "ファイル情報を取得できませんでした");
        const mj = (await meta.json()) as BoxFile & { file?: BoxFile };
        f = mj.file ?? mj;
      } catch (e) {
        // 他サービス由来の原本は個別情報も取得できないことがある。
        // リンク用に同じ会社の一覧を再確認する。クライアントからはページ番号だけを受け取る。
        if (!(e instanceof BoxInternalFile) || !(linkOnly || checkOnly)) throw e;
        const page = body.pages?.[fid];
        if (!Number.isSafeInteger(page) || page < 1 || page > 1000000) throw new Error("Boxの書類一覧を更新し、再選択してください");
        let files = pageCache.get(page);
        if (!files) {
          files = (await listBoxFiles(cfg, a.admin, body.companyId, 1, page)).files;
          pageCache.set(page, files);
        }
        const match = files.find(item => item.file_id === fid);
        if (!match) throw new Error("Boxの一覧が変わりました。更新して書類を再選択してください");
        f = match;
        listOnly = true;
      }
      if (String(f.file_id ?? "") !== fid) throw new Error("Boxの応答が要求と一致しません");
      if (f.is_trashed === true) throw new Error("ゴミ箱にあるファイルです");
      const name = String(f.file_name ?? "box-file").replace(/[\x00-\x1f\x7f/\\]/g, "_").slice(0, 200);
      verifiedLink = /\.(pdf|png|jpe?g|heic|webp)$/i.test(name);
      if ((linkOnly || listOnly) && !verifiedLink) throw new Error("PDF・画像を選んでください");
      const screening = confirmed ? confirmedInvoice : screenBox(f, ownNames, folderPathOf(f) ?? "");
      // ファイル名・種別で対象外と分かれば、ダウンロードもAI読取も行わない。
      if (docType === "invoice" && !inScope(screening)) {
        results.push({ fileId: fid, ok: false, skipped: screening, message: screening.reason + "。保存していません" });
        continue;
      }
      if (listOnly && checkOnly) {
        results.push({ fileId: fid, ok: false, internal: true, message: "Boxの原本と個別情報は取得制限があります。一覧で書類を確認できました。「原本リンクで登録」を利用してください。保存はしていません。" });
        continue;
      }
      if (Number(f.content_length ?? 0) > MAX_BYTES && !linkOnly) throw new Error("20MBを超えるため原本リンクで登録してください");

      let path: string | null = null;
      let size = Number(f.content_length) || null;
      let mime: string | null = null;
      let extracted: Extracted | undefined;
      // Boxの本人認証済みメタデータのみで原本へのリンクを登録することもできる。
      if (linkOnly) {
        if (docType === "invoice") extracted = { ...fromBoxMeta(f), method: "box", screening };
      } else {
        if (!privateBucket) throw new Error("非公開の一時保管先 inbox を確認できません。原本リンクで登録できます");
        const bytes = await boxDownload(cfg, a.admin, body.companyId, fid, MAX_BYTES);
        size = bytes.byteLength;
        mime = sniff(bytes);
        if (!mime) throw new Error("PDF・画像以外のファイルは取り込めません");
        if (!checkOnly) {
          if (docType === "invoice") {
            const result = await extractInvoice(bytes, mime, f, ownNames, name, confirmed);
            if (!inScope(result.screening)) {
              results.push({ fileId: fid, ok: false, skipped: result.screening, message: result.screening.reason });
              continue;
            }
            extracted = result;
          }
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
      const internal = e instanceof BoxInternalFile;
      const message = checkOnly && verifiedLink && internal
        ? "Boxの原本は取得制限があります。ファイル情報は取得できました。「原本リンクで登録」を利用してください。保存はしていません。"
        : (e as Error).message.slice(0, 200);
      results.push({ fileId: fid, ok: false, message, internal });
      if (e instanceof MfNotConnected || e instanceof BoxScopeMissing) break;
    }
  }
  if (checkOnly) return json({ ok: true, results });
  console.info(JSON.stringify({ tag: "box_import", requested: ids.length, saved: results.filter((r) => r.ok).length, linkOnly, privateBucket }));
  await a.admin.from("audit_logs").insert({ company_id: body.companyId, actor: a.user.id, action: "insert", table_name: "documents", detail: { event: "mf_box_import", results: results.map((r) => ({ fileId: r.fileId, ok: r.ok, message: r.message })) } });
  return json({ ok: true, results });
}
