import {amountInYen,blank,dateOK,rowKey,todayJp,type Entry} from "./cash-entry";


export type SourceRow={entry:Entry;key:string;line:number;file?:string};
const norm=(s="")=>s.normalize("NFKC").replace(/[\s・]/g,"").replace(/\(円\)|\[円\]/g,"").toLowerCase();
function day(raw="") {
  const s=norm(raw);
  if (/^\d{5}$/.test(s)) return new Date((Number(s)-25569)*86400000).toISOString().slice(0,10);
  const m=s.match(/^(?:(令和|平成|r|h)(\d{1,2}|元)|(\d{4}))[年/.-]?(\d{1,2})[月/.-]?(\d{1,2})日?(?:\([月火水木金土日]\))?$/);
  if (!m) return "";
  const year=m[1]?(/令和|r/.test(m[1])?2018:1988)+(m[2]==="元"?1:+m[2]):+m[3];
  return [year,m[4].padStart(2,"0"),m[5].padStart(2,"0")].join("-");
}
const dateCol=/^(取引年月日|取引日|お取引日|お取引年月日|日付|年月日|入出金日|勘定日|支給日|振込日|支払日|支払予定日|date)$/;
const credit=/^(お?預[かけ]?り?入?れ?(金額|額)?|お?預り金額|入金(額|金額)?|受入金額|credit|deposit)$/;
const debit=/^(お?支払[い]?(額|金額)?|お?引[き]?出[し]?(額|金額)?|出金(額|金額)?|払出金額|debit|withdrawal)$/;
const salary=/^(差引支給額|差引支給合計|振込支給額|銀行振込額|振込金額|振込額|手取額|手取り額|支給額|給与|人件費|支払額|支払金額|金額|amount)$/;
const amount=/^(取引金額|金額|入出金額|amount)$/;
const name=/^(振込依頼人名?|相手先名?|取引先名?|氏名|社員名|従業員名|支払先|受取人名?|摘要|摘要内容|内容|お取引内容|取引内容|備考|メモ|description|name)$/;
export function parseStatement(rows:string[][],payroll:boolean,bank="",payDate="") {
  const start=rows.findIndex(row=>row.some(s=>name.test(norm(s))) && row.some(s=>payroll?salary.test(norm(s)):credit.test(norm(s))||debit.test(norm(s))||amount.test(norm(s))));
  if (start<0) throw Error(payroll?"氏名・振込支給額などの見出しを確認してください":"摘要・入金額・出金額などの見出しを確認してください");
  const headers=rows[start].map(s=>norm(s)),find=(r:RegExp)=>headers.findIndex(s=>r.test(s));
  const dt=find(dateCol),inc=find(credit),out=find(debit),type=find(/^(区分|入出金区分|取引区分|入出金)$/);
  const preferred=find(/^(差引支給額|振込支給額|銀行振込額|振込金額|手取額|手取り額)$/);
  const val=payroll ? preferred>=0?preferred:find(salary) : find(amount);
  const person=find(/^(氏名|社員名|従業員名|相手先名?|取引先名?|振込依頼人名?)$/);
  const party=person<0?find(name):person;
  if (dt<0 && !(payroll && dateOK(payDate))) throw Error(payroll?"支払日を指定してください":"取引日の列が見つかりません");
  const items:SourceRow[]=[],errors:number[]=[],seen=new Map<string,number>();
  for (let i=start+1;i<rows.length;i++) {
    const row=rows[i],s=(col:number)=>String(row[col]??"").trim();
    if (!row.some(x=>String(x).trim()) || /^(小計|合計|総合計|計|残高|繰越|前月繰越)$/.test(norm(s(party)))) continue;
    const date=dt<0 || !s(dt)?payDate:day(s(dt));
    let n=amountInYen(s(val));
    if (!payroll && (inc>=0 || out>=0)) {
      const a=amountInYen(s(inc)),b=amountInYen(s(out));
      n=a>=0 && b>=0 && !(a&&b) ? a-b : NaN;
    } else if (!payroll && type>=0) {
      if (/出金|引出|支払/.test(norm(s(type)))) n=-Math.abs(n);
      else if (!/入金|預入/.test(norm(s(type))) || n<0) n=NaN;
    }
    if (!dateOK(date) || !s(party) || !Number.isSafeInteger(n) || !n || payroll && n<0 || Math.abs(n)>=1e12) {errors.push(i+1);continue;}
    const entry={...blank(payroll || n<0?"out":"in",payroll?"payroll":"bank"),date,party:s(party).slice(0,180),amount:Math.abs(n),bank,
      settled:!payroll && date<=todayJp()?date:""};
    const base=[entry.origin,bank,rowKey(entry)].join("|");
    const nth=(seen.get(base)??0)+1;seen.set(base,nth);
    items.push({entry,key:base+"|"+nth,line:i+1});
  }
  return {items,errors};
}
type Obj=Record<string,unknown>;
export function bankEntries(journals:Obj[],accounts:Obj[]) {
  const names=new Map(accounts.map(a=>[String(a.id),String(a.name||a.account_name||"")]));
  const items:SourceRow[]=[];
  const isBank=(s:string)=>/普通預金|当座預金|貯蓄預金|決済用預金|銀行預金|^預金$/.test(s);
  for (const j of journals) {
    if (!j.id || !Array.isArray(j.branches) || j.is_deleted || j.journal_type==="adjusting_entry") continue;
    const date=String(j.transaction_date??"").slice(0,10);
    if (!dateOK(date)) continue;
    const account=(o:Obj)=>String(o.account_name||names.get(String(o.account_id))||"");
    for (const [i,b] of j.branches.entries()) {
      if (!b?.debitor || !b.creditor) continue;
      const inc=isBank(account(b.debitor)),out=isBank(account(b.creditor));
      if (inc===out) continue;
      const bank=inc?b.debitor:b.creditor,other=inc?b.creditor:b.debitor;
      const n=Number(bank.value??bank.amount);
      if (!Number.isSafeInteger(n) || n<=0) continue;
      const party=String(other.partner_name||other.trade_partner_name||bank.partner_name||b.remark||j.remark||account(other)||"預金取引").slice(0,180);
      const entry={...blank(inc?"in":"out","bank"),date,party,amount:n,account:account(other),settled:date<=todayJp()?date:"",
        memo:String(bank.sub_account_name||account(bank)).slice(0,100)};
      items.push({entry,line:items.length+1,key:"mf-bank|"+j.id+"|"+(b.id??i)});
    }
  }
  return items;
}
