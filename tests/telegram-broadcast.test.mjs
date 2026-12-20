import assert from 'node:assert/strict';
import test from 'node:test';
import {createBroadcastRun,broadcastRunCounts,continueBroadcastRun,updateBroadcastRecipient,broadcastHistory,broadcastHistoryCounts,closeBroadcastRun,BROADCAST_HISTORY_EVENT,historyContinuation,historyRequestKey,resumeBroadcastHistory} from '../src/telegram-broadcast.js';
import {prepareTelegramAttempt} from '../src/telegram-delivery.js';
import {emptyState,exportState,parseImport,mergeState} from '../src/core.js';
import {cloudData} from '../src/cloud-state.js';

const entries=Array.from({length:30},(_,index)=>({client:{id:`client-${index}`,name:`Тест ${index}`,telegram:{peerId:String(index+1),accountPeerId:'1000'}},text:`Привет ${index}`}));
const group={title:'Тестовая группа'};

test('an interrupted campaign survives reopening and retries only remaining recipients with original keys',async()=>{
  let state={settings:{},events:[]},run=createBroadcastRun(state,group,entries);
  const requestKeys=run.recipients.map(entry=>entry.key),calls=[];
  const options={save:async(clientId,patch)=>updateBroadcastRecipient(state,run.id,clientId,patch),pause:async()=>{}};
  assert.equal(await continueBroadcastRun(run,{...options,send:async entry=>{
    calls.push(entry.key);
    if(calls.length===6)throw Error('Network');
    return {messageId:String(calls.length),sentAt:'2026-12-20T09:46:57Z'};
  }}),false);
  assert.deepEqual(broadcastRunCounts(run),{sent:5,skipped:0,uncertain:1,remaining:25});
  assert.equal(run.recipients[5].detail,'Network');
  assert.deepEqual(calls,requestKeys.slice(0,6));
  state=JSON.parse(JSON.stringify(state));run=state.settings.telegramBroadcastRun;
  const continued=[];
  assert.equal(await continueBroadcastRun(run,{...options,send:async entry=>{
    continued.push(entry.key);return {messageId:entry.key,sentAt:'2026-12-20T10:00:00Z'};
  }}),true);
  assert.deepEqual(continued,requestKeys.slice(5));
  assert.deepEqual(broadcastRunCounts(run),{sent:30,skipped:0,uncertain:0,remaining:0});
  assert.throws(()=>createBroadcastRun(state,group,entries),/предыдущую рассылку/);
});

test('a persisted in-flight delivery retains the prepared Telegram request key and a skipped recipient is not sent',async()=>{
  const state={events:[],settings:{pendingTelegram:{'client-0':{key:'message-test',kind:'broadcast',text:entries[0].text,peerId:'1',accountPeerId:'1000',delivery:'unknown'}}}};
  let run=createBroadcastRun(state,group,entries.slice(0,3));
  assert.equal(run.recipients[0].key,'message-test');
  const operation=prepareTelegramAttempt(state.settings.pendingTelegram['client-0'],entries[0].client.telegram,{key:run.recipients[0].key,text:entries[0].text,kind:'broadcast'});
  assert.equal(operation.key,'message-test');
  updateBroadcastRecipient(state,run.id,'client-0',{status:'sending'});
  updateBroadcastRecipient(state,run.id,'client-1',{status:'skipped'});
  run=JSON.parse(JSON.stringify(run));
  const calls=[];
  await continueBroadcastRun(run,{save:async(clientId,patch)=>updateBroadcastRecipient(state,run.id,clientId,patch),pause:async()=>{},send:async entry=>{
    calls.push(entry.clientId);return {messageId:entry.key,sentAt:'2026-12-20T10:00:00Z'};
  }});
  assert.deepEqual(calls,['client-0','client-2']);
  assert.deepEqual(broadcastRunCounts(state.settings.telegramBroadcastRun),{sent:2,skipped:1,uncertain:0,remaining:0});
});


