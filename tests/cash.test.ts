import {test} from "node:test";
import assert from "node:assert/strict";
import {bookRows,filterBook,projected} from "../lib/cash-book";
import {blank,cashEntry,ready,validEntry,type Entry} from "../lib/cash-entry";
import {parseStatement,bankEntries} from "../lib/statement";
import {readInvoice} from "../lib/read-cash";
import {incoming,incomePlan} from "../lib/receivables";
import {ledger} from "../lib/posting";
import {parseDelimited} from "../lib/budget-file";
import {createRows,changeRow,documentId,purgeable} from "../components/cashStore";
import {POST} from "../app/api/cash/read/route";
import type {Doc,Payment} from "../lib/types";
import type {Ctx} from "../components/ctx";

const cid="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const fid="bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const own="株式会社架空商事";
const entry:Entry={...blank("out","invoice"),date:"2026-07-31",party:"取引先",amount:10000,account:"通信費",cf:"経費支払",pl:"other"};
const make=(id:string,patch:Partial<Entry & {bin:boolean}>={})=>({id,company_id:cid,doc_type:"other",ocr:{cash:{...entry,version:"123",bin:false,...patch}},payments:[]} as unknown as Doc);
const paid={company_id:cid,id:fid,source:"invoice",status:"paid",mf_sync_status:"none",updated_at:"2026-09-01",payee_name:"テスト",due_date:"2026-09-01",amount:1000} as Payment;

