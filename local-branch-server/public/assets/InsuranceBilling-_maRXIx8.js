var e=e=>Math.round((Number(e)||0)*100)/100,t=(t,n)=>e(t.reduce((e,t)=>e+(Number(n(t))||0),0)),n=t=>`GHS ${e(t).toLocaleString(`en-GH`,{minimumFractionDigits:2,maximumFractionDigits:2})}`,r=e=>t(e?.claim_payments||[],e=>e.paid_amount),i=t=>t?.claim_status===`approved`?e(Math.max(0,Number(t.approval_amount||0)-r(t))):0,a=(e=[])=>[...e].sort((e,t)=>String(e.service_date||``).localeCompare(String(t.service_date||``))||String(e.claim_number||``).localeCompare(String(t.claim_number||``))),o=e=>{let n=a(e?.claims||[]),o=n.filter(e=>e.claim_status===`approved`),s=n.filter(e=>e.claim_status===`rejected`),c=n.filter(e=>![`approved`,`rejected`].includes(e.claim_status)),l=t(n,e=>e.total_amount),u=t(o,e=>e.approval_amount),d=t(s,e=>e.total_amount),f=t(n,r),p=t(o,i),m=`draft`,h=`Draft – not yet submitted`;return e?.status===`closed`?(m=`closed`,h=`Settled`):e?.status===`submitted`&&(c.length===n.length?(m=`awaiting_response`,h=`Submitted – awaiting insurer response`):c.length>0?(m=`partly_responded`,h=`Submitted – ${c.length} visit${c.length===1?``:`s`} still awaiting response`):p>0&&f>0?(m=`partly_paid`,h=`Partly paid`):p>0?(m=`awaiting_payment`,h=`Awaiting payment`):(m=`closed`,h=`Settled`)),{claims:n,visitCount:n.length,claimedTotal:l,approvedTotal:u,rejectedTotal:d,paidTotal:f,outstanding:p,approvedCount:o.length,rejectedCount:s.length,awaitingDecisionCount:c.length,stage:m,label:h}},s=(t=[])=>{let n=new Map;for(let r of t){let t=String(r.insurance_provider||``).trim(),i=t.toLowerCase().replace(/\s+/g,` `);if(!i)continue;let a=n.get(i)||{key:i,insurer:t,claims:[],total:0,firstDate:null,lastDate:null};a.claims.push(r),a.total=e(a.total+Number(r.total_amount||0));let o=String(r.service_date||``);o&&(!a.firstDate||o<a.firstDate)&&(a.firstDate=o),o&&(!a.lastDate||o>a.lastDate)&&(a.lastDate=o),n.set(i,a)}return[...n.values()].sort((e,t)=>e.insurer.localeCompare(t.insurer))},c=t=>{let n=[];return a(t?.claims||[]).forEach((t,r)=>{(t.claim_items?.length?t.claim_items:[null]).forEach((i,a)=>{n.push({visitNumber:r+1,firstLineOfVisit:a===0,claimNumber:t.claim_number,serviceDate:t.service_date,patientName:t.patient_name,insuranceId:t.insurance_id,medicine:i?.drug_name||``,quantity:i?Number(i.quantity||0):null,unitPrice:i?e(i.unit_price):null,lineTotal:i?e(i.total_price??Number(i.quantity||0)*Number(i.unit_price||0)):null,visitTotal:e(t.total_amount)})})}),n},l=e=>`${e?.period_start||``} to ${e?.period_end||``}`,u=(e,t={})=>({value:e==null?``:String(e),type:String,...t}),d=(e,t={})=>e==null?u(``):{value:Number(e),type:Number,format:`#,##0.00`,...t},f={fontWeight:`bold`},p=e=>u(e,{fontWeight:`bold`,backgroundColor:`#E8EEF7`,borderStyle:`thin`}),m=(e,t={})=>{let n=o(e),i=[`No.`,`Visit date`,`Patient`,`Insurance ID`,`Claim no.`,`Medicine`,`Qty`,`Unit price (GHS)`,`Line total (GHS)`,`Visit total (GHS)`],a=c(e).map(e=>[e.firstLineOfVisit?{value:e.visitNumber,type:Number}:u(``),u(e.firstLineOfVisit?e.serviceDate:``),u(e.firstLineOfVisit?e.patientName:``),u(e.firstLineOfVisit?e.insuranceId:``),u(e.firstLineOfVisit?e.claimNumber:``),u(e.medicine),e.quantity===null?u(``):{value:e.quantity,type:Number},d(e.unitPrice),d(e.lineTotal),e.firstLineOfVisit?d(e.visitTotal):u(``)]),s=[`No.`,`Visit date`,`Patient`,`Insurance ID`,`Claim no.`,`Amount billed (GHS)`,`Insurer decision`,`Approved (GHS)`,`Paid (GHS)`],m=n.claims.map((e,t)=>[{value:t+1,type:Number},u(e.service_date),u(e.patient_name),u(e.insurance_id),u(e.claim_number),d(e.total_amount),u(e.claim_status===`approved`?`Approved`:e.claim_status===`rejected`?`Rejected: ${e.rejection_reason||``}`:`Awaiting`),e.claim_status===`approved`?d(e.approval_amount):u(``),d(r(e))]);return[{sheet:`Bill`,data:[[u([t.name,`Insurance bill`,e?.bill_number].filter(Boolean).join(` – `),f)],[u(`Insurer: ${e?.insurance_provider||``}`)],[u(`Period: ${l(e)}`)],[u(`Visits: ${n.visitCount}`)],[],s.map(p),...m,[u(`TOTAL`,f),u(``),u(``),u(``),u(``),d(n.claimedTotal,f),u(``),d(n.approvedTotal,f),d(n.paidTotal,f)]],columns:[{width:6},{width:12},{width:28},{width:18},{width:16},{width:18},{width:30},{width:16},{width:14}]},{sheet:`Medicines`,data:[i.map(p),...a,[u(`TOTAL`,f),...Array.from({length:8},()=>u(``)),d(n.claimedTotal,f)]],columns:[{width:6},{width:12},{width:28},{width:18},{width:16},{width:34},{width:8},{width:16},{width:16},{width:16}],stickyRowsCount:1}]},h=(e,t)=>{let n=String(e?.insurance_provider||`insurer`).replace(/[^a-z0-9]+/gi,`-`).replace(/^-|-$/g,``);return`${e?.bill_number||`insurance-bill`}_${n}.${t}`},g=e=>{let t=[`Visit date`,`Patient`,`Insurance ID`,`Claim no.`,`Medicine`,`Qty`,`Unit price`,`Line total`],n=e=>String(e??``).replace(/[\t\r\n]+/g,` `).trim(),r=c(e).map(e=>[e.serviceDate,e.patientName,e.insuranceId,e.claimNumber,e.medicine,e.quantity??``,e.unitPrice===null?``:e.unitPrice.toFixed(2),e.lineTotal===null?``:e.lineTotal.toFixed(2)].map(n).join(`	`));return[t.join(`	`),...r].join(`
`)},_=e=>String(e??``).replace(/&/g,`&amp;`).replace(/</g,`&lt;`).replace(/>/g,`&gt;`).replace(/"/g,`&quot;`).replace(/'/g,`&#39;`),v=(t,r={})=>{let i=o(t),a=[r.address,r.phone,r.email].filter(Boolean).map(_).join(` · `),s=i.claims.map((t,n)=>{let r=(t.claim_items||[]).map(t=>`
        <tr>
          <td>${_(t.drug_name)}</td>
          <td class="num">${_(Number(t.quantity||0))}</td>
          <td class="num">${e(t.unit_price).toFixed(2)}</td>
          <td class="num">${e(t.total_price??Number(t.quantity||0)*Number(t.unit_price||0)).toFixed(2)}</td>
        </tr>`).join(``);return`
    <tbody class="visit">
      <tr class="visit-head">
        <td colspan="4"><strong>${n+1}. ${_(t.patient_name)}</strong>
          &nbsp; Insurance ID: ${_(t.insurance_id)} &nbsp; Date: ${_(t.service_date)} &nbsp; Ref: ${_(t.claim_number)}</td>
      </tr>${r}
      <tr class="visit-total"><td colspan="3">Visit total</td><td class="num">${e(t.total_amount).toFixed(2)}</td></tr>
    </tbody>`}).join(``);return`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${_(h(t,`pdf`).replace(/\.pdf$/,``))}</title>
<style>
  @page { size: A4; margin: 14mm; }
  body { font-family: Arial, Helvetica, sans-serif; color: #111; font-size: 11px; }
  h1 { font-size: 18px; margin: 0; }
  .muted { color: #555; }
  .head { display: flex; justify-content: space-between; border-bottom: 2px solid #111; padding-bottom: 8px; margin-bottom: 10px; }
  .meta td { padding: 2px 12px 2px 0; }
  table.lines { width: 100%; border-collapse: collapse; margin-top: 10px; }
  table.lines th { text-align: left; border-bottom: 1px solid #111; padding: 4px; }
  table.lines td { padding: 3px 4px; border-bottom: 1px solid #e5e5e5; }
  .num { text-align: right; white-space: nowrap; }
  .visit { break-inside: avoid; }
  .visit-head td { background: #f2f4f7; padding-top: 6px; }
  .visit-total td { font-weight: bold; border-bottom: 1px solid #999; }
  .grand td { font-size: 13px; font-weight: bold; border-top: 2px solid #111; padding-top: 6px; }
  .sign { margin-top: 36px; display: flex; gap: 48px; }
  .sign div { flex: 1; border-top: 1px solid #111; padding-top: 4px; }
</style></head>
<body>
  <div class="head">
    <div><h1>${_(r.name||`Pharmacy`)}</h1><div class="muted">${a}</div></div>
    <div style="text-align:right"><h1>Insurance bill</h1><div>${_(t?.bill_number)}</div></div>
  </div>
  <table class="meta">
    <tr><td><strong>Insurer</strong></td><td>${_(t?.insurance_provider)}</td></tr>
    <tr><td><strong>Period</strong></td><td>${_(l(t))}</td></tr>
    <tr><td><strong>Visits</strong></td><td>${i.visitCount}</td></tr>
    <tr><td><strong>Amount billed</strong></td><td>${_(n(i.claimedTotal))}</td></tr>
  </table>
  <table class="lines">
    <thead><tr><th>Medicine</th><th class="num">Qty</th><th class="num">Unit price (GHS)</th><th class="num">Amount (GHS)</th></tr></thead>
    ${s}
    <tbody><tr class="grand"><td colspan="3">TOTAL AMOUNT BILLED (${i.visitCount} visit${i.visitCount===1?``:`s`})</td><td class="num">${i.claimedTotal.toFixed(2)}</td></tr></tbody>
  </table>
  <div class="sign"><div>Prepared by (name, signature, date)</div><div>Pharmacy stamp</div></div>
</body></html>`};export{i as a,s as c,g as i,o as l,v as n,r as o,m as r,n as s,h as t};