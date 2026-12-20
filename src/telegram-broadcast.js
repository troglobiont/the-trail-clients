import {id} from './model-utils.js';
import {sameTelegramDestination} from './telegram-delivery.js';
import {broadcastClients,SHORT_NAME,MESSAGE_LIMIT} from './telegram-groups.js';
import {telegramPeer} from './client-details.js';

export const BROADCAST_HISTORY_EVENT='telegram-broadcast-history';

function historyRecipient(entry){
  const {clientId,name,status,sentAt,detail,text,key}=entry;
  return {clientId,name,status,...(sentAt&&{sentAt}),...(detail&&{detail}),...(text&&{text}),
    ...(status==='waiting'&&/^message-[a-f0-9-]{36}$/.test(key||'')&&{requestKey:key})};
}

function historySnapshot(run,closedAt=null,updatedAt=run.at){
  return {id:run.id,type:BROADCAST_HISTORY_EVENT,title:run.title,at:run.at,updatedAt,closedAt,
    ...(run.message&&{message:run.message}),
    recipients:[...run.recipients,...(run.excluded??[])].map(historyRecipient)};
}

export function recordBroadcastHistory(state,run,{close=false,at=new Date().toISOString()}={}){
  const index=state.events.findIndex(event=>event.id===run.id&&event.type===BROADCAST_HISTORY_EVENT);
  const previous=state.events[index];
  const record=historySnapshot(run,close?at:null,at);
  if(previous){
    const recipients=new Map(previous.recipients.map(entry=>[entry.clientId,entry]));
    for(const entry of record.recipients){
      const old=recipients.get(entry.clientId);
      if(old?.status==='sent'&&entry.status!=='sent')continue;
      const savedText=entry.text??old?.text;
      recipients.set(entry.clientId,{...entry,name:old?.name??entry.name,...(savedText&&{text:savedText})});
    }
    record.recipients=[...recipients.values()];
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
        ||entry.detail!==undefined&&(typeof entry.detail!=='string'||entry.detail.length>240)
        ||entry.text!==undefined&&(typeof entry.text!=='string'||!entry.text.trim()||entry.text.length>MESSAGE_LIMIT)
        ||entry.requestKey!==undefined&&(typeof entry.requestKey!=='string'||!/^message-[a-f0-9-]{36}$/.test(entry.requestKey)))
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

function prepareRecipient(state,client,text,operationKey){
  const pending=state.settings.pendingTelegram?.[client.id];
  const retry=pending?.kind==='broadcast'&&pending.text===text&&sameTelegramDestination(client.telegram,pending);
  return {clientId:client.id,name:client.name,text,peerId:client.telegram.peerId,accountPeerId:client.telegram.accountPeerId,
    key:operationKey??(retry?pending.key:id('message')),status:'waiting'};
}

// Store the exact recipients and request keys before the first message leaves the phone.
export function createBroadcastRun(state,group,entries,{excluded=[],message}={}){
  if(state.settings.telegramBroadcastRun)throw Error('Сначала заверши предыдущую рассылку');
  if(!entries.length)throw Error('Нет получателей');
  const run={id:id('telegram-broadcast'),title:group.title,at:new Date().toISOString(),message,
    excluded:excluded.map(({client})=>({clientId:client.id,name:client.name,status:'excluded'})),recipients:entries.map(({client,text})=>prepareRecipient(state,client,text))};
  state.settings.telegramBroadcastRun=run;
  recordBroadcastHistory(state,run,{at:run.at});
  return run;
}

// Only a waiting history entry means no send was attempted for that recipient.
export function historyContinuation(state,record){
  const active=new Map(broadcastClients(state).map(client=>[client.id,client]));
  const run=state.settings.telegramBroadcastRun;
  const local=new Map((run?.id===record.id?run.recipients:[]).map(entry=>[entry.clientId,entry]));
  const claimed=new Set();
  return record.recipients.filter(entry=>entry.status==='waiting').map(entry=>{
    const client=active.get(entry.clientId),saved=local.get(entry.clientId),binding=client?.telegram;
    const pending=state.settings.pendingTelegram?.[entry.clientId];
    let problem=null;
    if(!client)problem='Клиент сейчас неактивен';
    else if(!telegramPeer(binding?.peerId)||!telegramPeer(binding?.accountPeerId)||binding.peerId===binding.accountPeerId)problem='Нужна подтверждённая переписка';
    else if(saved&&(saved.status!=='waiting'||!sameTelegramDestination(binding,saved)))problem='Статус или привязка изменились';
    else if(pending?.delivery==='unknown')problem='Сначала проверь неподтверждённую отправку';
    else if(claimed.has(binding.peerId))problem='Этот чат уже есть в списке';
    if(!problem)claimed.add(binding.peerId);
    let text=saved?.text??entry.text??'';
    // Earlier app versions kept only the common template in history.
    // A separately written message cannot be reconstructed from that template.
    if(!text&&client?.telegramAddressing?.language!=='sr-Latn'&&record.message){
      const shortName=client?.telegramAddressing?.shortName;
      if(!record.message.includes(SHORT_NAME)||shortName)text=record.message.split(SHORT_NAME).join(shortName||'').trim();
    }
    if(text.length>MESSAGE_LIMIT)problem='Сообщение слишком длинное';
    const retryKey=pending?.delivery==='not-sent'&&pending.kind==='broadcast'&&pending.text===text&&sameTelegramDestination(binding,pending)?pending.key:undefined;
    const requestKey=saved?.key??entry.requestKey??retryKey;
    if(!problem&&pending&&(!sameTelegramDestination(binding,pending)||pending.kind==='broadcast'&&pending.text===text&&requestKey&&pending.key!==requestKey))
      problem='Проверь другую попытку в карточке клиента';
    return {clientId:entry.clientId,name:client?.name??entry.name,text,problem,client,requestKey};
  });
}

// Stable idempotency for pre-0.1.180 history, whose waiting rows have no request key.
export async function historyRequestKey(recordId,clientId){
  const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(recordId+'\n'+clientId)));
  bytes[6]=(bytes[6]&15)|128;
  bytes[8]=(bytes[8]&63)|128;
  const hex=Array.from(bytes.slice(0,16),byte=>byte.toString(16).padStart(2,'0')).join('');
  return 'message-'+[hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20,32)].join('-');
}

