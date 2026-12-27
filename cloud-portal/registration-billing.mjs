// Oldest registrations are settled first. A calendar month is payable
// through the last day of the next month, using the lab's India time.
export function statement(rows,usagePaidPaise,today) {
  let credit=usagePaidPaise, registrations=0, outstandingPaise=0, overduePaise=0, dueBy=null;
  const usage=rows.map(row=>{
    const [year,month]=row.month.split('-').map(Number);
    const deadline=new Date(Date.UTC(year,month+1,0)).toISOString().slice(0,10);
    const used=Math.min(credit,row.charge_paise);
    credit-=used;
    const balance=row.charge_paise-used;
    registrations+=row.local_count+row.online_count;
    outstandingPaise+=balance;
    if(balance>0 && !dueBy)dueBy=deadline;
    if(deadline<today)overduePaise+=balance;
    return {...row,deadline,balance};
  }).reverse();
  return {usage,usagePaidPaise,registrations,outstandingPaise,overduePaise,dueBy,creditPaise:credit};
}

export async function readRegistrationBilling(env,labId,now=Date.now()){
  const {results=[]}=await env.DB.prepare('SELECT month,local_count,online_count,charge_paise FROM management_usage_months WHERE lab_id=? ORDER BY month').bind(labId).all();
  const paid=await env.DB.prepare(`SELECT COALESCE(SUM(m.amount_paise),0) AS total FROM management_payments m
    JOIN management_usage_payments u ON u.payment_id=m.id WHERE m.lab_id=?`).bind(labId).first();
  const waiting=await env.DB.prepare("SELECT COALESCE(sum(amount_paise),0) AS total FROM management_transfers WHERE lab_id=? AND status='pending'").bind(labId).first();
  const settings=await env.DB.prepare('SELECT instructions FROM management_transfer_settings WHERE id=1').first();
  const {results:transfers=[]}=await env.DB.prepare(`SELECT id,amount_paise,paid_on,method,reference,status FROM management_transfers
    WHERE lab_id=? ORDER BY (status='pending') DESC,id DESC LIMIT 30`).bind(labId).all();
  return {...statement(results,paid.total,new Date(now+330*60000).toISOString().slice(0,10)),
    pendingPaise:waiting.total,instructions:settings?.instructions || '',transfers};
}

export async function submitTransfer(env,labId,data) {
  const {amountPaise,method,paidOn}=data||{};
  const reference=typeof data?.reference==='string'?data.reference.trim():'';
  const today=new Date(Date.now()+330*60000).toISOString().slice(0,10);
  if(!Number.isSafeInteger(amountPaise)||amountPaise<=0||!['UPI','Bank transfer'].includes(method)
    || !/^[a-z0-9._/-]{4,80}$/i.test(reference)||typeof paidOn!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(paidOn)
    || paidOn>today||!Number.isFinite(Date.parse(paidOn))||new Date(paidOn).toISOString().slice(0,10)!==paidOn)return 400;
  const result=await env.DB.prepare(`INSERT OR IGNORE INTO management_transfers(lab_id,amount_paise,paid_on,method,reference)
    SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM management_license_bindings b JOIN management_licenses c USING(lab_id)
      JOIN management_labs l USING(lab_id) WHERE b.lab_id=? AND b.plan='forever_free' AND b.paired_at IS NOT NULL
      AND l.active=1 AND c.status='active' AND c.issued_on<=?)
    AND NOT EXISTS (SELECT 1 FROM management_payments WHERE reference=? COLLATE NOCASE)
    AND ? <= (SELECT COALESCE(sum(charge_paise),0) FROM management_usage_months WHERE lab_id=?)
      - (SELECT COALESCE(sum(amount_paise),0) FROM management_payments JOIN management_usage_payments ON payment_id=id WHERE lab_id=?)
      - (SELECT COALESCE(sum(amount_paise),0) FROM management_transfers WHERE lab_id=? AND status='pending')`)
    .bind(labId,amountPaise,paidOn,method,reference,labId,today,reference,amountPaise,labId,labId,labId).run();
  return result.meta.changes===1?201:409;
}
