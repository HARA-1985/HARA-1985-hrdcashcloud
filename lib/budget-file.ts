import { unzipSync, strFromU8 } from "fflate";

export type Sheet = { name: string; rows: string[][]; scaled?: boolean };
const clean = (s: string) => s.trim().replace(/^\uFEFF/, "");
const elements = (node: Document | Element, tag: string) => Array.from(node.getElementsByTagNameNS("*", tag));
const content = (node: Document | Element, tag: string) => elements(node, tag).filter((n) => n.parentNode?.nodeName !== "rPh").map((n) => n.textContent).join("");
const column = (ref: string) => [...ref.replace(/\d/g, "")].reduce((n, x) => n * 26 + x.charCodeAt(0) - 64, 0) - 1;

export function parseDelimited(text: string): string[][] {
  const sep = text.includes("\t") ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [], value = "", quoted = false;
  text = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  for (let i = 0; i <= text.length; i++) {
    const c = text[i] ?? "\n";
    if (c === '"') {
      if (quoted && text[i + 1] === '"') { value += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && (c === sep || c === "\n")) {
      row.push(clean(value)); value = "";
      if (row.length > 512 || rows.length > 10000) throw new Error("取込範囲を絞ってください");
      if (c === "\n") { rows.push(row); row = []; }
    } else value += c;
  }
  if (quoted) throw new Error("CSVの引用符が閉じていません");
  return rows;
}

/** 端末上で必要なXMLと埋め込みブックだけを開く。数式・マクロ・外部参照は実行しない。 */
export function readTables(bytes: Uint8Array, name: string): Sheet[] {
  if (bytes.length > 20 * 1024 * 1024) throw new Error("資料は20MB以内にしてください");
  if (/\.(csv|tsv|txt)$/i.test(name)) {
    let text: string;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch { text = new TextDecoder("shift-jis").decode(bytes); }
    return [{ name, rows: parseDelimited(text) }];
  }
  let remaining = 48 * 1024 * 1024, parts = 0, cells = 0;
  function unpack(data: Uint8Array, pattern: RegExp) {
    return unzipSync(data, { filter: (e) => {
      if (!pattern.test(e.name)) return false;
      remaining -= e.originalSize;
      if (remaining < 0 || ++parts > 300) throw new Error("展開後の表が大きすぎます。必要なシートだけ選んでください");
      return true;
    } });
  }
  function xml(bytes: Uint8Array) {
    if (!bytes) throw new Error("資料に必要なデータがありません");
    const raw = strFromU8(bytes);
    if (/<!DOCTYPE|<!ENTITY/i.test(raw)) throw new Error("未対応のXML形式です");
    const doc = new DOMParser().parseFromString(raw, "application/xml");
    if (elements(doc, "parsererror").length) throw new Error("表を読み取れませんでした");
    return doc;
  }
  const sheets: Sheet[] = [];
  function book(data: Uint8Array, prefix: string, activeOnly: boolean) {
    const files = unpack(data, /^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/sheet\d+\.xml)$/);
    const workbook = xml(files["xl/workbook.xml"]);
    const active = Number(elements(workbook, "workbookView")[0]?.getAttribute("activeTab") ?? 0);
    const rels = new Map(elements(xml(files["xl/_rels/workbook.xml.rels"]), "Relationship").map((r) =>
      [r.getAttribute("Id"), r.getAttribute("Target")?.replace(/^\/?xl\//, "")]));
    const strings = files["xl/sharedStrings.xml"] ? elements(xml(files["xl/sharedStrings.xml"]), "si").map((s) => content(s, "t")) : [];
    const styles = files["xl/styles.xml"] && xml(files["xl/styles.xml"]);
    const formats = new Map(styles ? elements(styles, "numFmt").map((f) => [f.getAttribute("numFmtId"), f.getAttribute("formatCode")]) : []);
    const xfs = styles && elements(styles, "cellXfs")[0];
    const styleCodes = xfs ? elements(xfs, "xf").map((f) => formats.get(f.getAttribute("numFmtId")) ?? "") : [];
    elements(workbook, "sheet").forEach((sheet, index) => {
      if ((activeOnly && index !== active) || /hidden/i.test(sheet.getAttribute("state") ?? "")) return;
      const file = files["xl/" + rels.get(sheet.getAttribute("r:id"))];
      if (!file) return;
      const rows: string[][] = [];
      let scaled = false;
      for (const row of elements(xml(file), "row")) {
        const n = Number(row.getAttribute("r")) - 1;
        if (!Number.isInteger(n) || n < 0 || n > 50000) continue;
        const line: string[] = [];
        for (const c of elements(row, "c")) {
          const ref = c.getAttribute("r") || "";
          if (!/^[A-Z]{1,3}\d+$/.test(ref)) continue;
          const i = column(ref);
          if (i >= 512) continue;
          const type = c.getAttribute("t");
          const v = content(c, "v");
          let value = type === "s" ? strings[Number(v)] : type === "inlineStr" ? content(c, "t") : v;
          if (!value && elements(c, "f").length) value = "#未計算";
          if (!value) continue;
          if (++cells > 250000) throw new Error("資料のセル数が多すぎます");
          if (/0,+($|;)/.test(styleCodes[Number(c.getAttribute("s"))] ?? "")) scaled = true;
          line[i] = clean(value);
        }
        if (line.length) rows[n] = line;
      }
      sheets.push({ name: prefix + sheet.getAttribute("name"), rows, scaled });
    });
  }
  if (/\.pptx$/i.test(name)) {
    const ppt = unpack(bytes, /^ppt\/(?:slides\/(?:_rels\/slide\d+\.xml\.rels|slide\d+\.xml)|embeddings\/[^/]+\.xlsx)$/i);
    for (const path of Object.keys(ppt).sort((a,b) => a.localeCompare(b, "en", { numeric: true }))) {
      const page = path.match(/^ppt\/slides\/(slide(\d+)\.xml)$/);
      if (!page) continue;
      const prefix = name + " ／ スライド" + page[2] + " ／ ";
      elements(xml(ppt[path]), "tbl").forEach((table, i) => sheets.push({
        name: prefix + "表" + (i + 1), rows: elements(table, "tr").map((r) => elements(r, "tc").map((c) => content(c, "t"))),
      }));
      const relFile = ppt["ppt/slides/_rels/" + page[1] + ".rels"];
      if (!relFile) continue;
      for (const rel of elements(xml(relFile), "Relationship")) {
        const target = rel.getAttribute("Target")?.match(/^(?:\.\.\/|\/ppt\/)embeddings\/([^/]+\.xlsx)$/i);
        if (target && ppt["ppt/embeddings/" + target[1]]) book(ppt["ppt/embeddings/" + target[1]], prefix, true);
      }
    }
  } else book(bytes, name + " ／ ", false);
  return sheets;
}
