import { test } from "node:test";
import assert from "node:assert/strict";
import { DOMParser } from "@xmldom/xmldom";
import { strToU8, zipSync } from "fflate";
import { POST as box } from "../app/api/mf/box/import/route";
import { POST as folder } from "../app/api/mf/box/folder/route";
import { readTables } from "../lib/budget-file";
import { tablesFromSheet, compile } from "../lib/budget-import";
import { fyMonths } from "../lib/budget";
import { awaitingPayment } from "../lib/pending";
import { allRows } from "../lib/pages";
import type { Doc } from "../lib/types";

Object.assign(globalThis, { DOMParser });
const months = fyMonths(2026, 5);
const header = Array.from({length:12}, (_,i) => ((i+4)%12+1) + "月");
const csv = (s: string) => readTables(strToU8(s), "a.csv").flatMap(tablesFromSheet);

test("会社の販管費と相手先明細を分け、集計・比較列と科目小計を加算しない", () => {
  const [pl] = csv("勘定科目CD,勘定科目名,5月,６月,合計,差額\n101,給料手当,100,200,300,5\n,人件費計,100,200,300,5\n102,通信費,40,70,110,2\n,販売費及び一般管理費計,140,270");
  const [detail] = csv('勘定科目,担当部署,相手先,内容,5月,6月\n通信費,管理,"A,B",電話,10,30\n通信費,管理,"A,B",回線,30,40\n通信費,,,,40,70');
  const r = compile([pl,detail],months);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.plLines.map(x=>x.amount),[100,200,40,70]);
  assert.deepEqual(r.lines.map(x=>x.amount),[40,70]);
  assert.equal(r.lines[0].payee_name, "A,B");
});

test("CFの上段と見込を分離して符号を保持、月末残高だけを損益へ連携", () => {
  const t = csv('項目,5月,6月,年間\n営業CF,△10,5,-5\n投資CF,-5,-4,-9\n現預金期末残高,"1,000",1001,1001\n営業CF,90,70,160\n現預金期末残高,200,270,270');
  assert.equal(t.length,2);
  const r = compile([{...t[0], scale:1000}],months);
  assert.equal(r.cashFlow[0].values[0],-10000);
  assert.equal(r.plLines[1].amount,1001000);
  assert.equal(r.lines.length,0);
  assert.equal(r.plLines[0].item,"cash");
  assert.ok(compile(t,months).errors.length);
});

test("年度違い・未計算の数式・不正金額を検知し、実績列を除外", () => {
  const [t] = csv("区分,相手先,2026年5月 予算,2026年5月 実績,2026年6月 予算,2026年6月 実績\n経費支払,区分全体,400,123,10,7");
  assert.deepEqual(compile([t],months).lines.map(x=>x.amount),[400,10]);
  assert.ok(compile([t],fyMonths(2027,5)).errors.length);
  for (const x of ["#未計算","-8","金額不明","9007199254740993"]) {
    const r = compile(csv("区分,5月,6月\n人件費,10,"+x),months);
    assert.ok(r.errors.length);
  }
});

test("PowerPoint内のExcelから表示用縮尺とふりがなを除去し、保存済みの計算結果を使用", () => {
  const xml = (s:string) => strToU8('<root xmlns:r="urn:rel">'+s+"</root>");
  const wb = zipSync({
    "xl/workbook.xml": xml('<sheet name="予算" r:id="rId3"/>'),
    "xl/_rels/workbook.xml.rels": xml('<Relationship Id="rId3" Target="worksheets/sheet1.xml"/>'),
    "xl/sharedStrings.xml": xml("<si><t>5月</t><rPh><t>ガツ</t></rPh></si>"),
    "xl/styles.xml": xml('<numFmt numFmtId="165" formatCode="#,##0,"/><cellXfs><xf numFmtId="165"/></cellXfs>'),
    "xl/worksheets/sheet1.xml": xml('<row r="1"><c r="A1" t="inlineStr"><is><t>単位 千円</t></is></c></row>' +
      '<row r="2"><c r="B2" t="s"><v>0</v></c><c r="C2" t="inlineStr"><is><t>6月</t></is></c></row>' +
      '<row r="3"><c r="A3" t="inlineStr"><is><t>売上高</t></is></c><c r="B3" s="0"><f>1000+2000</f><v>3000</v></c></row>'),
  });
  const ppt = zipSync({ "ppt/slides/slide4.xml":xml(""), "ppt/slides/_rels/slide4.xml.rels":xml('<Relationship Target="../embeddings/book.xlsx"/>'), "ppt/embeddings/book.xlsx":wb });
  const t = readTables(ppt,"事業計画.pptx").flatMap(tablesFromSheet);
  assert.equal(compile(t,months).plLines[0].amount,3000);
  assert.match(t[0].name,/スライド4/);
});

test("返却上限超過でも全件取得し、空の紐付けのみ登録待ちに戻す",async()=>{
  const r=await allRows<number>(async (i,j)=>({data:Array.from({length:Math.min(1234-i,200,j-i+1)},(_,n)=>i+n),count:1234,error:null}));
  assert.equal(r.data?.at(-1),1233);
  const doc={doc_type:"invoice",mf_box_file_id:"x",payments:[]} as unknown as Doc;
  assert.ok(awaitingPayment(doc));
  assert.equal(awaitingPayment({...doc,payments:[{id:"done"}]}),false);
  assert.equal(awaitingPayment({...doc,payments:undefined}),false);
});

