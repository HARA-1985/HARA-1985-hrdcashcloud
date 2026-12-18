import { test } from "node:test";
import assert from "node:assert/strict";
import { POST as receivables } from "../app/api/mf/box/receivables/route";
import { POST as postings } from "../app/api/mf/postings/route";
import { screenName,eligible,screenText } from "../lib/billing-document";
import { awaitingPayment } from "../lib/pending";
import { incomeDraft, incomePlan, issuedFile, issuedText, cleanIncome, receivable } from "../lib/receivables";
import { billFileFields, clues, categories, ledger, ledgerGroups, mfReference, suggest, cleanPosting } from "../lib/posting";
import type { Doc, Payment } from "../lib/types";

const own="株式会社架空事務所", name="顧客商事株式会社御中_請求書_20261130（110,000円）.pdf";
const companyId="eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee", fid="bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const income={customer:"顧客商事株式会社",amount:110000,issue:"2026-11-30",due:"2026-12-30",received:"",account:"売上高",number:"A-1234"};
function issued(data:object={}):Doc {
  return {id:"d1",company_id:companyId,mf_box_file_id:fid,file_name:name,doc_type:"other",payments:[],
    ocr:{receivable:{...income,revision:"v",cancelled:false,...data}}} as unknown as Doc;
}
test("発行と受取を分離。非請求書・自社宛・支払データ・入金済の誤選択を防ぐ",()=>{
  for (const n of [name,"自社発行_請求書.pdf","売上請求書.pdf","顧客様_ご請求書.pdf","発行済_請求書.pdf"]) {
    assert.equal(issuedFile(n,own).kind,"candidate",n);
    assert.equal(eligible(screenName(n,[own])),false,n);
  }
  assert.equal(issuedFile("請求書.pdf",own).kind,"review");
  assert.equal(issuedFile("請求書.pdf",own,"自社発行/売掛金").kind,"candidate");
  for (const n of ["自社発行_見積書.pdf","架空事務所御中_請求書.pdf","領収書_顧客様.pdf","入金済請求書.pdf","発行済_請求書_取消.pdf","請求書送付状.pdf","契約書.pdf","【1126振込】請求書.pdf","発行済_請求書_下書き.pdf","納品書.pdf","支払データ.pdf"]) {
    assert.equal(issuedFile(n,own).kind,"exclude",n);
  }
  assert.ok(issuedText("請求書\n株式会社架空事務所 御中",own));
  assert.ok(issuedText("請求書\n発行元：株式会社他社",own));
  assert.ok(issuedText("見積書\nご請求額1000円",own));
  assert.ok(issuedText("請求書\n入金済",own));
  assert.equal(issuedText("発行元：株式会社架空事務所\n請求書\n顧客商事株式会社 御中",own),null);
  assert.equal(eligible(screenText("請求書\n顧客商事御中\n株式会社架空事務所",screenName("請求書.pdf"),[own])),false);
});
test("Boxの宛名・税込金額・発行日の読取り。発行日やアップロード日を入金日としない",()=>{
  const a=incomeDraft(name,own);
  assert.equal(a.amount,110000);assert.equal(a.due,"");assert.equal(a.issue,income.issue);assert.equal(a.customer,income.customer);
  const t=incomeDraft("請求書.pdf",own,"請求書\n合同会社テスト 御中\nご請求金額：￥１２３，４５６\n発行日：2026年12月3日\n入金予定日：2027年1月15日");
  assert.equal(t.customer,"合同会社テスト");assert.equal(t.amount,123456);assert.equal(t.due,"2027-01-15");assert.equal(t.issue,"2026-12-03");
  assert.equal(incomeDraft("請求書_入金日20270131.pdf",own).issue,"");
  assert.deepEqual(cleanIncome(income,own,"2026-12-15"),income);
  for (const invalid of [{customer:own},{amount:0},{amount:12.3},{amount:-1},{due:"2026-02-31"},{received:"2027-02-28"},{issue:"2027-01-01"}])
    assert.equal(cleanIncome({...income,...invalid},own,"2026-12-15"),null);
});
test("残高の二重計上を抑え、翌月以降・取消・基準日以前の入金と実入金日を扱う",()=>{
  const docs=[issued(),issued({amount:20000,due:"2027-02-01"}),issued({amount:30000,issue:"2026-12-01",due:"2027-01-04"}),
    issued({amount:5000,received:"2026-11-30"}),issued({amount:2000,received:"2027-01-10"}),issued({cancelled:true})];
  const r=incomePlan(docs,"2026-12-01","2027-01-31",200000);
  assert.equal(r.residual,68000);
  assert.deepEqual(r.events.map(e=>[e.date,e.amount]),[["2026-12-30",110000],["2027-01-04",30000],["2027-01-10",2000]]);
  assert.equal(incomePlan(docs,"2026-12-01","2027-01-31",50000).residual,0);
  assert.equal(incomePlan([],"2026-12-01","2027-01-31",12000).residual,12000);
  assert.equal(awaitingPayment(docs[0],own),false);
  assert.equal(receivable({...docs[0],payments:[{id:"p"}]}),null);
});
test("原本取得制限のある受取請求書から宛名・請求日・金額を補い、複数の金額や振込日は除く",()=>{
  const file=billFileFields("テスト株式会社請求書 20261130（110,000円）.pdf");
  assert.deepEqual(file,{amount:110000,payee:"テスト株式会社",issue:"2026-11-30"});
  assert.equal(billFileFields("テスト請求書（20261130）.pdf").amount,undefined);
  assert.equal(billFileFields("テスト請求書（55000円+2200円）.pdf").amount,undefined);
  assert.equal(billFileFields("テスト請求書（55000円）（2200円）.pdf").amount,undefined);
  assert.equal(billFileFields("テスト請求書支払日20261130.pdf").issue,"");
});
test("同一取引先で複数の科目があるときは合致する金額を使い、日付と金額だけなら要確認",()=>{
  const ref=mfReference([],["通信費","広告宣伝費"].map((account_name,i)=>({transaction_date:"2026-11-30",
    branches:[{debitor:{account_name,value:i?22000:11000},creditor:{partner_name:"テスト会社"}}]})),[]);
  assert.equal(suggest(ref,"テスト会社",null,[]).account,"");
  assert.equal(suggest(ref,"テスト会社",null,[],false,{amount:22000}).account,"広告宣伝費");
  assert.match(suggest(ref,"",null,[],false,{amount:11000,issue:"2026-11-30"}).reason,/要確認/);
  assert.equal(suggest(ref,"別会社",null,[],false,{amount:11000,issue:"2026-11-30"}).account,"");
});
const journal={branches:[{debitor:{account_id:"a",partner_name:"（株）架空通信"},creditor:{account_name:"買掛金"},remark:"テスト摘要"}],voucher_file_ids:[fid]};
const accounts=[{id:"a",name:"通信費"},{id:"b",name:"広告宣伝費"},{id:"c",name:"売上高"}];
test("MF証憑・取引先・PDFの順に候補を絞り、根拠不足や複合仕訳は保留",()=>{
  const ref=mfReference(accounts,[journal,{branches:[{debitor:{account_name:"普通預金"},creditor:{account_name:"売上高",partner_name:"テスト商会"}}]}],[]);
  assert.equal(suggest(ref,"",fid,[]).account,"通信費");
  assert.equal(suggest(ref,"株式会社架空通信",null,[]).account,"通信費");
  assert.equal(suggest(ref,"テスト商会",null,[],true).account,"売上高");
  assert.equal(suggest(ref,"",null,clues("広告掲載 110,000円\n振込手数料は貴社負担")).account,"広告宣伝費");
  assert.equal(suggest(ref,"",null,clues("広告掲載 水道料金")).account,"");
  assert.equal(suggest(ref,"",null,clues("合計金額 110,000円")).account,"");
  const mixed=mfReference(accounts,[journal,{...journal,branches:[{debitor:{account_name:"広告宣伝費"}}]}],[]);
  assert.equal(suggest(mixed,"",fid,["通信費"]).account,"");
  assert.equal(suggest(mfReference([],[],[]),"",null,clues("電気料金")).account,"水道光熱費");
  assert.deepEqual(categories("仕入高"),{pl:"cogs",cf:"仕入支払"});
  assert.ok(!cleanPosting({pl:"cash",account:"広告費",cf:"経費支払",date:"2026-12-03"}));
});
test("科目を予算区分に集約。計上月と支払月を分け、取消と未確定の候補を除く",()=>{
  const doc=(id:string,account:string)=>({id,doc_type:"invoice",ocr:{posting:{account,cf:"経費支払",pl:"other",date:"2026-11-30"}}} as unknown as Doc);
  const pay=(id:string,amount:number)=>({document_id:id,amount,cf_item:"経費支払",due_date:"2026-12-25",status:"pending"} as Payment);
  const ls=ledger([issued(),doc("a","通信費"),doc("b","通信費"),doc("c","広告費"),doc("d","通信費")],
    [pay("a",2000),pay("b",500),pay("c",1000),{...pay("d",5000),status:"cancelled"}]);
  const pl=ledgerGroups(ls,["2026-11-01"],false);
  assert.equal(pl.get("other")?.get("通信費")?.reduce((s,x)=>s+x.amount,0),2500);
  assert.equal(pl.get("other")?.size,2);
  assert.equal(pl.get("sales")?.get("売上高")?.[0].amount,110000);
  assert.equal(ledgerGroups(ls,["2026-11-01"],true).size,0);
  assert.equal(ledgerGroups(ls,["2026-12-01"],true).get("経費支払")?.size,2);
});
test("APIでの会社・権限・原本照合、確認前の保存防止、既存書類の再利用と更新競合",async t=>{
  Object.assign(process.env,{NEXT_PUBLIC_SUPABASE_URL:"https://example.supabase.co",SUPABASE_SERVICE_ROLE_KEY:"test",MF_CLIENT_ID:"test",MF_CLIENT_SECRET:"test"});
  const json=Response.json.bind(Response);
  const file={file_id:fid,file_name:name,mime_type:"application/pdf"};
  const request=(payload:object)=>new Request("https://test.invalid/",{method:"POST",headers:{authorization:"Bearer test"},body:JSON.stringify({companyId,fileId:fid,page:1,name,values:income,...payload})});
  let role="viewer",writes=0,doc:Doc|null=null,query="",badCalls=0;
  t.mock.method(globalThis,"fetch",async(url:RequestInfo|URL,init?:RequestInit)=>{
    const u=new URL(url instanceof Request ? url.url : String(url)),p=u.pathname;
    if (p==="/auth/v1/user") return json({id:companyId});
    if (p==="/rest/v1/profiles") return json({is_hrd_staff:false});
    if (p==="/rest/v1/rpc/svc_company_role") return json([{role,usable:true}]);
    if (p==="/rest/v1/rpc/mf_token_get") return json([{access_token:"test",refresh_token:"test",scope:"mfc/box/files.read",expires_at:"2099-01-01"}]);
    if (p==="/rest/v1/companies") return json({name:own});
    if (p==="/rest/v1/mf_reports") return json([]);
    if (p==="/api/v3/accounts") return json({accounts});
    if (p==="/api/v3/journals" && init?.method!=="POST") return json({journals:[journal]});
    if (p==="/rest/v1/documents") {
      if (init?.method==="POST" || init?.method==="PATCH") {
        writes++;query=decodeURIComponent(u.search);
        doc={...doc,...JSON.parse(String(init.body)),id:fid,payments:[]};
        return json({id:fid});
      }
      if (u.searchParams.get("company_id")!=="eq."+companyId) badCalls++;
      return json(doc ? [doc] : []);
    }
    if (p==="/rest/v1/audit_logs") return json({});
    if (p==="/v1/files") return json({files:[file],pagination:{next_page:null}});
    if (p.startsWith("/v1/files/")) return json({errors:[{code:"INTERNAL_FILE_ACCESS_NOT_ALLOWED"}]},{status:403});
    badCalls++;return json({}, {status:400});
  });
  const call=(action:string,extra:object={})=>receivables(request({action,...extra}));
  assert.equal((await call("preview")).status,403);
  assert.equal((await postings(request({ids:[fid]}))).status,403);
  role="member";
  assert.equal((await call("preview",{fileId:"../file"})).status,400);
  const preview=await (await call("preview")).json();
  assert.equal(preview.values.amount,110000);assert.equal(preview.textRead,false);
  assert.equal((await call("create",{confirmed:true,name:"wrong"})).status,400);
  assert.equal((await call("create")).status,400);
  assert.equal(writes,0);
  assert.equal((await call("create",{confirmed:true})).status,200);
  assert.equal(writes,1);
  assert.ok(receivable(doc!));
  assert.equal((await call("create",{confirmed:true})).status,409);
  assert.equal((await call("edit",{revision:"stale"})).status,409);
  assert.equal((await call("cancel",{revision:receivable(doc!)!.revision})).status,200);
  assert.ok(receivable(doc!)!.cancelled);
  assert.match(query,/revision=eq\./);
  assert.equal((await call("restore",{revision:receivable(doc!)!.revision})).status,200);
  doc={...issued(),doc_type:"invoice",ocr:{},payments:[{id:"p"}],account_title:null};
  assert.equal((await call("create",{confirmed:true})).status,409);
  doc.payments=[];
  const hints=await (await postings(request({ids:[fid]}))).json();
  assert.equal(hints.suggestions.d1.account,"通信費");
  assert.ok(!JSON.stringify(hints).includes("テスト摘要"));
  assert.equal((await call("create",{confirmed:true})).status,200);
  assert.match(query,/doc_type=eq.invoice/);
  assert.match(query,/account_title=is.null/);
  assert.equal(badCalls,0);
});
