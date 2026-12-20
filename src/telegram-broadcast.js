import {id} from './model-utils.js';
import {sameTelegramDestination} from './telegram-delivery.js';

// Store the exact recipients and request keys before the first message leaves the phone.
export function createBroadcastRun(state,group,entries){
  if(state.settings.telegramBroadcastRun)throw Error('Сначала заверши предыдущую рассылку');
  if(!entries.length)throw Error('Нет получателей');
  const run={id:id('telegram-broadcast'),title:group.title,at:new Date().toISOString(),recipients:entries.map(({client,text})=>{
    const pending=state.settings.pendingTelegram?.[client.id];
    const retry=pending?.kind==='broadcast'&&pending.text===text&&sameTelegramDestination(client.telegram,pending);
    return {clientId:client.id,name:client.name,text,peerId:client.telegram.peerId,accountPeerId:client.telegram.accountPeerId,
      key:retry?pending.key:id('message'),status:'waiting'};
  })};
  state.settings.telegramBroadcastRun=run;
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