test('history survives closing an interrupted run, sync and backup with excluded and uncertain recipients distinct',()=>{
  const state=emptyState();
  const run=createBroadcastRun(state,group,entries.slice(0,3),{excluded:[entries[3]],message:'Имя, привет!'});
  updateBroadcastRecipient(state,run.id,'client-0',{status:'sent',sentAt:'2026-12-20T10:00:00Z'});
  updateBroadcastRecipient(state,run.id,'client-1',{status:'failed',detail:'Network'});
  closeBroadcastRun(state,run.id);
  assert.equal(state.settings.telegramBroadcastRun,undefined);
  const [record]=broadcastHistory(state);
  assert.ok(record.closedAt);
  assert.deepEqual(broadcastHistoryCounts(record),{sent:1,notSent:1,uncertain:1,excluded:1,total:3});
  assert.equal(record.type,BROADCAST_HISTORY_EVENT);
  assert.equal(record.message,'Имя, привет!');
  assert.deepEqual(record.recipients.map(entry=>entry.status),['sent','failed','waiting','excluded']);
  assert.ok(record.recipients.every(entry=>!('peerId' in entry)&&!('accountPeerId' in entry)&&!('key' in entry)));
  assert.deepEqual(cloudData(state).events[run.id],record);
  assert.deepEqual(broadcastHistory(parseImport(exportState(state))),[record]);
  const next=createBroadcastRun(state,group,entries.slice(0,1));
  assert.equal(broadcastHistory(state).length,2);
  assert.ok(broadcastHistory(state).some(item=>item.id===run.id));
  assert.ok(broadcastHistory(state).some(item=>item.id===next.id));
});

test('an existing 0.1.178 run is visible and can be closed into history, and a newer backup is merged',()=>{
  const state=emptyState();
  const run=createBroadcastRun(state,group,entries.slice(0,2));
  state.events=[];
  assert.equal(broadcastHistory(state)[0].id,run.id);
  closeBroadcastRun(state,run.id);
  const old=structuredClone(state),newer=structuredClone(state);
  newer.events[0].updatedAt='2099-01-01T00:00:00Z';
  newer.events[0].recipients[0].status='sent';
  newer.events[0].recipients[0].sentAt='2026-12-20T10:00:00Z';
  assert.equal(broadcastHistory(mergeState(old,newer))[0].recipients[0].status,'sent');
});


test('history continuation sends only waiting recipients and updates the same record without disturbing confirmed or uncertain rows',async()=>{
  const state=emptyState();
  const groupEntries=entries.slice(0,5).map(({client,text})=>({client:{...client,role:'Клиент',status:'Активный'},text}));
  state.clients=Object.fromEntries(groupEntries.map(({client})=>[client.id,client]));
  const firstRun=createBroadcastRun(state,group,groupEntries.slice(0,4),{excluded:[groupEntries[4]],message:'Привет!'});
  updateBroadcastRecipient(state,firstRun.id,'client-0',{status:'sent',sentAt:'2026-12-20T10:01:00Z'});
  updateBroadcastRecipient(state,firstRun.id,'client-1',{status:'failed',detail:'Network'});
  closeBroadcastRun(state,firstRun.id);
  const [record]=broadcastHistory(state),before=structuredClone(record.recipients.slice(0,2));
  const waiting=historyContinuation(state,record);
  assert.deepEqual(waiting.map(entry=>entry.clientId),['client-2','client-3']);
  assert.deepEqual(waiting.map(entry=>entry.text),['Привет 2','Привет 3']);
  const choices=waiting.map(entry=>({clientId:entry.clientId,text:entry.text,key:entry.requestKey,...entry.client.telegram}));
  const resumed=resumeBroadcastHistory(state,record.id,record.updatedAt,choices);
  assert.equal(resumed.id,firstRun.id);
  assert.deepEqual(resumed.recipients.map(entry=>entry.key),firstRun.recipients.slice(2).map(entry=>entry.key));
  const calls=[];
  await continueBroadcastRun(resumed,{onlyWaiting:true,recipientIds:choices.map(entry=>entry.clientId),pause:async()=>{},
    save:async(clientId,patch)=>updateBroadcastRecipient(state,resumed.id,clientId,patch),send:async entry=>{
      calls.push(entry.clientId);return {messageId:entry.key,sentAt:'2026-12-20T10:30:00Z'};
    }});
  closeBroadcastRun(state,resumed.id);
  const [finished]=broadcastHistory(state);
  assert.deepEqual(calls,['client-2','client-3']);
  assert.deepEqual(finished.recipients.slice(0,2),before);
  assert.deepEqual(broadcastHistoryCounts(finished),{sent:3,notSent:0,uncertain:1,excluded:1,total:4});
  assert.equal(broadcastHistory(state).length,1);
  assert.deepEqual(historyContinuation(state,finished),[]);
});

