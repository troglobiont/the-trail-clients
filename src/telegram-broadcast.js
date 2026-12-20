import {id} from './model-utils.js';
import {sameTelegramDestination} from './telegram-delivery.js';

export const BROADCAST_HISTORY_EVENT='telegram-broadcast-history';

function historyRecipient(entry){
  const {clientId,name,status,sentAt,detail}=entry;
  return {clientId,name,status,...(sentAt&&{sentAt}),...(detail&&{detail})};
}

function historySnapshot(run,closedAt=null,updatedAt=run.at){
  return {id:run.id,type:BROADCAST_HISTORY_EVENT,title:run.title,at:run.at,updatedAt,closedAt,
    ...(run.message&&{message:run.message}),
    recipients:[...run.recipients,...(run.excluded??[])].map(historyRecipient)};
}

export function recordBroadcastHistory(state,run,{close=false,at=new Date().toISOString()}={}){
  const index=state.events.findIndex(event=>event.id===run.id&&event.type===BROADCAST_HISTORY_EVENT);
  const previous=state.events[index];
  const record=historySnapshot(run,previous?.closedAt??(close?at:null),at);
  if(previous){
    const confirmed=new Map(previous.recipients.filter(entry=>entry.status==='sent').map(entry=>[entry.clientId,entry]));
    record.recipients=record.recipients.map(entry=>entry.status==='sent'?entry:confirmed.get(entry.clientId)??entry);
  }
  if(index<0)state.events.push(record);else state.events[index]=record;
  return record;
}

export function validateBroadcastHistory(state){
  const statuses=new Set(['waiting','sending','failed','sent','skipped','excluded']);
  for(const record of state.events.filter(event=>event?.type===BROADCAST_HISTORY_EVENT)){
    if(typeof record.id!=='string'||typeof record.title!=='string'||!record.title.trim()||record.title.length>60
      ||!Number.isFinite(Date.parse(record.at))||!Number.isFinite(Date.parse(record.updatedAt))
      ||record.closedAt!==null&&!Number.isFinite(Date.parse(record.closedAt))
      ||record.message!==undefined&&(typeof record.message!=='string'||record.message.length>1000)
      ||!Array.isArray(record.recipients)||!record.recipients.length
      ||record.recipients.some(entry=>!entry||typeof entry.clientId!=='string'||typeof entry.name!=='string'||!entry.name.trim()
        ||!statuses.has(entry.status)||entry.sentAt!==undefined&&!Number.isFinite(Date.parse(entry.sentAt))
        ||entry.status==='sent'&&!Number.isFinite(Date.parse(entry.sentAt))
        ||entry.detail!==undefined&&(typeof entry.detail!=='string'||entry.detail.length>240))
      ||new Set(record.recipients.map(entry=>entry.clientId)).size!==record.recipients.length)
      throw Error('Некорректная запись истории рассылок');
  }
}

export function broadcastHistory(state){
  const records=state.events.filter(event=>event.type===BROADCAST_HISTORY_EVENT);
  const run=state.settings.telegramBroadcastRun;
  if(run&&!records.some(record=>record.id===run.id))records.push(historySnapshot(run));
  return records.sort((a,b)=>b.at.localeCompare(a.at));
}

export function broadcastHistoryCounts(record){
  const counts={sent:0,notSent:0,uncertain:0,excluded:0};
  for(const entry of record.recipients){
    if(entry.status==='sent')counts.sent++;
    else if(entry.status==='excluded')counts.excluded++;
    else if(entry.status==='waiting')counts.notSent++;
    else counts.uncertain++;
  }
  return {...counts,total:record.recipients.length-counts.excluded};
}

export function closeBroadcastRun(state,runId){
  const run=state.settings.telegramBroadcastRun;
  if(run?.id!==runId)throw Error('Рассылка изменилась');
  recordBroadcastHistory(state,run,{close:true});
  delete state.settings.telegramBroadcastRun;
}

// Store the exact recipients and request keys before the first message leaves the phone.
export function createBroadcastRun(state,group,entries,{excluded=[],message}={}){
  if(state.settings.telegramBroadcastRun)throw Error('Сначала заверши предыдущую рассылку');
  if(!entries.length)throw Error('Нет получателей');
  const run={id:id('telegram-broadcast'),title:group.title,at:new Date().toISOString(),message,
    excluded:excluded.map(({client})=>({clientId:client.id,name:client.name,status:'excluded'})),recipients:entries.map(({client,text})=>{
    const pending=state.settings.pendingTelegram?.[client.id];
    const retry=pending?.kind==='broadcast'&&pending.text===text&&sameTelegramDestination(client.telegram,pending);
    return {clientId:client.id,name:client.name,text,peerId:client.telegram.peerId,accountPeerId:client.telegram.accountPeerId,
      key:retry?pending.key:id('message'),status:'waiting'};
  })};
  state.settings.telegramBroadcastRun=run;
  recordBroadcastHistory(state,run,{at:run.at});
  return run;
}

export function broadcastRunCounts(run){
  const sent=run.recipients.filter(entry=>entry.status==='sent').length;
  const skipped=run.recipients.filter(entry=>entry.status==='skipped').length;
  const uncertain=run.recipients.filter(entry=>entry.status==='sending'||entry.status==='failed').length;
  return {sent,skipped,uncertain,remaining:run.recipients.length-sent-skipped};
}

export function updateBroadcastRecipient(state,runId,clientId,patch){
  const run=state.settings.telegramBroadcastRun;
  const entry=run?.id===runId&&run.recipients.find(item=>item.clientId===clientId);
  if(!entry)throw Error('Рассылка изменилась');
  Object.assign(entry,patch);
  recordBroadcastHistory(state,run);
}

export async function continueBroadcastRun(run,{save,send,pause=()=>new Promise(resolve=>setTimeout(resolve,1000))}){
  const remaining=run.recipients.filter(entry=>!['sent','skipped'].includes(entry.status));
  for(const [index,entry] of remaining.entries()){
    await save(entry.clientId,{status:'sending',detail:null});
    try{
      const result=await send(entry);
      if(!result?.messageId)throw Error('Сервис не подтвердил отправку');
      await save(entry.clientId,{status:'sent',detail:null,sentAt:result.sentAt});
    }catch(error){
      await save(entry.clientId,{status:'failed',detail:String(error?.message||'Отправка не подтверждена').slice(0,240)});
      return false;
    }
    if(index+1<remaining.length)await pause();
  }
  return true;
}