test("預金明細の入金・出金を振り分け、両側に金額がある行・合計・不正日付は登録しない",()=>{
  const bank=parseStatement(parseDelimited('日付,摘要,お引き出し金額,お預り金額,残高\n2026/7/3,A,"12,000",,3000\n20260705,B,,５００,3500\n2026/06/31,X,200,,100\n2026-07-10,C,3,4,5\n,合計,1000,3000,3000'),false);
  assert.deepEqual(bank.items.map(x=>[x.entry.side,x.entry.date,x.entry.amount]),[["out","2026-07-03",12000],["in","2026-07-05",500]]);
  assert.deepEqual(bank.errors,[4,5]);assert.equal(bank.items[0].entry.settled,"2026-07-03");
  const signed=parseStatement([["取引日","内容","入出金額"],["令和8年5月1日","売上","10,000"],["2026.05.02","電気","-800"]],false);
  assert.deepEqual(signed.items.map(x=>x.entry.side),["in","out"]);
});
test("人件費は振込額優先。給与一覧に日付がない場合は一括指定、同じ行が複数あっても識別",()=>{
  const data=[["氏名","支給額","差引支給額"],["社員","310000","230000"],["社員","310000","230000"]];
  assert.throws(()=>parseStatement(data,true),/支払日/);
  const items=parseStatement(data,true,"","2026-12-25").items;
  assert.equal(items.length,2);assert.notEqual(items[0].key,items[1].key);
  assert.equal(items[0].entry.amount,230000);assert.equal(items[0].entry.cf,"人件費");
  assert.equal(items[0].entry.side,"out");assert.equal(items[0].entry.settled,"");
});
test("MF会計の借方預金は入金、貸方預金は支払。預金間と調整仕訳は対象外",()=>{
  const bank={account_id:"1",value:991},sale={account_name:"売掛金",partner_name:"得意先"},cost={account_name:"地代家賃"};
  const j={id:"j",transaction_date:"2026-04-02",branches:[{debitor:bank,creditor:sale},{debitor:cost,creditor:bank},{debitor:bank,creditor:bank}]};
  const rows=bankEntries([j,{...j,journal_type:"adjusting_entry"}],[{id:"1",name:"普通預金"}]);
  assert.deepEqual(rows.map(x=>[x.entry.side,x.entry.account,x.entry.amount]),[["in","売掛金",991],["out","地代家賃",991]]);
  assert.notEqual(rows[0].key,rows[1].key);
});
test("PDF本文で発行・受取を分け、Boxの原本制限時も期日を捏造せず、領収書を除外",()=>{
  const ref={accounts:["通信費","売上高"],history:[]};
  const run=(n:string,t:string)=>readInvoice(n,own,t,{},"",ref).entry;
  const inc=run("scan.pdf","請求書\n株式会社サンプル 御中\n発行元：株式会社架空商事\nご請求金額 12,000円\n支払期限 2026年9月30日");
  assert.equal(inc.side,"in");assert.equal(inc.date,"2026-09-30");assert.equal(inc.amount,12000);
  const out=run("請求書.pdf","請求書\n株式会社架空商事 御中\n発行元：株式会社テスト\n通信費\nご請求金額 36,000円\n振込期限 2026年9月10日");
  assert.equal(out.side,"out");assert.equal(out.account,"通信費");assert.equal(out.amount,36000);
  assert.throws(()=>run("領収書.pdf","領収書"),/領収/);
  assert.throws(()=>run("見積書.pdf","見積書"),/見積/);
  assert.throws(()=>run("受領.pdf","合計 2,000円"));
  const only=run("テスト御中_請求書20261001(3000円).pdf","");
  assert.equal(only.side,"in");assert.equal(ready(only),false);
});
test("登録後の予定は承認なしで集計。ごみ箱・日付なし・他社・支払済との重複は除外",()=>{
  const docs=[make("1"),make("2",{side:"in",account:"売上高"}),make("3",{origin:"payroll",account:"給料手当",cf:"人件費"}),
    make("4",{side:"in",origin:"bank",account:"その他",amount:999}),make("5",{date:""}),make("6",{bin:true}),make("7",{side:"in",bin:true})];
  const rows=bookRows(cid,own,[...docs,{...make("8"),company_id:"別会社"}],[]);
  assert.equal(rows.length,7);
  assert.equal(filterBook(rows,"in","","all","","").length,2);
  assert.equal(filterBook(rows,"out","2026-07","all","payroll","取引先").length,1);
  assert.equal(filterBook(rows,"out","","missing","","").length,1);
  assert.equal(filterBook(rows,"out","","bin","","").length,1);
  assert.deepEqual(projected(docs,[]).map(p=>p.document_id),["1","3"]);
  assert.equal(projected(docs,[{...paid,document_id:"1"}]).length,2);
  assert.equal(incoming(docs).length,2);
  assert.equal(incomePlan(docs,"2026-07-01","2026-07-31",20000).residual,10000);
  assert.equal(ledger(docs,projected(docs,[])).length,2);
  assert.equal(cashEntry(docs[5])?.bin,true);
  assert.equal(validEntry({...entry,amount:-300}),false);
  assert.equal(validEntry({...entry,origin:"payroll",side:"in"}),false);
});
test("会社別の取込重複防止と削除復元。MF登録・振込済み・閲覧者の操作は拒否",async t=>{
  Object.assign(process.env,{NEXT_PUBLIC_SUPABASE_URL:"https://example.supabase.co",NEXT_PUBLIC_SUPABASE_ANON_KEY:"test",SUPABASE_SERVICE_ROLE_KEY:"test"});
  assert.notEqual(await documentId(cid,"bank"),await documentId(fid,"bank"));
  const ctx={company:{id:cid},userId:fid,canWrite:true,payees:[]} as unknown as Ctx;
  const doc=make(fid);
  let history=false,write=0,viewer=true,wrong=0;
  const saved=new Set<string>();
  const calls:{url:string;payload:Record<string,any>}[]=[];
  t.mock.method(globalThis,"fetch",async(url:RequestInfo|URL,init?:RequestInit)=>{
    const u=new URL(url instanceof Request?url.url:String(url));
    const p=u.pathname,json=Response.json.bind(Response);
    if (p==="/auth/v1/user") return json({id:fid});
    if (p==="/rest/v1/profiles") return json({is_hrd_staff:false});
    if (p==="/rest/v1/rpc/svc_company_role") return json([{role:viewer?"viewer":"member",usable:true}]);
    if (p==="/rest/v1/companies") return json({name:own});
    if (p==="/rest/v1/fb_exports") return json(history?[{payment_ids:[fid]}]:[]);
    if (p==="/rest/v1/documents" || p==="/rest/v1/payments") {
      if (init?.method==="DELETE") {
        if (p!=="/rest/v1/documents" || u.searchParams.get("company_id")!=="eq."+cid || u.searchParams.get("ocr->cash->>bin")!=="eq.true") wrong++;
        saved.delete(fid);return json({id:fid});
      }
      const payload=JSON.parse(String(init?.body));
      if (init?.method==="POST") {
        return json(payload.filter((r:Doc)=>{if(saved.has(r.id))return false;saved.add(r.id);return true;}));
      }
      if (init?.method!=="PATCH" || u.searchParams.get("company_id")!=="eq."+cid) wrong++;
      calls.push({url:decodeURIComponent(u.search),payload});write++;return json({id:fid});
    }
    wrong++;return json({}, {status:400});
  });
  const req=()=>new Request("https://example.invalid",{headers:{authorization:"Bearer test"},method:"POST",body:JSON.stringify({companyId:cid,files:[{uploadId:"../bad"}]})});
  assert.equal((await POST(req())).status,403);viewer=false;
  assert.ok((await (await POST(req())).json()).items[0].error);
  assert.deepEqual(await createRows(ctx,[{entry,key:"a"}]),[true]);
  assert.deepEqual(await createRows(ctx,[{entry,key:"a"}]),[false]);
  const r=bookRows(cid,own,[doc],[])[0];
  await changeRow(ctx,r,"remove");assert.equal(calls[0].payload.ocr.cash.bin,true);
  assert.match(calls[0].url,/cash->>version=eq.123/);
  await changeRow(ctx,{...r,bin:true},"restore");assert.equal(calls[1].payload.ocr.cash.bin,false);
  const p=bookRows(cid,own,[],[paid])[0];
  await changeRow(ctx,p,"remove");assert.equal(calls[2].payload.status,"cancelled");assert.match(calls[2].url,/updated_at=eq/);
  history=true;await assert.rejects(changeRow(ctx,p,"remove"),/振込/);
  await assert.rejects(changeRow({...ctx,canWrite:false},r,"remove"));
  await assert.rejects(changeRow(ctx,bookRows(cid,own,[],[{...paid,mf_sync_status:"done"}])[0],"remove"));
  const archive=make(fid,{bin:true});
  archive.ocr={...(archive.ocr as object),cashNative:true};
  const deleted=bookRows(cid,own,[archive],[])[0];
  const owner={...ctx,isOwner:true};
  assert.equal(purgeable(ctx,deleted),false);
  assert.equal(purgeable(owner,r),false);
  assert.equal(purgeable(owner,deleted),true);
  await assert.rejects(changeRow(ctx,deleted,"purge"));
  saved.add(fid);
  await changeRow(owner,deleted,"purge");
  assert.equal(saved.has(fid),false);
  assert.equal(write,3);assert.equal(wrong,0);
});
