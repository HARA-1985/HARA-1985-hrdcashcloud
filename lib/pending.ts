import type { Doc } from "./types";

// 取消分を含め、既に支払に紐付いた書類を再登録候補にしない。
export function awaitingPayment(doc: Doc) {
  return !!doc.mf_box_file_id && Array.isArray(doc.payments) && doc.payments.length === 0
    && (doc.doc_type === "invoice" || doc.doc_type === "receipt");
}
