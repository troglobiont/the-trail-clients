import assert from 'node:assert/strict';
import test from 'node:test';
import {createBroadcastRun,broadcastRunCounts,continueBroadcastRun,updateBroadcastRecipient} from '../src/telegram-broadcast.js';
import {prepareTelegramAttempt} from '../src/telegram-delivery.js';

const entries=Array.from({length:30},(_,index)=>({client:{id:`client-${index}`,name:`Тест ${index}`,telegram:{peerId:String(index+1),accountPeerId:'1000'}},text:`Привет ${index}`}));
const group={title:'Тестовая группа'};

test('an interrupted campaign survives reopening and retries only remaining recipients with original keys',async()=>{
  let state={settings:{}},run=createBroadcastRun(state,group,entries);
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
  const state={settings:{pendingTelegram:{'client-0':{key:'message-test',kind:'broadcast',text:entries[0].text,peerId:'1',accountPeerId:'1000',delivery:'unknown'}}}};
  let run=createBroadcastRun(state,group,entries.slice(0,3));
  assert.equal(run.recipients[0].key,'message-test');
  const operation=prepareTelegramAttempt(state.settings.pendingTelegram['client-0'],entries[0].client.telegram,{key:run.recipients[0].key,text:entries[0].text,kind:'broadcast'});
  assert.equal(operation.key,'message-test');
  updateBroadcastRecipient(state,run.id,'client-0',{status:'sending'});
  updateBroadcastRecipient(state,run.id,'client-1',{status:'skipped'});
  run=JSON.parse(JSON.stringify(run));
  const calls=[];
  await continueBroadcastRun(run,{save:async(clientId,patch)=>updateBroadcastRecipient(state,run.id,clientId,patch),pause:async()=>{},send:async entry=>{
    calls.push(entry.clientId);return {messageId:entry.key};
  }});
  assert.deepEqual(calls,['client-0','client-2']);
  assert.deepEqual(broadcastRunCounts(state.settings.telegramBroadcastRun),{sent:2,skipped:1,uncertain:0,remaining:0});
});
