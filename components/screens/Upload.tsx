"use client";
import { AccountOptions, PostingFields, usePostings } from "../PostingFields";
import { billFileFields, cleanPosting, clues, posting, suggest, type Posting } from "@/lib/posting";
import { validDate } from "@/lib/receivables";
import { awaitingPayment, docScreening, unlinkedInvoice } from "@/lib/pending";
import { confirmedInvoice, eligible, needsOriginal, screenName, type Screening } from "@/lib/billing-document";
import { useMemo, useRef, useState } from "react";
import type { Ctx } from "../ctx";
import { sb } from "@/lib/supabase";
import { parseDate, toISO, yen } from "@/lib/format";
import { ACCOUNT_TITLES, type Doc, type Kind } from "@/lib/types";
import Icon from "../Icon";
import { parseBoxName, parseRows } from "@/lib/boxname";
import { CF_SECTIONS, cfItemOf, cfSectionOf, payeeCfMap } from "@/lib/view";

interface Draft {
  entry?:Posting; ex?:Ex;
  key: string; docId: string; file: string;
  payee: string; item: string; amount: string; due: string; kind: Kind; account: string; bank: string;
  saving?: boolean; saved?: boolean; method?: Ex["method"]; note?: string; paymentData?: boolean;
}
interface Ex { clues?:string[]; screening?: Screening; payee?: string; amount?: number; due?: string; issue?: string; regNo?: string; invoiceNo?: string; method: "filename" | "box" | "text" | "ai" | "none"; note?: string }
const METHOD_LABEL: Record<Ex["method"], string> = { filename: "ファイル名から推定", box: "Boxの取引情報", text: "PDFから読み取り", ai: "AIで読み取り", none: "読み取りできず" };