export function resumeBroadcastHistory(state,recordId,updatedAt,choices){
  const record=broadcastHistory(state).find(item=>item.id===recordId);
  if(!record||record.updatedAt!==updatedAt)throw Error('История изменилась. Проверь получателей заново');
  const eligible=new Map(historyContinuation(state,record).filter(item=>!item.problem).map(item=>[item.clientId,item]));
  if(!choices.length||new Set(choices.map(item=>item.clientId)).size!==choices.length)throw Error('Нет получателей');
  const current=state.settings.telegramBroadcastRun;
  if(current&&current.id!==recordId){
    if(broadcastRunCounts(current).remaining)throw Error('Сначала заверши текущую рассылку');
    closeBroadcastRun(state,current.id);
  }
  const prepared=choices.map(({clientId,text,peerId,accountPeerId,key})=>{
    const entry=eligible.get(clientId);
    if(!entry||typeof text!=='string'||!text.trim()||text.length>MESSAGE_LIMIT||entry.text&&entry.text!==text
      ||!telegramPeer(peerId)||!telegramPeer(accountPeerId)||!sameTelegramDestination(entry.client?.telegram,{peerId,accountPeerId})
      ||!/^message-[a-f0-9-]{36}$/.test(key||'')||entry.requestKey&&entry.requestKey!==key)
      throw Error('Получатель или текст изменился. Проверь рассылку заново');
    return {client:entry.client,text:text.trim(),key};
  });
  const run=state.settings.telegramBroadcastRun??{id:record.id,title:record.title,at:record.at,message:record.message,recipients:[],excluded:[]};
  const existing=new Map(run.recipients.map(entry=>[entry.clientId,entry]));
  for(const {client,text,key} of prepared){
    if(!existing.has(client.id))run.recipients.push(prepareRecipient(state,client,text,key));
  }
  state.settings.telegramBroadcastRun=run;
  recordBroadcastHistory(state,run);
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

export async function continueBroadcastRun(run,{save,send,recipientIds,onlyWaiting=false,pause=()=>new Promise(resolve=>setTimeout(resolve,1000))}){
  const selected=recipientIds&&new Set(recipientIds);
  const remaining=run.recipients.filter(entry=>(!selected||selected.has(entry.clientId))&&
    (onlyWaiting?entry.status==='waiting':!['sent','skipped'].includes(entry.status)));
  for(const [index,entry] of remaining.entries()){
    await save(entry.clientId,{status:'sending',detail:null});
    try{
      const result=await send(entry);
      if(!result?.messageId)throw Error('Сервис не подтвердил отправку');
      await save(entry.clientId,{status:'sent',detail:null,sentAt:result.sentAt});
    }catch(error){
      await save(entry.clientId,{status:error?.telegramDelivery==='not-sent'?'waiting':'failed',detail:String(error?.message||'Отправка не подтверждена').slice(0,240)});
      return false;
    }
    if(index+1<remaining.length)await pause();
  }
  return true;
}