const companyId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const fid = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const path = "https://local.test/api";
const req = (body:object) => new Request(path, { method:"POST", headers:{authorization:"Bearer test"}, body:JSON.stringify({companyId, fileIds:[fid], ...body}) });
test("Boxの認可・ページ送り・非公開バケット・取得テスト・原本保存・原本リンク・重複を検証",async (t)=>{
  Object.assign(process.env, {NEXT_PUBLIC_SUPABASE_URL:"https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY:"test", MF_CLIENT_ID:"test", MF_CLIENT_SECRET:"test"});
  let role="viewer", duplicate=false, deny=false, denyMeta=false, misconfigured=false, downloads=0, uploads=0, writes=0;
  let stored:Record<string,unknown>={};
  const file={ file_id:fid,file_name:"_【0115振込】テスト請求書(2000円).pdf",content_length:9,uploaded_at:"2026-12-01" };
  const json=Response.json.bind(Response);
  t.mock.method(globalThis,"fetch",async (url:RequestInfo|URL,init?:RequestInit)=>{
    const u=new URL(url instanceof Request ? url.url : String(url)), p=u.pathname;
    if (p==="/auth/v1/user") return json({id:companyId});
    if (p==="/rest/v1/profiles") return json({is_hrd_staff:false});
    if (p==="/rest/v1/rpc/svc_company_role") return json([{role,usable:true}]);
    if (p==="/rest/v1/rpc/mf_token_get") return json([{access_token:"test",refresh_token:"test",scope:"mfc/box/files.read",expires_at:"2099-01-01"}]);
    if (p==="/storage/v1/bucket/inbox") return json({id:"inbox",public:misconfigured});
    if (p.startsWith("/storage/v1/object/inbox/")) { uploads++; return json({Key:"file"}); }
    if (p==="/rest/v1/companies") return json({name:"テスト会社"});
    if (p==="/rest/v1/documents") {
      if (init?.method==="POST") { writes++; stored=JSON.parse(String(init.body)); return json({id:companyId}); }
      return json(duplicate ? [{id:companyId,mf_box_file_id:fid}] : []);
    }
    if (p==="/rest/v1/audit_logs") { writes++; return json({}); }
    if (p==="/v1/files" && u.searchParams.get("page")==="41") return json({files:[file],pagination:{next_page:null}});
    if (p==="/v1/files" && u.searchParams.get("page")==="42") return json({files:[],pagination:{next_page:null}});
    if (p==="/v1/files/"+fid) return denyMeta ? json({errors:[{code:"INTERNAL_FILE_ACCESS_NOT_ALLOWED"}]},{status:403}) : json({file});
    if (p.endsWith("/download")) {
      downloads++;
      if (deny) return json({errors:[{code:"INTERNAL_FILE_ACCESS_NOT_ALLOWED"}]},{status:403});
      return new Response("%PDF-test");
    }
    throw Error("Unexpected test request "+p);
  });
  assert.equal((await box(req({}))).status,403);
  role="member";
  const list=await (await folder(req({page:41}))).json();
  assert.equal(list.items?.[0]?.id,fid,JSON.stringify(list));
  assert.equal(list.items[0].page,41);
  const run=async (opts:object)=> (await (await box(req(opts))).json()).results[0];
  assert.equal((await run({checkOnly:true})).ok,true);
  assert.equal(writes+uploads,0);
  misconfigured=true;
  assert.equal((await run({})).ok,false);
  misconfigured=false;
  deny=true;
  assert.equal((await run({})).internal,true);
  assert.equal(uploads,0);
  const link=await run({linkOnly:true});
  assert.equal(link.extracted.due,"2027-01-15");
  assert.equal(stored.temp_path,null);
  assert.equal(stored.company_id,companyId);
  assert.equal(downloads,2);
  const before=writes;
  assert.match((await run({checkOnly:true})).message,/ファイル情報は取得できました/);
  denyMeta=true;
  const pages={[fid]:41};
  assert.match((await run({checkOnly:true,pages})).message,/一覧で書類を確認/);
  assert.equal(writes,before);
  assert.equal((await run({linkOnly:true,pages:{[fid]:42}})).ok,false);
  assert.equal((await run({linkOnly:true,pages:{[fid]:"41"}})).ok,false);
  const viaList=await run({linkOnly:true,pages,file_name:"ignored.pdf"});
  assert.equal(viaList.ok,true);
  assert.equal(stored.file_name,file.file_name);
  assert.equal(stored.temp_path,null);
  assert.equal(uploads,0);
  assert.equal(downloads,3);
  denyMeta=false;
  deny=false;
  assert.equal((await run({docType:"receipt"})).ok,true);
  assert.equal(uploads,1);
  assert.equal(stored.doc_type,"receipt");
  duplicate=true;
  assert.equal((await run({})).exists,true);
  assert.equal(uploads,1);
});