async function authedPost(path: string, payload: unknown) {
  const { data } = await sb().auth.getSession();
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token ?? ""}` }, body: JSON.stringify(payload) });
  return { ok: res.ok, j: await res.json().catch(() => ({})) };
}

const MAX = 20 * 1024 * 1024;
const OK_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/heic", "image/webp"];

function endOfMonth() { const t = new Date(); return toISO(new Date(t.getFullYear(), t.getMonth() + 1, 0)); }

/** ファイル名から相手先の候補を作る（例：202611_株式会社サンプル_請求書.pdf → 株式会社サンプル） */
function guessPayee(name: string) {
  const base = name.replace(/\.[^.]+$/, "").replace(/[_\-\s]+/g, " ");
  const parts = base.split(" ").filter((s) => s && !/^\d+$/.test(s) && !/(請求書|invoice|receipt|領収書|レシート)/i.test(s));
  return parts[0] ?? "";
}

export default function Upload({ ctx, mode }: { ctx: Ctx; mode: "invoice" | "expense" }) {
  const [over, setOver] = useState(false);
  const [edited, setEdited] = useState<Draft[]>([]);
  const confirmation = useRef<HTMLElement>(null);
  const saving = useRef(new Set<string>());
  const [uploading, setUploading] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const isExp = mode === "expense";
  const [paymentsOnly, setPaymentsOnly] = useState(false);
  const [skipped, setSkipped] = useState<{ file: File; boxId?: string; reason: string }[]>([]);
  const [changing, setChanging] = useState(false);

  const applyEx = (d: Draft, ex?: Ex): Draft => {
    if (!ex) return d;
    const payee = ex.payee ? (ctx.payees.find((p) => p.name.replace(/\s/g, "") === ex.payee!.replace(/\s/g, ""))?.name ?? ex.payee) : d.payee;
    const prior = ctx.payments.find((p) => p.payee_name === payee);
    return {
      ...d, payee, amount: ex.amount ? String(ex.amount) : d.amount, due: ex.due ?? d.due,
      item: ex.invoiceNo ? `請求書 ${ex.invoiceNo}` : d.item, method: ex.method, note: ex.note,
      // 同じ支払先の過去の設定（区分・勘定科目・口座）を引き継ぐ
      ...(prior ? { kind: prior.kind, account: prior.account_title, bank: prior.bank_account_id ?? d.bank } : {}),
    };
  };
  const newDraft = (docId: string, file: string, ex?: Ex): Draft => {
    const fromFile=billFileFields(file);
    const fallback=!isExp && (ex?.screening ?? screenName(file,[ctx.company.name])).kind==="invoice";
    const merged:Ex|undefined=fallback ? {...ex,method:ex?.method || "filename",
      payee:ex?.payee || fromFile.payee, amount:ex?.amount || fromFile.amount, issue:ex?.issue || fromFile.issue,
      note:(!ex?.amount && fromFile.amount) || (!ex?.issue && fromFile.issue) ? "ファイル名から補完しました。計上日・金額・支払日を原本で確認してください" : ex?.note} : ex;
    return applyEx({
    key: docId, docId, file, ex:merged, paymentData: !isExp && (ex?.screening ?? screenName(file, [ctx.company.name])).kind === "payment",
    payee: isExp ? (ctx.me?.display_name ?? "") : guessPayee(file), item: isExp ? "立替経費精算" : "",
    amount: "", due: fallback && !ex?.due ? "" : endOfMonth(), kind: "spot", account: isExp ? "未払金" : "買掛金", bank: ctx.banks[0]?.id ?? "",
    }, merged);
  };
  const pendingDocs = ctx.docs.filter((d) => d.company_id === ctx.company.id && awaitingPayment(d, ctx.company.name) && d.doc_type === (isExp ? "receipt" : "invoice"));
  const held = isExp ? [] : ctx.docs.filter(d => d.company_id === ctx.company.id && unlinkedInvoice(d) && !eligible(docScreening(d, ctx.company.name)));
  const current = new Set(edited.map((d) => d.docId));
  const allDrafts = [...edited, ...pendingDocs.filter((d) => !current.has(d.id)).map((d) =>
    newDraft(d.id, d.file_name, (d.ocr as Ex | null) ?? undefined))];
  const refs=usePostings(ctx.company.id,ctx.canWrite && !isExp ? allDrafts.filter(d=>!d.saved).map(d=>d.docId) : []);
  const byId=new Map(ctx.docs.map(d=>[d.id,d]));
  function suggestion(d:Draft) {
    const remote=refs.suggestions[d.docId];
    if (remote && remote.reason!=="要確認") return remote;
    return suggest({accounts:refs.accounts,history:[]},d.payee,null,d.ex?.clues?.length ? d.ex.clues : clues(d.file));
  }
  function entryFor(d:Draft):Posting {
    const a=suggestion(d);
    return d.entry ?? posting(byId.get(d.docId)) ?? {account:a.account,cf:a.cf,pl:a.pl,date:validDate(d.ex?.issue) ? d.ex.issue : d.due};
  }
  const paymentCount = allDrafts.filter(d => d.paymentData && !d.saved).length;
  const invoiceCount = allDrafts.filter(d => !d.paymentData && !d.saved).length;
  const showPayments = !isExp && paymentCount > 0 && (paymentsOnly || !invoiceCount);
  const drafts = allDrafts.filter(d => !!d.paymentData === showPayments);
  function setDrafts(change: (ds: Draft[]) => Draft[]) {
    setEdited((prev) => {
      const ids = new Set(prev.map((d) => d.docId));
      return change([...prev, ...allDrafts.filter((d) => !ids.has(d.docId))]);
    });
  }
  const addDrafts = (ds: Draft[]) => {
    if (ds.length) setPaymentsOnly(!!ds[0].paymentData);
    setDrafts((cur) => [...ds.filter((d) => !cur.some((c) => c.key === d.key)), ...cur]);
  };

  async function classify(doc: Doc, restore: boolean) {
    if (!ctx.canWrite || changing || !unlinkedInvoice(doc)) return;
    const screening: Screening = restore ? confirmedInvoice : { kind: "exclude", reason: "手動で対象外に設定" };
    const ocr = doc.ocr && typeof doc.ocr === "object" ? doc.ocr : {};
    setChanging(true);
    try {
      const { error, data } = await sb().from("documents").update({ ocr: { ...ocr, screening } })
        .eq("company_id", ctx.company.id).eq("id", doc.id).eq("doc_type","invoice").is("account_title",null).select("id").single();
      if (error || !data) { ctx.toast("分類を変更できませんでした", true); return; }
      await ctx.reload();
      setEdited(ds => ds.filter(d => d.docId !== doc.id));
      if (restore) setPaymentsOnly(false);
      ctx.toast(restore ? "請求書の登録待ちに戻しました" : "登録待ちから外しました。書類は残ります");
    } finally { setChanging(false); }
  }

  async function handle(files: File[], boxFileId?: string, confirmed = false): Promise<number> {
    let okCount = 0;
    if (!ctx.canWrite) { ctx.toast("閲覧のみの権限では登録できません", true); return 0; }
    const manual = confirmed && files.length === 1;
    if (!manual) setSkipped([]);
    const defer = (file: File, reason: string) => setSkipped(prev => [...prev.filter(x => x.file !== file), { file, boxId: boxFileId, reason }]);
    const ok = files.filter((f) => {
      if (f.size > MAX) { ctx.toast(`${f.name}：20MBを超えています`, true); return false; }
      if (f.type && !OK_TYPES.includes(f.type)) { ctx.toast(`${f.name}：PDF・画像のみ登録できます`, true); return false; }
      const decision = screenName(f.name, [ctx.company.name]);
      if (!isExp && !manual && !eligible(decision) && !needsOriginal(decision)) { defer(f, decision.reason); return false; }
      return true;
    });
    if (!ok.length) return 0;
    const accepted: Draft[] = [];
    setUploading((n) => n + ok.length);
    await Promise.all(ok.map(async (f) => {
      const uploadId = crypto.randomUUID();
      const path = `${ctx.company.id}/${uploadId}-screen`;
      const mime = f.type || (/\.pdf$/i.test(f.name) ? "application/pdf" : /\.jpe?g$/i.test(f.name) ? "image/jpeg" : "image/" + f.name.split(".").pop()?.toLowerCase());
      const bucket = sb().storage.from("inbox");
      let discard = false;
      try {
        const up = await bucket.upload(path, f, { contentType: mime, upsert: false });
        if (up.error) { ctx.toast(`${f.name}：アップロードに失敗しました（${up.error.message}）`, true); return; }
        discard = true;
        let ex: Ex | undefined;
        if (!isExp) {
          const r = await authedPost("/api/documents/extract", { companyId: ctx.company.id, uploadId, fileName: f.name, confirmedInvoice: manual });
          ex = r.j.extracted as Ex | undefined;
          if (!r.ok || !ex?.screening || !eligible(ex.screening)) {
            defer(f, r.j.error ?? ex?.screening?.reason ?? "判定できませんでした"); return;
          }
        }
        discard = false;
        const { data, error } = await sb().from("documents").insert({
          company_id: ctx.company.id, doc_type: isExp ? "receipt" : "invoice", file_name: f.name,
          mime_type: mime, size_bytes: f.size, temp_path: path, ocr: ex ?? null,
          ...(boxFileId ? { mf_box_file_id: boxFileId, source: "mf_box", mf_box_status: "stored" } : {}),
        }).select("id").single();
        if (error || !data) {
          discard = !!error?.code;
          ctx.toast(error?.code === "23505" ? `${f.name}：このBoxファイルは取り込み済みです` : `${f.name}：登録に失敗しました（${error?.message}）`, true);
          return;
        }
        setSkipped(prev => prev.filter(x => x.file !== f));
        accepted.push(newDraft(data.id, f.name, ex));
        okCount++;
      } catch {
        ctx.toast(`${f.name}：通信に失敗しました。登録状況を確認してください`, true);
      } finally {
        setUploading(n => n - 1);
        if (discard) {
          const clean = await bucket.remove([path]).catch(() => null);
          if (!clean || clean.error) ctx.toast("一時ファイルの削除に失敗しました", true);
        }
      }
    }));
    if (accepted.length) addDrafts(accepted.sort((a, b) => Number(a.paymentData) - Number(b.paymentData)));
    ctx.reload();
    return okCount;
  }

  async function save(d: Draft) {
    const amount = Number(d.amount.replace(/[^\d]/g, ""));
    if (!d.payee.trim() || !amount || !d.due) { ctx.toast("支払先・金額・支払日を入力してください", true); return; }
    if (saving.current.has(d.docId) || d.saved || !ctx.canWrite) return;
    const entry=entryFor(d);
    if (!isExp && !cleanPosting(entry)) { ctx.toast("計上日・勘定科目・予算区分を確認してください",true); return; }
    saving.current.add(d.docId);
    setDrafts((ds) => ds.map((x) => (x.key === d.key ? { ...x, saving: true } : x)));
    const payee = ctx.payees.find((p) => p.name === d.payee.trim());
    const fail=(message:string)=>{
      saving.current.delete(d.docId);
      setDrafts(ds=>ds.map(x=>x.key===d.key?{...x,saving:false}:x));
      ctx.toast(message,true);
    };
    const doc=byId.get(d.docId);
    const original=doc?.ocr ?? d.ex ?? {};
    const due=parseDate(d.due);
    const folder_month=toISO(new Date(due.getFullYear(),due.getMonth(),1));
    const claim=crypto.randomUUID();
    if (!isExp) {
      // 入金への切替と同じ書類を同時に確定しない。債務科目と費用科目は別々に保持する。
      const {data,error}=await sb().from("documents").update({folder_month,account_title:d.account,
        ocr:{...(typeof original==="object"?original:{}),posting:{account:entry.account.trim(),date:entry.date,pl:entry.pl,cf:entry.cf},claim}})
        .eq("id",d.docId).eq("company_id",ctx.company.id).eq("doc_type","invoice").is("account_title",null).select("id").maybeSingle();
      if (error || !data) {fail("書類を確定できません。別画面での登録や入金予定を確認してください");await ctx.reload();return;}
    }
    const { error } = await sb().from("payments").insert({
      // 同一書類を別タブや通信再試行から登録しても、同じ主キーになる。
      id: d.docId, company_id: ctx.company.id, due_date: d.due, payee_id: payee?.id ?? null, payee_name: d.payee.trim(), item: d.item.trim() || null,
      amount, kind: d.kind, source: isExp ? "expense" : "invoice", bank_account_id: d.bank || null, account_title: d.account, document_id: d.docId, ...(!isExp ? {cf_item:entry.cf} : {}),
    });
    if (!error) {
      const folderError=isExp && (await sb().from("documents").update({folder_month,account_title:d.account}).eq("id",d.docId).eq("company_id",ctx.company.id)).error;
      ctx.toast(folderError ? "登録済みです。書類は未仕分けにあります" : "支払予定に登録しました",!!folderError);
    } else if (!isExp && error.code!=="23505") {
      // 応答不明の場合は支払の有無を確認してから予約を解除する。
      const check=await sb().from("payments").select("id").eq("company_id",ctx.company.id).eq("document_id",d.docId).limit(1);
      if (!check.error && !check.data.length) await sb().from("documents").update({folder_month:null,account_title:null,ocr:original})
        .eq("company_id",ctx.company.id).eq("id",d.docId).eq("doc_type","invoice").eq("ocr->>claim",claim);
    }
    saving.current.delete(d.docId);
    setDrafts((ds) => ds.map((x) => (x.key === d.key ? { ...x, saving: false, saved: !error } : x)));
    if (error?.code === "23505") setDrafts((ds) => ds.filter((x) => x.key !== d.key));
    if (error) ctx.toast(error.code === "23505" ? "登録済みです。支払予定をご確認ください" : error.message, true);
    if (!error || error.code === "23505") ctx.reload();
  }

  const upd = (key: string, patch: Partial<Draft>) => setDrafts((ds) => ds.map((x) => (x.key === key ? { ...x, ...patch } : x)));

  return (
    <div className="stack" style={{ gap: 16 }}>
    {!isExp && ctx.canWrite && <div className="row wrap" style={{gap:10}}>
      <span className="grow muted" style={{fontSize:13}}>受取請求書を支払予定に登録します。取引先に発行した請求書は入金予定から登録できます。</span>
      <button className="btn btn-sm" onClick={()=>ctx.go("issued")}>Boxの発行請求書から入金予定を作成</button>
    </div>}
    {ctx.canWrite && allDrafts.length > 0 && (
      <section className="card pad row wrap" style={{ gap: 12 }} aria-live="polite">
        <strong>支払予定の登録待ち</strong>
        {isExp ? <span>立替経費 {invoiceCount}件</span> : <div className="row wrap" style={{ gap: 6 }}>
          <button className={"pill" + (!showPayments ? " is-on" : "")} aria-pressed={!showPayments} onClick={() => setPaymentsOnly(false)} disabled={!invoiceCount}>請求書 {invoiceCount}件</button>
          <button className={"pill" + (showPayments ? " is-on" : "")} aria-pressed={showPayments} onClick={() => setPaymentsOnly(true)} disabled={!paymentCount}>支払データ {paymentCount}件</button>
        </div>}
        <button className="btn btn-primary" onClick={() => confirmation.current?.scrollIntoView({ block: "start" })}>内容を確認する</button>
        <button className="btn" onClick={() => ctx.go("folders")}>書類フォルダ</button>
        <button className="btn" onClick={() => ctx.go("schedule")}>支払予定</button>
      </section>
    )}
    {ctx.canWrite && held.length > 0 && <details className="card pad">
      <summary style={{ cursor: "pointer", fontSize: 14 }}>取込済みの要確認・対象外 {held.length}件（登録待ちから除外）</summary>
      <p className="muted" style={{ fontSize: 13 }}>支払予定の一括登録には含まれません。請求書がある場合は、原本を確認して1件ずつ戻せます。</p>
      <div style={{ maxHeight: 290, overflow: "auto" }}>
        {held.map(d => <div key={d.id} className="list-row wrap" style={{ fontSize: 13 }}>
          <button className="btn btn-sm" onClick={() => ctx.openDoc(d.id)}>原本</button>
          <span className="grow" style={{ overflowWrap: "anywhere" }}>{d.file_name}</span>
          <span className="muted">{docScreening(d, ctx.company.name).reason}</span>
          <button className="btn btn-sm" disabled={changing} onClick={() => classify(d, true)}>請求書として戻す</button>
        </div>)}
      </div>
    </details>}
    {ctx.mf?.status === "connected" && ctx.canWrite && (
      <BoxImport ctx={ctx} docType={isExp ? "receipt" : "invoice"} onImported={(list) => { addDrafts(list.map((x) => newDraft(x.docId, x.fileName, x.extracted))); }}
        onManual={(file, boxId) => handle([file], boxId)} />
    )}
    {!isExp && ctx.canWrite && <BoxListImport ctx={ctx} />}
    {!isExp && ctx.canWrite && <ManualListImport ctx={ctx} />}
    {!isExp && ctx.canWrite && <AccountTitleEditor ctx={ctx} />}
    {skipped.length > 0 && <details className="card pad">
      <summary style={{ cursor: "pointer" }}>今回、登録しなかったファイル {skipped.length}件</summary>
      {skipped.map(({file, reason, boxId}, i) => <div className="list-row wrap" key={i} style={{ fontSize: 13 }}>
        <span className="grow">{file.name}</span><span>{reason}</span>
        <button className="btn btn-sm" disabled={!!uploading} onClick={() => handle([file], boxId, true)}>請求書と確認して取り込む</button>
      </div>)}
    </details>}
    <div className="grid-auto" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))", alignItems: "start" }}>
      <label
        className={"drop" + (over ? " is-over" : "")}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); handle(Array.from(e.dataTransfer.files)); }}
      >
        <div style={{ width: 64, height: 64, borderRadius: 18, background: "#EAEDFC", display: "flex", alignItems: "center", justifyContent: "center" }}>
          <Icon name="upload" size={30} color="#2440D8" />
        </div>
        <span style={{ fontSize: 20, fontWeight: 700 }}>{isExp ? "領収書・レシートをドロップ" : "請求書をドロップ"}</span>
        <span className="muted" style={{ fontSize: 14, maxWidth: 380, lineHeight: 1.7 }}>
          {isExp ? "画像・PDFをドロップ" : "請求書と支払データを判定します。領収書・経費精算書・見積書などは除きます。"}
        </span>
        <span className="btn" style={{ pointerEvents: "none" }}>ファイルを選択</span>
        <input ref={inputRef} className="sr" type="file" multiple accept=".pdf,.jpg,.jpeg,.png,.heic,.webp" onChange={(e) => { handle(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
        <span className="muted" style={{ fontSize: 12 }}>PDF・JPG・PNG・HEIC（20MBまで）</span>
        {uploading > 0 && <span className="chip st-wait">確認中 {uploading}件…</span>}
      </label>

      <section ref={confirmation} className="card pad stack" style={{ gap: 14, minHeight: 340, scrollMarginTop: 90 }}>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h2 className="h2">{isExp ? "立替経費" : showPayments ? "支払データ" : "請求書"}の確認・支払予定への登録</h2>
        </div>
        {!isExp && ctx.canWrite && drafts.length>0 && <>
          <AccountOptions accounts={refs.accounts}/>
          <span className="muted" style={{fontSize:13}}>{refs.syncing?"MF会計を参照中…":refs.status}　計上日は請求日を使い、不明な場合は支払日を仮入力します。確認後に科目別・予算別に集計します。</span>
        </>}
        {drafts.length === 0 && <div className="empty">ファイルを置くと、ここに表示されます</div>}
        {(() => {
          const ready = drafts.filter((d) => !d.saved && !d.saving && (isExp || (!!refs.suggestions[d.docId] && (!!d.entry || !suggestion(d).reason.includes("要確認")) && cleanPosting(entryFor(d)))) && d.payee.trim() && Number(d.amount.replace(/[^\d]/g, "")) > 0 && d.due);
          return ready.length > 1 ? (
            <div className="row wrap" style={{ gap: 10, padding: "10px 12px", borderRadius: 10, background: "#F2F4FE" }}>
              <span style={{ fontSize: 13 }}>登録に必要な項目がそろっている <strong className="num">{ready.length}件</strong></span>
              <button type="button" className="btn btn-sm btn-primary" onClick={async () => { for (const d of ready) await save(d); }}>内容を確認したのでまとめて登録</button>
            </div>
          ) : null;
        })()}
        <datalist id="payees">{ctx.payees.map((p) => <option key={p.id} value={p.name} />)}</datalist>
        {ctx.canWrite && drafts.map((d) => (
          <div key={d.key} className="stack" style={{ gap: 10, padding: 14, borderRadius: 12, background: d.saved ? "#F1F8F4" : "#F7F6F3", border: "1px solid #E4E2DC" }}>
            <div className="row" style={{ gap: 10 }}>
              <button type="button" className="btn btn-sm" onClick={() => ctx.openDoc(d.docId)}><Icon name="doc" size={14} />表示</button>
              <span className="grow muted" style={{ fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{d.file}</span>
              {d.method && !d.saved && <span className={"chip " + (d.method === "none" ? "st-err" : "st-auto")} title={d.note}>{METHOD_LABEL[d.method]}</span>}
              {!isExp && !d.saved && <button type="button" className="btn btn-sm" disabled={changing || d.saving}
                onClick={() => { const doc = ctx.docs.find(x => x.id === d.docId); if (doc) classify(doc, false); else ctx.toast("書類を更新中です。少し待ってお試しください", true); }}>対象外にする</button>}
              {d.saved && <span className="chip st-ok">登録済 {yen(Number(d.amount.replace(/[^\d]/g, "")))}</span>}
            </div>
            {!d.saved && (
              <>
                {!isExp && <span className="muted" style={{fontSize:12}}>勘定科目　{d.entry ? "手動で設定" : !refs.suggestions[d.docId] ? "照合中…" : suggestion(d).reason}</span>}
                {d.note && <span className="muted" style={{ fontSize: 12 }}>{d.note}</span>}
                <div className="grid-auto" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10 }}>
                  <label className="field" style={{ gridColumn: "span 2" }}><span>{isExp ? "立替した人" : "支払先"}</span><input className="inp" list="payees" value={d.payee} onChange={(e) => upd(d.key, { payee: e.target.value })} /></label>
                  <label className="field"><span>金額（税込）</span><input className="inp num" inputMode="numeric" value={d.amount} onChange={(e) => upd(d.key, { amount: e.target.value })} placeholder="0" /></label>
                  <label className="field"><span>支払日</span><input className="inp" type="date" value={d.due} onChange={(e) => upd(d.key, { due: e.target.value })} /></label>
                  <label className="field" style={{ gridColumn: "span 2" }}><span>内容</span><input className="inp" value={d.item} onChange={(e) => upd(d.key, { item: e.target.value })} /></label>
                  <label className="field"><span>区分</span>
                    <select className="inp" value={d.kind} onChange={(e) => upd(d.key, { kind: e.target.value as Kind })}><option value="spot">臨時</option><option value="fixed">毎月固定</option></select>
                  </label>
                  {!isExp && <PostingFields entry={entryFor(d)} change={entry=>upd(d.key,{entry})}/>}
                  <label className="field"><span>決済用の債務科目</span>
                    <select className="inp" value={d.account} onChange={(e) => upd(d.key, { account: e.target.value })}>{ACCOUNT_TITLES.map((a) => <option key={a}>{a}</option>)}</select>
                  </label>
                  <label className="field" style={{ gridColumn: "span 2" }}><span>振込元口座</span>
                    <select className="inp" value={d.bank} onChange={(e) => upd(d.key, { bank: e.target.value })}>
                      <option value="">未設定</option>{ctx.banks.map((b) => <option key={b.id} value={b.id}>{b.bank_name} {b.branch_name ?? ""}</option>)}
                    </select>
                  </label>
                </div>
                <button type="button" className="btn btn-primary" disabled={d.saving || (!isExp && !refs.suggestions[d.docId])} onClick={() => save(d)}>{d.saving ? "登録中…" : "支払予定に登録"}</button>
              </>
            )}
          </div>
        ))}
      </section>
    </div>
    </div>
  );
}

/* ---------- クラウドBoxから取り込む（フォルダをクリックで選ぶ） ---------- */
interface BoxItem { id: string; page?: number; name: string; size: number; date: string | null; folder: string; imported: boolean; blocked?: boolean; payee?: string | null; amount?: number | null; screening: Screening }
type ImportResult = { fileId: string; ok: boolean; docId?: string; fileName?: string; message?: string; internal?: boolean; exists?: boolean; extracted?: Ex; skipped?: Screening };

const LAST_FOLDER_KEY = "hrd.boxFolder.v2";
const store = {
  get: (k: string) => { try { return window.localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { window.localStorage.setItem(k, v); } catch { /* noop */ } },
};

function BoxImport({ ctx, docType, onImported, onManual }: { ctx: Ctx; docType: "invoice" | "receipt"; onImported: (list: { docId: string; fileName: string; extracted?: Ex }[]) => void; onManual: (file: File, boxId: string) => Promise<number> }) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState<BoxItem[] | null>(null);
  const [group, setGroup] = useState<"invoice" | "payment" | "other">("invoice");
  const filterBills = docType === "invoice";
  const individual = filterBills && group === "other";
  const [folderSupported, setFolderSupported] = useState(true);
  const [nextPage, setNextPage] = useState<number | null>(null);
  const [report, setReport] = useState("");
  const [cur, setCur] = useState<string>("");
  const [withSub, setWithSub] = useState(false);
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const lastFolder = store.get(`${LAST_FOLDER_KEY}:${ctx.company.id}`);

  async function call(path: string, payload: unknown) {
    try { return await authedPost(path, payload); }
    catch { return { ok: false, j: { error: "通信が途切れました。最新に更新して取込状況を確認してください" } }; }
  }

  async function load(page = 1) {
    setBusy(true); setReport("");
    const { ok, j } = await call("/api/mf/box/folder", { companyId: ctx.company.id, page });
    setBusy(false);
    if (!ok || !Array.isArray(j.items)) { setReport(j.error ?? "クラウドBoxの取得に失敗しました"); return; }
    const items = (j.items as BoxItem[]).map(it => ({ ...it, screening: it.screening ?? screenName(it.name, [ctx.company.name], it.folder) }));
    const combined = [...new Map([...(page > 1 ? all ?? [] : []), ...items].map((it) => [it.id, it])).values()];
    setAll(combined); setFolderSupported(combined.some((it) => it.folder)); setNextPage(j.nextPage ?? null);
    if (page === 1) {
      setPicked(new Set());
      const target = cur || lastFolder || "";
      setCur(target && combined.some((it) => it.folder === target || it.folder.startsWith(target + "/")) ? target : "");
      ctx.reload();
    }
  }
  function openPanel() {
    const next = !open;
    setOpen(next);
    if (next && !all && !busy) load();
  }
  function goFolder(path: string) {
    setCur(path); setPicked(new Set()); setQ("");
    if (path) store.set(`${LAST_FOLDER_KEY}:${ctx.company.id}`, path);
  }

  // 現在のフォルダ直下のサブフォルダ（件数つき）
  const subfolders = useMemo(() => {
    if (!all || !folderSupported) return [] as { path: string; name: string; count: number; pending: number }[];
    const m = new Map<string, { count: number; pending: number }>();
    for (const it of all) {
      if (!it.folder) continue;
      if (cur && !(it.folder === cur || it.folder.startsWith(cur + "/"))) continue;
      const rest = cur ? it.folder.slice(cur.length + 1) : it.folder;
      if (!rest) continue;
      const name = rest.split("/")[0];
      const path = cur ? `${cur}/${name}` : name;
      const v = m.get(path) ?? { count: 0, pending: 0 };
      v.count++; if (!it.imported) v.pending++;
      m.set(path, v);
    }
    return [...m.entries()].map(([path, v]) => ({ path, name: path.split("/").pop() ?? path, ...v })).sort((a, b) => a.name.localeCompare(b.name, "ja"));
  }, [all, cur, folderSupported]);

  // 表示するファイル
  const matches = useMemo(() => {
    if (!all) return [] as BoxItem[];
    const kw = q.trim().toLowerCase();
    return all.filter((it) => {
      if (folderSupported) {
        if (withSub) { if (cur && !(it.folder === cur || it.folder.startsWith(cur + "/"))) return false; }
        else if (it.folder !== cur) return false;
      }
      return !kw || it.name.toLowerCase().includes(kw) || (it.payee ?? "").toLowerCase().includes(kw);
    }).sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || a.name.localeCompare(b.name, "ja"));
  }, [all, cur, withSub, q, folderSupported]);

  const invoices = matches.filter(it => it.screening.kind === "invoice");
  const payments = matches.filter(it => it.screening.kind === "payment");
  const others = matches.filter(it => !eligible(it.screening));
  const files = !filterBills ? matches : group === "invoice" ? invoices : group === "payment" ? payments : others;
  const pending = files.filter((f) => !f.imported);
  const selected = pending.filter(it => picked.has(it.id)).map(it => it.id);
  const crumbs = cur ? cur.split("/") : [];

  const pagesFor = (ids: string[]) => Object.fromEntries((all ?? []).filter(it => ids.includes(it.id)).map(it => [it.id, it.page]));
  async function check(id: string) {
    setBusy(true); setReport("原本の取得と保管先を確認しています…");
    const { j } = await call("/api/mf/box/import", { companyId: ctx.company.id, fileIds: [id], pages: pagesFor([id]), docType, group, checkOnly: true });
    setReport(j.results?.[0]?.message ?? j.error ?? "確認できませんでした");
    setBusy(false);
  }
  async function importIds(ids: string[], linkOnly = false, confirmed?: BoxItem) {
    if (!ids.length) return;
    if (individual && (!confirmed || ids.length !== 1 || confirmed.id !== ids[0] ||
      !window.confirm(`${confirmed.name}\n判定理由　${confirmed.screening.reason}\n原本を確認し、請求書として取り込みますか？`))) return;
    if (ids.length > 10 && !window.confirm(`${ids.length}件の${linkOnly ? "原本リンク" : "書類"}を取り込みます。支払予定は確認後に登録します。続けますか？`)) return;
    setBusy(true); setReport("");
    let okN = 0, blockedN = 0, ngN = 0, skipN = 0; let firstErr = "";
    for (let i = 0; i < ids.length; i += 3) {
      const batch = ids.slice(i, i + 3);
      setProgress(`取り込み中… ${Math.min(i + batch.length, ids.length)} / ${ids.length}件`);
      const { ok, j } = await call("/api/mf/box/import", { companyId: ctx.company.id, fileIds: batch, pages: pagesFor(batch), docType, group, linkOnly, confirmedInvoiceId: confirmed?.id });
      if (!ok) { firstErr = j.error ?? "取り込めませんでした"; ngN += ids.length - i; break; }
      const res = (j.results ?? []) as ImportResult[];
      const good = res.filter((r) => r.ok && r.docId).map((r) => ({ docId: r.docId!, fileName: r.fileName ?? "", extracted: r.extracted }));
      if (good.length) onImported(good);
      const goodIds = new Set(res.filter((r) => r.ok || r.exists).map((r) => r.fileId));
      const blockedIds = new Set(res.filter((r) => r.internal).map((r) => r.fileId));
      okN += good.length; blockedN += blockedIds.size;
      const skips = new Map(res.filter(r => r.skipped).map(r => [r.fileId, r.skipped!]));
      skipN += skips.size;
      const other = res.filter((r) => !r.ok && !r.internal && !r.skipped);
      ngN += other.length; if (!firstErr && other[0]) firstErr = other[0].message ?? "";
      setAll((curAll) => curAll?.map((it) => (goodIds.has(it.id) ? { ...it, imported: true } : skips.has(it.id) ? { ...it, screening: skips.get(it.id)! } : blockedIds.has(it.id) ? { ...it, blocked: true } : it)) ?? null);
      setPicked((p) => { const n = new Set(p); goodIds.forEach((b) => n.delete(b)); skips.forEach((_, id) => n.delete(id)); return n; });
      if (res.length !== batch.length) { ngN += ids.length - i - res.length; firstErr ||= "中断しました。最新に更新してください"; break; }
    }
    setBusy(false); setProgress("");
    const parts = [`${linkOnly ? "原本リンク" : "書類"}を${okN}件保存しました`];
    if (okN) parts.push("書類フォルダの「未仕分け」にあります。「内容を確認する」から支払予定に登録してください");
    if (skipN) parts.push(`${skipN}件は選択した種類と異なるか判定できないため保存しませんでした`);
    if (blockedN) parts.push(`${blockedN}件は原本の取得制限があります。「原本リンクで登録」または行ごとのファイル選択をご利用ください`);
    if (ngN) parts.push(`${ngN}件未処理　${firstErr}`);
    setReport(parts.join("。"));
    ctx.reload();
  }

  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const kb = (n: number) => (n >= 1048576 ? (n / 1048576).toFixed(1) + "MB" : Math.max(1, Math.round(n / 1024)) + "KB");

  return (
    <section className="card pad stack" style={{ gap: 12 }}>
      <div className="row wrap" style={{ gap: 10, justifyContent: "space-between" }}>
        <div className="row" style={{ gap: 10 }}>
          <Icon name="folders" size={20} color="#2440D8" />
          <h2 className="h2">マネーフォワード クラウドBoxから取り込む</h2>
        </div>
        <div className="row" style={{ gap: 8 }}>
          {open && all && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => load()}>最新に更新</button>}
          <button type="button" className="btn btn-sm" onClick={openPanel} aria-expanded={open}>{open ? "閉じる" : "Boxの書類を表示"}</button>
        </div>
      </div>

      {open && report && <div role="status" style={{ padding: 12, background: "#F2F4FE", borderRadius: 10, fontSize: 14 }}>{report}
        {!all && !busy && <button className="btn btn-sm" onClick={() => load()}>再試行</button>}
      </div>}
      {open && !all && busy && <div className="skeleton" style={{ height: 120 }} aria-label="読み込み中" />}

      {open && all && (
        <>
          {!folderSupported && (
            <div className="stack" style={{ gap: 8, padding: 12, borderRadius: 10, background: "#FFF8F3", border: "1px solid #F0C9AE", fontSize: 13, lineHeight: 1.7 }}>
              <span>Boxからフォルダ情報が届いていないため、取得した範囲をファイル名で絞り込めます。</span>
            </div>
          )}

          {folderSupported && (
            <>
              {/* パンくず */}
              <nav aria-label="フォルダの場所" className="row wrap" style={{ gap: 4, fontSize: 14 }}>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => goFolder("")} style={{ fontWeight: cur ? 400 : 700 }}>すべてのフォルダ</button>
                {crumbs.map((c, i) => {
                  const path = crumbs.slice(0, i + 1).join("/");
                  return (
                    <span key={path} className="row" style={{ gap: 4 }}>
                      <span className="muted">›</span>
                      <button type="button" className="btn btn-sm btn-ghost" onClick={() => goFolder(path)} style={{ fontWeight: i === crumbs.length - 1 ? 700 : 400 }}>{c}</button>
                    </span>
                  );
                })}
                {lastFolder && lastFolder !== cur && (
                  <button type="button" className="btn btn-sm" style={{ marginLeft: "auto" }} onClick={() => goFolder(lastFolder)}>前回のフォルダ：{lastFolder.split("/").pop()}</button>
                )}
              </nav>

              {/* サブフォルダ */}
              {subfolders.length > 0 && (
                <div className="grid-auto" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: 10 }}>
                  {subfolders.map((f) => (
                    <button key={f.path} type="button" className="tile" onClick={() => goFolder(f.path)} style={{ padding: 12 }}>
                      <span className="row" style={{ gap: 8 }}><Icon name="folders" size={18} color="#2440D8" /><strong style={{ fontSize: 14 }}>{f.name}</strong></span>
                      <span className="num muted" style={{ fontSize: 12 }}>{f.count}件{f.pending ? `　未取込 ${f.pending}件` : "　取込済"}</span>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}

          {/* ファイル一覧 */}
          <div className="row wrap" style={{ gap: 10, alignItems: "center" }}>
            <label htmlFor="boxq" className="sr">ファイル名・取引先で絞り込み</label>
            <input id="boxq" className="inp" style={{ flex: "1 1 220px", height: 38 }} placeholder="ファイル名・取引先で絞り込み" value={q} onChange={(e) => { setQ(e.target.value); setPicked(new Set()); }} />
            {folderSupported && subfolders.length > 0 && (
              <label className="row" style={{ gap: 6, fontSize: 13 }}><input type="checkbox" checked={withSub} onChange={(e) => { setWithSub(e.target.checked); setPicked(new Set()); }} style={{ width: 18, height: 18, accentColor: "#2440D8" }} />下のフォルダの書類も表示</label>
            )}
          </div>

          {filterBills && <>
            <div className="row wrap" style={{ gap: 8 }} role="group" aria-label="Box書類の種類">
              {([["invoice", "請求書のみ", invoices.length], ["payment", "支払データ", payments.length], ["other", "要確認・対象外", others.length]] as const).map(([id, label, count]) =>
                <button type="button" key={id} className={"pill" + (group === id ? " is-on" : "")} aria-pressed={group === id}
                  disabled={busy} onClick={() => { setGroup(id); setPicked(new Set()); setReport(""); }}>{label} {count}件</button>)}
            </div>
            <span className="muted" style={{ fontSize: 13 }}>{individual ? "請求書と判断できなかった書類です。原本を確認した場合のみ、1件ずつ取り込めます。" :
              group === "payment" ? "支払通知書・納付書・日付付きの振込指示などが対象です。" :
              "ファイル名とBoxの書類種別から請求書を抽出しました。全選択は表示中の未取込分だけに適用されます。"}</span>
          </>}
          {files.length === 0 ? (
            <div className="empty">この条件に該当する書類がありません{nextPage ? "。続きの書類を読み込めます" : ""}</div>
          ) : (
            <>
              <div className="scroll-x" style={{ maxHeight: 380, overflowY: "auto", border: "1px solid #EFEDE8", borderRadius: 12 }}>
                <table className="tbl">
                  <thead><tr>
                    <th>{!individual && <input disabled={busy} type="checkbox" aria-label="未取込をすべて選択" checked={pending.length > 0 && pending.every((p) => picked.has(p.id))} onChange={(e) => setPicked(e.target.checked ? new Set(pending.map((p) => p.id)) : new Set())} style={{ width: 18, height: 18, accentColor: "#2440D8" }} />}</th>
                    <th>ファイル</th><th>日付</th><th className="r">サイズ</th><th />
                  </tr></thead>
                  <tbody>
                    {files.map((it) => (
                      <tr key={it.id}>
                        <td>{!it.imported && !individual && <input disabled={busy} type="checkbox" aria-label={`${it.name}を選択`} checked={picked.has(it.id)} onChange={() => toggle(it.id)} style={{ width: 18, height: 18, accentColor: "#2440D8" }} />}</td>
                        <td style={{ wordBreak: "break-all" }}>
                          <div style={{ fontWeight: 600 }}>{it.name}</div>
                          {individual && <span className="muted" style={{ fontSize: 12 }}>{it.screening.reason}</span>}
                          {(it.payee || it.amount || (withSub && it.folder !== cur)) && (
                            <div className="muted" style={{ fontSize: 12 }}>{[it.payee, it.amount ? yen(it.amount) : null, withSub && it.folder !== cur ? it.folder : null].filter(Boolean).join(" ・ ")}</div>
                          )}
                        </td>
                        <td className="num nw">{it.date ?? "—"}</td>
                        <td className="num r nw">{kb(it.size)}</td>
                        <td className="nw">
                          {it.imported && <span className="chip st-ok">取込済</span>}
                          {individual && !it.imported && <div className="row wrap" style={{ gap: 6 }}>
                            <a className="btn btn-sm" href={`https://box.moneyforward.com/files/${it.id}`} target="_blank" rel="noopener noreferrer">原本</a>
                            <button className="btn btn-sm" disabled={busy} onClick={() => importIds([it.id], false, it)}>請求書として取込</button>
                            <button className="btn btn-sm" disabled={busy} onClick={() => importIds([it.id], true, it)}>原本リンクで登録</button>
                          </div>}
                          {!it.imported && it.blocked && (
                            <div className="row" style={{ gap: 6 }}>
                              <a className="btn btn-sm" href={`https://box.moneyforward.com/files/${it.id}`} target="_blank" rel="noopener noreferrer">Boxで開く</a>
                              <label className="btn btn-sm btn-primary" style={{ cursor: "pointer" }}>
                                ファイルを置く
                                <input className="sr" type="file" accept=".pdf,.jpg,.jpeg,.png,.heic,.webp" onChange={async (e) => {
                                  const f = e.target.files?.[0]; e.target.value = "";
                                  if (!f) return;
                                  if (!(await onManual(f, it.id))) return;
                                  setPicked((p) => { const n = new Set(p); n.delete(it.id); return n; });
                                  setAll((c) => c?.map((x) => (x.id === it.id ? { ...x, imported: true } : x)) ?? null);
                                }} />
                              </label>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!individual && <div className="row wrap" style={{ gap: 10 }}>
                <span className="muted" style={{ fontSize: 13 }}>{files.length}件中 未取込 {pending.length}件 ・ 選択 {selected.length}件</span>
                {selected.length === 1 && <button className="btn" disabled={busy} onClick={() => check(selected[0])}>取得テスト（保存なし）</button>}
                <button className="btn btn-primary" disabled={busy || !selected.length} onClick={() => importIds(selected)}>選択した書類を取り込む</button>
                <button className="btn" disabled={busy || !selected.length} onClick={() => importIds(selected, true)}>原本リンクで登録</button>
              </div>}
              <p className="muted" style={{ fontSize: 13 }}>原本リンクはBoxのファイル名とリンクを保存します。どちらも支払予定への登録には内容確認が必要です。</p>
            </>
          )}
          {nextPage && <button className="btn" disabled={busy} onClick={() => load(nextPage)}>続きの書類を読み込む（現在 {all.length}件を取得）</button>}
          {progress && <span className="chip st-wait" style={{ alignSelf: "flex-start", height: "auto", padding: "6px 10px" }}>{progress}</span>}
        </>
      )}
    </section>
  );
}

