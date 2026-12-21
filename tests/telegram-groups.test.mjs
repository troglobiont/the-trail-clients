import assert from 'node:assert/strict';
import test from 'node:test';
import {createClient,emptyState,exportState,parseImport} from '../src/core.js';
import {broadcastPreview,broadcastGroups,personalTelegramTemplate,saveBroadcastGroup,SHORT_NAME} from '../src/telegram-groups.js';

test('individual Telegram templates preserve the original or use a short name and lowercase greeting',()=>{
  assert.equal(personalTelegramTemplate('Привет! Как дела?','Слава'),'Слава, привет, как дела?');
  assert.equal(personalTelegramTemplate('Привет! Как самочувствие?',' Слава '),'Слава, привет, как самочувствие?');
  assert.equal(personalTelegramTemplate('Привет! Как дела?',''),'Привет! Как дела?');
});

test('a synced group keeps ID-based addressing, exclusions and separate text for Serbian',()=>{
  const state=emptyState();
  const normal=createClient(state,{name:'Тестовая Александра',telegram:{peerId:'10',accountPeerId:'1'},telegramAddressing:{shortName:'Саша'}});
  const special=createClient(state,{name:'Тестовая Инес',telegram:{peerId:'11',accountPeerId:'1'},telegramAddressing:{shortName:'Инес',language:'sr-Latn'}});
  const excluded=createClient(state,{name:'Тестовый исключённый',telegram:{peerId:'12',accountPeerId:'1'}});
  const paused=createClient(state,{name:'Тестовый на паузе',status:'На паузе'});
  const group=saveBroadcastGroup(state,null,{title:'BG',clientIds:[normal.id,special.id,excluded.id,paused.id,normal.id]});
  const restored=parseImport(exportState(state));
  assert.deepEqual(broadcastGroups(restored),[group]);
  const preview=broadcastPreview(restored,group,new Set([excluded.id]),SHORT_NAME+', привет!');
  assert.deepEqual(preview.map(({client,text,problem})=>[client.id,text,problem]),[
    [normal.id,'Саша, привет!',null],
    [special.id,'','Нужен отдельный текст на сербском'],
    [excluded.id,', привет!','Исключён из этой отправки'],
  ]);
  assert.equal(broadcastPreview(state,group,new Set(), 'Привет!',{[special.id]:'Brate, kako si?'})[1].text,'Brate, kako si?');
});


test('default broadcast salutation requires body text and remains optional',()=>{
  const state=emptyState();
  const person=createClient(state,{name:'Тестовый клиент',telegram:{peerId:'10',accountPeerId:'1'},telegramAddressing:{shortName:'Саша'}});
  const group=saveBroadcastGroup(state,null,{title:'Тест',clientIds:[person.id]});
  assert.equal(broadcastPreview(state,group,new Set(),SHORT_NAME+', ')[0].problem,'Введи текст');
  assert.equal(broadcastPreview(state,group,new Set(),SHORT_NAME)[0].problem,'Введи текст');
  const withName=broadcastPreview(state,group,new Set(),SHORT_NAME+', привет!')[0];
  assert.equal(withName.text,'Саша, привет!');assert.equal(withName.problem,null);
  const withoutName=broadcastPreview(state,group,new Set(),'Привет!')[0];
  assert.equal(withoutName.text,'Привет!');assert.equal(withoutName.problem,null);
});
