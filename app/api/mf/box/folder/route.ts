import { authorize, json } from "@/lib/server";
import { BoxScopeMissing, MfNotConnected, mfConfig } from "@/lib/mf";
import { fieldKeys, folderPathOf, isDocFile, listBoxFiles } from "@/lib/box-list";
import { fromBoxMeta } from "@/lib/extract";
import { issuedFile } from "@/lib/receivables";
import { screenBox } from "@/lib/billing-document";

/**
 * クラウドBoxの書類（PDF・画像）をフォルダ情報つきで一括取得する。読み取りのみ。
 * 画面側でフォルダをクリックして絞り込む（パスの手入力は不要）。
 */
export async function POST(req: Request) {
  const cfg = mfConfig();
  if (!cfg) return json({ error: "マネーフォワードAPIの接続情報が未設定です" }, 501);
  const body = await req.json().catch(() => ({}));
  const a = await authorize(req, body.companyId);
  if ("error" in a) return json({ error: a.error }, a.status);
  if (!a.role || a.role === "viewer") return json({ error: "権限がありません" }, 403);

  const page = body.page ?? 1;
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000000) return json({ error: "ページ指定が不正です" }, 400);
  try {
    const { files, pages, truncated, nextPage } = await listBoxFiles(cfg, a.admin, body.companyId, 8, page);
    const docs = files.filter((f) => f.is_trashed !== true && isDocFile(f) && /^[0-9a-f-]{36}$/i.test(String(f.file_id ?? "")));
    // 長大な IN 条件や PostgREST の行数上限で、登録済みが未取込に戻らないようにする。
    const done = new Set<string>();
    for (let i = 0; i < docs.length; i += 75) {
      const { data, error } = await a.admin.from("documents").select("mf_box_file_id")
        .eq("company_id", body.companyId).in("mf_box_file_id", docs.slice(i, i + 75).map((f) => String(f.file_id)));
      if (error) throw new Error("登録済みの書類を確認できません。更新してください");
      for (const d of data ?? []) done.add(d.mf_box_file_id);
    }
    const withFolder = docs.filter((f) => folderPathOf(f) !== null).length;

    // 原因調査用：項目名と件数だけを記録（ファイル名・金額などの値は記録しない）
    console.info(JSON.stringify({ tag: "box_folder_scan", company: body.companyId, files: files.length, docs: docs.length, withFolder, truncated, fields: fieldKeys(files) }));

    const { data: co } = await a.admin.from("companies").select("name").eq("id", body.companyId).single();
    const items = docs.map((f) => {
      const folder = folderPathOf(f) ?? "";
      const screening = screenBox(f, [co?.name ?? ""], folder);
      const meta = fromBoxMeta(f);
      const dateRaw = ["transaction_date", "issued_at", "created_at", "uploaded_at", "updated_at"].map((k) => f[k]).find((v) => typeof v === "string") as string | undefined;
      return {
        id: String(f.file_id), page: pages.get(String(f.file_id)), name: String(f.file_name ?? ""), size: Number(f.content_length ?? 0),
        folder, screening, issued: issuedFile(String(f.file_name ?? ""),co?.name ?? "",folder,String(f.document_type_name ?? f.document_type ?? "")), imported: done.has(String(f.file_id)),
        payee: meta.payee ?? null, amount: meta.amount ?? null, date: meta.issue ?? (dateRaw ? dateRaw.slice(0, 10) : null),
      };
    });
    return json({ ok: true, items, truncated, nextPage, totalFiles: files.length, folderSupported: withFolder > 0, fields: withFolder > 0 ? undefined : fieldKeys(files) });
  } catch (e) {
    console.error(JSON.stringify({ tag: "box_folder_error", company: body.companyId, message: (e as Error).message.slice(0, 300) }));
    return json({ error: (e as Error).message }, e instanceof MfNotConnected || e instanceof BoxScopeMissing ? 409 : 502);
  }
}