/* ---------- クラウドBoxのファイル一覧から支払予定を一括登録 ---------- */
interface PreviewRow { boxId: string; folder: string; fileName: string; due: string | null; method: string | null; payee: string; amount: number | null; skip?: string; already?: boolean }

function BoxListImport({ ctx }: { ctx: Ctx }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [from, setFrom] = useState(`${new Date().getFullYear()}-01-01`);
  const [to, setTo] = useState(`${new Date().getFullYear()}-12-31`);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const year = Number(from.slice(0, 4)) || new Date().getFullYear();

  const preview = useMemo<PreviewRow[]>(() => {
    const seen = new Set<string>();
    return parseRows(text).filter((r) => (seen.has(r.boxId) ? false : (seen.add(r.boxId), true))).map((r) => {
      const p = parseBoxName(r, year);
      const out = !p.skip && p.due && (p.due < from || p.due > to) ? { ...p, skip: "期間外" } : p;
      return { ...out, already: ctx.docs.some((d) => d.mf_box_file_id === r.boxId) };
    });
  }, [text, from, to, year, ctx.docs]);
  const ok = preview.filter((p) => !p.skip && !p.already);
  const total = ok.reduce((a, p) => a + (p.amount ?? 0), 0);

  async function register() {
    setBusy(true); setResult("");
    const { ok: good, j } = await authedPost("/api/import/box-payments", { companyId: ctx.company.id, rows: parseRows(text), from, to, year });
    setBusy(false);
    if (!good && !j.added) { ctx.toast(j.error ?? (j.errors ?? []).join(" / ") ?? "登録できませんでした", true); return; }
    const msg = `${j.added}件を登録しました（登録済み ${j.already}件・対象外 ${j.skipped?.length ?? 0}件）`;
    setResult(msg + (j.errors?.length ? `。エラー：${j.errors.join(" / ")}` : ""));
    ctx.toast(msg, !!j.errors?.length);
    setText(""); ctx.reload();
  }

  return (
    <section className="card pad stack" style={{ gap: 12 }}>
      <div className="row wrap" style={{ gap: 10, justifyContent: "space-between" }}>
        <div className="row" style={{ gap: 10 }}>
          <Icon name="folders" size={20} color="#2440D8" />
          <h2 className="h2">Boxのファイル一覧から一括登録</h2>
        </div>
        <button type="button" className="btn btn-sm" onClick={() => setOpen((v) => !v)} aria-expanded={open}>{open ? "閉じる" : "開く"}</button>
      </div>
      {open && (
        <>
          <p className="muted" style={{ fontSize: 12, margin: 0 }}>形式：BoxファイルID|フォルダ名|ファイル名（1行1件）</p>
          <label htmlFor="boxlist" className="sr">Boxのファイル一覧</label>
          <textarea id="boxlist" className="inp" style={{ minHeight: 120, fontSize: 12, fontFamily: "ui-monospace, monospace" }} value={text} onChange={(e) => setText(e.target.value)} placeholder="01a1df9a-3986-…|引落|_【1126振替】ヤマト運輸請求書-01_20261031(14460)人形町.pdf" />
          <div className="row wrap" style={{ gap: 10 }}>
            <label className="row" style={{ gap: 6, fontSize: 13 }}>期間 <input id="boxfrom" type="date" className="inp" style={{ height: 36 }} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <span>〜</span>
            <input id="boxto" aria-label="期間の終わり" type="date" className="inp" style={{ height: 36 }} value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
          {preview.length > 0 && (
            <>
              <div className="row wrap" style={{ gap: 12, fontSize: 13 }}>
                <strong>登録する {ok.length}件・<span className="num">{yen(total)}</span></strong>
                <span className="muted">登録済み {preview.filter((p) => p.already).length}件 ・ 対象外 {preview.filter((p) => p.skip).length}件</span>
              </div>
              <div className="scroll-x" style={{ maxHeight: 320, overflowY: "auto", border: "1px solid #EFEDE8", borderRadius: 12 }}>
                <table className="tbl">
                  <thead><tr><th>支払日</th><th>方法</th><th>支払先</th><th className="r">金額</th><th>フォルダ</th><th>状態</th></tr></thead>
                  <tbody>
                    {preview.map((p) => (
                      <tr key={p.boxId} style={p.skip || p.already ? { opacity: 0.5 } : undefined} title={p.fileName}>
                        <td className="num nw">{p.due ?? "—"}</td><td className="nw">{p.method ?? "—"}</td>
                        <td>{p.payee || <span className="muted">{p.fileName}</span>}</td>
                        <td className="num r nw">{p.amount != null ? yen(p.amount) : "—"}</td>
                        <td className="nw">{p.folder}</td>
                        <td className="nw">{p.already ? "登録済み" : p.skip ? p.skip : "登録する"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <button type="button" id="boxlist-register" className="btn btn-primary" style={{ alignSelf: "flex-start" }} disabled={busy || ok.length === 0} onClick={register}>{busy ? "登録中…" : `${ok.length}件を支払予定に登録`}</button>
            </>
          )}
          {result && <p style={{ fontSize: 13, margin: 0 }}>{result}</p>}
        </>
      )}
    </section>
  );
}

/* ---------- 請求書のない支払（口座引落・税金・社会保険・返済・給与など）をまとめて登録 ---------- */
function ManualListImport({ ctx }: { ctx: Ctx }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const rows = text.split(/\r?\n/).map((l) => l.split("\t")).filter((c) => c.length >= 4 && c[0].trim())
    .map(([date, payee, item, amount, kind, method]) => ({ date: date.trim(), payee: payee.trim(), item: (item ?? "").trim(), amount: Number(String(amount).replace(/[^\d]/g, "")), kind, method }));
  const total = rows.reduce((a, r) => a + (r.amount || 0), 0);
  async function register() {
    setBusy(true); setResult("");
    const { ok, j } = await authedPost("/api/import/payments", { companyId: ctx.company.id, rows });
    setBusy(false);
    if (!ok) { ctx.toast(j.error ?? "登録できませんでした", true); return; }
    const msg = `${j.added}件を登録しました（登録済み ${j.already}件${j.invalid?.length ? `・形式エラー ${j.invalid.length}件` : ""}）`;
    setResult(msg); ctx.toast(msg); setText(""); ctx.reload();
  }
  return (
    <section className="card pad stack" style={{ gap: 12 }}>
      <div className="row wrap" style={{ gap: 10, justifyContent: "space-between" }}>
        <div className="row" style={{ gap: 10 }}>
          <Icon name="schedule" size={20} color="#2440D8" />
          <h2 className="h2">請求書のない支払をまとめて登録</h2>
        </div>
        <button type="button" className="btn btn-sm" onClick={() => setOpen((v) => !v)} aria-expanded={open}>{open ? "閉じる" : "開く"}</button>
      </div>
      {open && (
        <>
          <p className="muted" style={{ fontSize: 12, margin: 0 }}>形式：日付⇥支払先⇥内容⇥金額⇥固定/臨時⇥引落/振込（1行1件）</p>
          <label htmlFor="manuallist" className="sr">支払の一覧</label>
          <textarea id="manuallist" className="inp" style={{ minHeight: 120, fontSize: 12, fontFamily: "ui-monospace, monospace" }} value={text} onChange={(e) => setText(e.target.value)} placeholder={"2026-10-15\t日本政策金融公庫\t借入返済\t452287\t固定\t引落"} />
          {rows.length > 0 && (
            <div className="row wrap" style={{ gap: 12 }}>
              <strong style={{ fontSize: 13 }}>{rows.length}件・<span className="num">{yen(total)}</span></strong>
              <button type="button" id="manuallist-register" className="btn btn-primary" disabled={busy} onClick={register}>{busy ? "登録中…" : `${rows.length}件を支払予定に登録`}</button>
            </div>
          )}
          {result && <p style={{ fontSize: 13, margin: 0 }}>{result}</p>}
        </>
      )}
    </section>
  );
}

/** 支払先ごとに 勘定科目（買掛金／未払金）と 支出項目（営業・投資・財務CF）を切り替える */
function AccountTitleEditor({ ctx }: { ctx: Ctx }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [pdfOnly, setPdfOnly] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const cfMap = useMemo(() => payeeCfMap(ctx.payments), [ctx.payments]);
  const groups = useMemo(() => {
    const m = new Map<string, { name: string; ps: typeof ctx.payments }>();
    for (const p of ctx.payments) {
      if (p.status === "cancelled" || p.source === "card") continue;
      if (pdfOnly && !p.document_id) continue;
      const g = m.get(p.payee_name) ?? { name: p.payee_name, ps: [] };
      g.ps.push(p); m.set(p.payee_name, g);
    }
    return [...m.values()].map((g) => {
      const titles = [...new Set(g.ps.map((p) => p.account_title))];
      const cfs = [...new Set(g.ps.map((p) => cfItemOf(p, cfMap)))];
      return { ...g, titles, cfs, pdf: g.ps.filter((p) => p.document_id).length, total: g.ps.reduce((a, p) => a + p.amount, 0) };
    }).filter((g) => !q || g.name.includes(q)).sort((a, b) => b.total - a.total);
  }, [ctx.payments, q, pdfOnly, cfMap]);
  const nAp = groups.filter((g) => g.titles.length === 1 && g.titles[0] === "買掛金").length;
  const nNonOp = groups.filter((g) => g.cfs.some((c) => cfSectionOf(c) !== "op")).length;

  async function apply(ids: string[], patch: { account_title?: string; cf_item?: string }, key: string, label: string) {
    setBusy(key);
    const r1 = await sb().from("payments").update(patch).in("id", ids);
    let err = r1.error;
    if (!err && patch.account_title) {
      const docIds = [...new Set(ctx.payments.filter((p) => ids.includes(p.id) && p.document_id).map((p) => p.document_id!))];
      if (docIds.length) err = (await sb().from("documents").update({ account_title: patch.account_title }).in("id", docIds)).error;
    }
    setBusy(null);
    if (err) { ctx.toast(`変更できませんでした（${err.message}）`, true); return; }
    ctx.toast(`${ids.length}件を「${label}」にしました`); ctx.reload();
  }

  const cfSelect = (value: string, onChange: (v: string) => void, aria: string, disabled: boolean, mixed = false) => (
    <select className="inp" style={{ width: 196, height: 32, padding: "0 8px", fontSize: 13 }} value={mixed ? "" : value} disabled={disabled} aria-label={aria}
      onChange={(e) => e.target.value && onChange(e.target.value)}>
      {mixed && <option value="">（混在）</option>}
      {CF_SECTIONS.map((sec) => (
        <optgroup key={sec.key} label={sec.label}>
          {sec.items.map((it) => <option key={it} value={it}>{sec.label.replace("CF", "")}｜{it}</option>)}
        </optgroup>
      ))}
    </select>
  );

  return (
    <section className="card pad stack" style={{ gap: 12 }}>
      <div className="row wrap" style={{ justifyContent: "space-between", gap: 8 }}>
        <div className="stack" style={{ gap: 2 }}>
          <h2 className="h2">決済用の債務科目・支出項目</h2>
        </div>
        <button type="button" className="btn btn-sm" onClick={() => setOpen((o) => !o)} aria-expanded={open}>{open ? "閉じる" : "開く"}</button>
      </div>
      {open && (
        <>
          <div className="row wrap" style={{ gap: 12 }}>
            <input className="inp" placeholder="支払先で絞り込み" value={q} onChange={(e) => setQ(e.target.value)} aria-label="支払先で絞り込み" style={{ maxWidth: 320 }} />
            <label className="row" style={{ gap: 6, fontSize: 13 }}><input type="checkbox" checked={pdfOnly} onChange={(e) => setPdfOnly(e.target.checked)} />PDFを取り込んだ支払先のみ</label>
          </div>
          <div className="stack" style={{ gap: 0 }}>
            {groups.length === 0 && <div className="empty">該当する支払はありません</div>}
            {groups.map((g) => {
              const cur = g.titles.length === 1 ? g.titles[0] : "";
              const ids = g.ps.map((p) => p.id);
              return (
                <div key={g.name} style={{ borderBottom: "1px solid #EFEDE8", padding: "8px 0" }}>
                  <div className="row wrap" style={{ gap: 10 }}>
                    <button type="button" className="btn btn-sm" onClick={() => setExpanded(expanded === g.name ? null : g.name)} aria-label={`${g.name}の明細`} style={{ minWidth: 30 }}>{expanded === g.name ? "−" : "+"}</button>
                    <span style={{ flex: "1 1 180px", fontWeight: 600, fontSize: 14 }}>{g.name}{g.pdf > 0 && <span className="muted" style={{ fontSize: 11, fontWeight: 400, marginLeft: 6 }}>PDF {g.pdf}件</span>}</span>
                    <span className="num muted" style={{ fontSize: 12 }}>{g.ps.length}件</span>
                    <span className="num" style={{ width: 120, textAlign: "right", fontWeight: 700 }}>{yen(g.total)}</span>
                    <div className="row" style={{ gap: 4 }} role="group" aria-label={`${g.name}の勘定科目`}>
                      {(["買掛金", "未払金"] as const).map((t) => (
                        <button key={t} type="button" disabled={busy === g.name} className={"btn btn-sm" + (cur === t ? " btn-primary" : "")} aria-pressed={cur === t}
                          onClick={() => cur !== t && apply(ids, { account_title: t }, g.name, t)}>{t}</button>
                      ))}
                    </div>
                    {cfSelect(g.cfs[0], (v) => apply(ids, { cf_item: v }, g.name, v), `${g.name}の支出項目`, busy === g.name, g.cfs.length > 1)}
                  </div>
                  {expanded === g.name && (
                    <div className="stack" style={{ gap: 4, padding: "8px 0 4px 40px" }}>
                      {[...g.ps].sort((a, b) => a.due_date.localeCompare(b.due_date)).map((p) => (
                        <div key={p.id} className="row wrap" style={{ gap: 10, fontSize: 13 }}>
                          <span className="num" style={{ width: 86 }}>{p.due_date}</span>
                          <span style={{ flex: "1 1 140px" }} className="muted">{p.item ?? ""}</span>
                          <span className="num" style={{ width: 110, textAlign: "right" }}>{yen(p.amount)}</span>
                          <select className="inp" style={{ width: 110, height: 32, padding: "0 8px", fontSize: 13 }} value={p.account_title} disabled={busy === p.id}
                            onChange={(e) => apply([p.id], { account_title: e.target.value }, p.id, e.target.value)} aria-label={`${p.due_date} ${g.name}の勘定科目`}>
                            {[...new Set([...ACCOUNT_TITLES, p.account_title])].map((t) => <option key={t} value={t}>{t}</option>)}
                          </select>
                          {cfSelect(cfItemOf(p, cfMap), (v) => apply([p.id], { cf_item: v }, p.id, v), `${p.due_date} ${g.name}の支出項目`, busy === p.id)}
                          {p.document_id ? <button type="button" className="btn btn-sm" onClick={() => ctx.openDoc(p.document_id!)}>PDF</button> : <span style={{ width: 46 }} />}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