test('older history restores the common template for ordinary recipients and requires a separate text for a special recipient',async()=>{
  const state=emptyState();
  const clients=entries.slice(0,4).map(({client},i)=>({...client,role:'Клиент',status:i===3?'На паузе':'Активный',telegramAddressing:{shortName:'Имя'+i,...(i===1&&{language:'sr-Latn'})}}));
  state.clients=Object.fromEntries(clients.map(client=>[client.id,client]));
  const run=createBroadcastRun(state,group,clients.map(client=>({client,text:'Проверка'})),{message:'{короткое_имя}, привет!'});
  closeBroadcastRun(state,run.id);
  const record=state.events[0];for(const entry of record.recipients){delete entry.text;delete entry.requestKey;}
  state.settings.pendingTelegram={'client-2':{delivery:'unknown',kind:'broadcast',key:'message-other',text:'test',...clients[2].telegram}};
  const preview=historyContinuation(state,record);
  assert.equal(preview[0].text,'Имя0, привет!');assert.equal(preview[1].text,'');
  assert.match(preview[2].problem,/неподтверждённую/);assert.match(preview[3].problem,/неактивен/);
  const keys=await Promise.all(preview.slice(0,2).map(entry=>historyRequestKey(record.id,entry.clientId)));
  assert.equal(keys[0],await historyRequestKey(record.id,preview[0].clientId));assert.notEqual(keys[0],keys[1]);
  const choices=preview.slice(0,2).map((entry,i)=>({clientId:entry.clientId,text:entry.text||'Brate, cao!',key:keys[i],...entry.client.telegram}));
  assert.throws(()=>resumeBroadcastHistory(state,record.id,record.updatedAt,[{...choices[0],peerId:'9999'}]),/Получатель/);
  const restored=resumeBroadcastHistory(state,record.id,record.updatedAt,choices);
  assert.deepEqual(restored.recipients.map(entry=>entry.text),['Имя0, привет!','Brate, cao!']);
  assert.deepEqual(restored.recipients.map(entry=>entry.key),keys);
  assert.equal(broadcastHistory(state)[0].recipients.length,4);
  assert.equal(broadcastHistory(state)[0].recipients[3].status,'waiting');
});

test('an open batch can send selected waiting recipients without retrying uncertain deliveries',async()=>{
  const state=emptyState();
  const run=createBroadcastRun(state,group,entries.slice(0,4));
  updateBroadcastRecipient(state,run.id,'client-0',{status:'sent',sentAt:'2026-12-20T10:01:00Z'});
  updateBroadcastRecipient(state,run.id,'client-1',{status:'sending'});
  updateBroadcastRecipient(state,run.id,'client-2',{status:'failed',detail:'Network'});
  const calls=[];
  await continueBroadcastRun(run,{onlyWaiting:true,recipientIds:['client-0','client-1','client-2','client-3'],pause:async()=>{},
    save:async(clientId,patch)=>updateBroadcastRecipient(state,run.id,clientId,patch),send:async entry=>{
      calls.push(entry.clientId);return {messageId:entry.key,sentAt:'2026-12-20T11:00:00Z'};
    }});
  assert.deepEqual(calls,['client-3']);assert.deepEqual(broadcastHistoryCounts(broadcastHistory(state)[0]),{sent:2,notSent:0,uncertain:2,excluded:0,total:4});
});

test('a definitively rejected TDLib message remains eligible for the unsent-history continuation',async()=>{
  const state={settings:{},events:[]},run=createBroadcastRun(state,group,entries.slice(0,2));
  const original=run.recipients[0].key;
  const failure=Object.assign(Error('Telegram отклонил отправку'),{telegramDelivery:'not-sent'});
  assert.equal(await continueBroadcastRun(run,{save:async(id,patch)=>updateBroadcastRecipient(state,run.id,id,patch),send:async()=>{throw failure;},pause:async()=>{}}),false);
  assert.equal(state.settings.telegramBroadcastRun.recipients[0].status,'waiting');
  assert.equal(state.settings.telegramBroadcastRun.recipients[0].key,original);
  assert.equal(broadcastHistoryCounts(broadcastHistory(state)[0]).notSent,2);
});
