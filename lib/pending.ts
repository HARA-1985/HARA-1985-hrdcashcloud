import type { Doc } from "./types";
import { eligible, screenName, type Screening } from "./billing-document";

export function docScreening(doc: Doc, own = ""): Screening {
  const ocr = doc.ocr as { screening?: Screening; folder?: string } | null;
  const s = ocr?.screening;
  if (s && ["invoice", "payment", "review", "exclude"].includes(s.kind) && typeof s.reason === "string") return s;
  return screenName(doc.file_name ?? "", [own], typeof ocr?.folder === "string" ? ocr.folder : "");
}

export function unlinkedInvoice(doc: Doc) {
  return doc.doc_type === "invoice" && Array.isArray(doc.payments) && !doc.payments.length
    && (!!doc.mf_box_file_id || !!(doc.ocr as {screening?: unknown} | null)?.screening);
}

// 取消分を含め、既に支払に紐付いた書類を再登録候補にしない。
export function awaitingPayment(doc: Doc, own = "") {
  if (doc.doc_type === "receipt") return !!doc.mf_box_file_id && Array.isArray(doc.payments) && !doc.payments.length;
  return unlinkedInvoice(doc) && eligible(docScreening(doc, own));
}
