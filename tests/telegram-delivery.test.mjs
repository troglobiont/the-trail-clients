import assert from 'node:assert/strict';
import test from 'node:test';
import {failedTelegramAttempt,prepareTelegramAttempt,sameTelegramDestination,telegramDeliveryNotice} from '../src/telegram-delivery.js';

const binding={peerId:'123',accountPeerId:'456'};
const first={key:'message-1',text:'Привет! Как дела?',taskId:'task-1'};
const next={key:'message-2',text:'Привет! Как самочувствие?',taskId:'task-2'};

test('DNS or rejected key before an uncertain request keeps other templates available',()=>{
  for(const message of ['Unable to resolve host: no address associated with hostname','Проверь ключ сервиса']){
    const operation=prepareTelegramAttempt(null,binding,first);
    const failure=failedTelegramAttempt(operation,null,Error(message));
    assert.equal(failure.delivery,'not-sent');
    assert.match(telegramDeliveryNotice(failure),/Заготовка не отправлена/);
    assert.equal(prepareTelegramAttempt(failure,binding,next).key,next.key);
  }
});

test('a retry uses the same id, task and recipient even after a restart or a later DNS error',()=>{
  const previous={...first};
  const retry=prepareTelegramAttempt(previous,binding,{...first,key:'message-3',taskId:'task-3'});
  assert.equal(retry.key,first.key);
  assert.equal(retry.taskId,first.taskId);
  assert.equal(retry.accountPeerId,binding.accountPeerId);
  const failure=failedTelegramAttempt(retry,previous,Error('UnknownHostException'));
  assert.equal(failure.delivery,'unknown');
  assert.match(telegramDeliveryNotice(failure),/Перед ручной отправкой проверь чат/);
  assert.throws(()=>prepareTelegramAttempt(failure,binding,next),/предыдущую попытку/);
  assert(!sameTelegramDestination({...binding,accountPeerId:'777'},failure));
  assert.throws(()=>prepareTelegramAttempt(failure,{...binding,peerId:'888'},first),/Получатель изменился/);
});

test('tunnel failures and lost confirmations never imply that Telegram did not receive the message',()=>{
  for(const message of ['Сервис недоступен (530)','Read timed out','Сервис не подтвердил отправку']){
    const operation=prepareTelegramAttempt(null,binding,first);
    const failure=failedTelegramAttempt(operation,null,Error(message));
    assert.equal(failure.delivery,'unknown');
    assert.equal(prepareTelegramAttempt(failure,binding,{...first,key:'message-3'}).key,first.key);
  }
});

test('native Telegram is selected and used without contacting the Mac',async()=>{
  const {telegramConnectionForDelivery,sendTelegramOperation}=await import('../src/telegram-delivery.js');
  const calls=[];
  const direct={status:async()=>({state:'authorizationStateReady',account:{peerId:'456'}}),sendConfirmed:async(...args)=>{calls.push(args);return {delivery:'sent',messageId:'123456',sentAt:'2026-12-20T00:00:00Z'};}};
  const service=async()=>{throw Error('Mac выключен');};
  const connection=await telegramConnectionForDelivery({direct,service,serviceAvailable:true});
  assert.equal(connection.transport,'tdlib');
  const operation=prepareTelegramAttempt(null,binding,{...first,transport:connection.transport,kind:'broadcast'});
  const result=await sendTelegramOperation(operation,{direct,service,resumeOnly:false});
  assert.equal(result.messageId,'123456');assert.deepEqual(calls,[['456','123',first.text,first.key,false]]);
});
test('uncertain attempts retain their transport and native retries request the existing receipt',async()=>{
  const {requiredTelegramTransport,sendTelegramOperation}=await import('../src/telegram-delivery.js');
  assert.equal(requiredTelegramTransport({...first,delivery:'unknown'},{text:first.text}),'service');
  assert.equal(requiredTelegramTransport({...first,delivery:'unknown',transport:'tdlib'},{text:first.text}),'tdlib');
  assert.equal(requiredTelegramTransport(null,{recipientStatus:'sending',recipientTransport:'tdlib'}),'tdlib');
  assert.equal(requiredTelegramTransport(null,{recipientStatus:'failed'}),'service');
  const operation=prepareTelegramAttempt(null,binding,{...first,transport:'tdlib'});
  const direct={sendConfirmed:async(...args)=>{assert.equal(args[4],true);return {delivery:'unknown',reason:'native-missing'};}};
  const service=async()=>{throw Error('Must not fall back');};
  await assert.rejects(sendTelegramOperation(operation,{direct,service,resumeOnly:true}),error=>{
    const failure=failedTelegramAttempt(operation,operation,error);assert.equal(failure.delivery,'unknown');assert.equal(failure.transport,'tdlib');assert.equal(failure.reason,'native-missing');return true;
  });
});

test('a cold native session is allowed to reconnect before choosing any Mac service',async()=>{
  const {telegramConnectionForDelivery}=await import('../src/telegram-delivery.js');
  let checks=0;
  const direct={status:async()=>++checks===1?{state:'initializing'}:{state:'authorizationStateReady',connection:'connectionStateReady',account:{peerId:'456'}},sendConfirmed:async()=>{}};
  const result=await telegramConnectionForDelivery({direct,pause:async()=>{},service:async()=>{throw Error('Mac выключен');},serviceAvailable:true});
  assert.equal(result.transport,'tdlib');assert.equal(result.connection,'connectionStateReady');assert.equal(checks,2);
});
