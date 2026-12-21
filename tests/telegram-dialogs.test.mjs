import test from 'node:test';
import assert from 'node:assert/strict';
import {telegramDialogPerson,linkedTelegramPeople,telegramDialogPeers,telegramUnread,telegramDialogTime,telegramContactDays,sortTelegramDialogs,matchesTelegramChat,telegramChatSegments} from '../src/telegram-dialogs.js';
const binding=(peerId,accountPeerId='100')=>({peerId,accountPeerId});
const client={id:'client',name:'Анна',role:'Клиент',telegram:binding('101')};
const staff={id:'staff',name:'Дарья',role:'Тренер',teamRole:'Организатор',telegram:binding('102'),teamAdmin:{visible:false}};
const unbound={id:'unbound',name:'Тренер',role:'Тренер'};
const state={clients:{client,staff,unbound,other:{id:'other',name:'Другой',role:'Клиент',telegram:binding('103','200')},merged:{...client,id:'merged',mergedInto:'client'}}};

test('linked clients and team members share a chat directory including hidden staff for the owner',()=>{
  assert.equal(telegramDialogPerson(unbound),true);
  assert.deepEqual(linkedTelegramPeople(state).map(person=>person.id),['client','staff','other']);
  assert.deepEqual(telegramDialogPeers(state,'100'),['101','102']);
  assert.equal(telegramDialogTime(unbound,null),0);
});
test('server summaries move fresh chats up, preserving true unread counts',()=>{
  const summaries=new Map([['101',{last:{date:100},unread:0}],['102',{last:{date:110},unread:3}]]);
  assert.deepEqual(sortTelegramDialogs([client,staff],person=>summaries.get(person.telegram.peerId)).map(person=>person.id),['staff','client']);
  assert.equal(telegramUnread(summaries.get('102')),3);
  assert.equal(telegramUnread(summaries.get('101')),0);
  assert.equal(telegramUnread(null),0);
});


test('chat filters use live client status, current tariffs and actual online format',()=>{
  const today='2026-12-21',group={...client,status:'Активный',format:'Очно',group:'Да'},
    online={...client,id:'online',status:'Активный',format:'Дистанционно'},
    paused={...client,id:'paused',status:'На паузе',format:'Очно',group:'Да'},
    personal={...client,id:'personal',status:'Активный',format:'Очно',group:'Да',personal:'gym'},
    archived={...client,id:'archive',status:'Завершил'},
    pending={...client,id:'pending',status:'Ожидает старта'};
  const s={clients:{client:group,online,paused,personal,archived,pending,staff},accounting:{services:{
    group:{clientId:group.id,kind:'belgrade',startsOn:'2026-11-01'},
    other:{clientId:personal.id,kind:'personal',place:'Зал',startsOn:'2026-11-01'},
    ended:{clientId:personal.id,kind:'belgrade',startsOn:'2026-10-01',endsOn:'2026-11-30'},
    future:{clientId:online.id,kind:'belgrade',startsOn:'2027-01-01'}
  }}};
  const filter=(scope,segment='all')=>Object.values(s.clients).filter(person=>matchesTelegramChat(s,person,{scope,segment,today})).map(person=>person.id);
  assert.deepEqual(filter('active'),['client','online','personal']);
  assert.deepEqual(filter('active','group'),['client']);
  assert.deepEqual(filter('active','online'),['online']);
  assert.deepEqual(filter('active','personal'),['personal']);
  assert.deepEqual(filter('active','gym'),['personal']);
  assert.deepEqual(filter('paused'),['paused']);assert.deepEqual(filter('archive'),['archive']);
  assert.deepEqual(filter('pending'),['pending']);assert.deepEqual(filter('team'),['staff']);
  assert.deepEqual(telegramChatSegments(s,personal,today),['personal','gym']);
  assert.equal(matchesTelegramChat(s,paused,{scope:'unread',summary:{unread:2},today}),true);
  group.status='На паузе';assert.deepEqual(filter('active','group'),[]);assert.deepEqual(filter('paused'),['client','paused']);
});

test('oldest first includes clients without a recorded contact at the top',()=>{
  const recent={...client,lastContact:{at:'2026-12-20T12:00:00Z',channel:'Telegram'}};
  const older={...staff,lastContact:{at:'2026-12-01T12:00:00Z',channel:'Telegram'}};
  assert.deepEqual(sortTelegramDialogs([recent,unbound,older],()=>null,{oldestFirst:true}).map(p=>p.id),['unbound','staff','client']);
});


test('days without Telegram contact follow Belgrade calendar dates and confirmed messages',()=>{
  const today='2026-12-21',message={date:Date.parse('2026-12-20T23:30:00Z')/1000,status:'sent'};
  assert.equal(telegramContactDays(client,{last:message},today),0);
  const older={...client,telegramActivity:{peerId:'101',at:'2026-12-11T12:00:00Z'}};
  assert.equal(telegramContactDays(older,{last:{...message,status:'pending'}},today),10);
  assert.equal(telegramContactDays(older,{last:message},today),0);
  assert.equal(telegramContactDays({...client,lastContact:{channel:'Telegram',at:'2026-12-20T12:00:00Z'}},null,today),1);
  assert.equal(telegramContactDays({...client,telegramActivity:{peerId:'999',at:'2026-12-18T12:00:00Z'},lastContact:{channel:'Телефон',at:'2026-12-19T12:00:00Z'}},null,today),null);
  assert.equal(telegramContactDays(client,{last:{...message,status:'failed'}},today),null);
});


test('ping selects only active linked clients strictly beyond each contact threshold',()=>{
  const today='2026-12-21',active={...client,status:'Активный',format:'Очно',group:'Да',telegramActivity:{peerId:'101',at:'2026-12-06T12:00:00Z'}};
  const s={clients:{client:active}};
  const match=(person,pingDays,summary,segment='all')=>matchesTelegramChat(s,person,{scope:'ping',pingDays,summary,today,segment});
  assert.equal(match(active,7),true);assert.equal(match(active,14),true);assert.equal(match(active,30),false);
  assert.equal(match({...active,telegramActivity:{peerId:'101',at:'2026-12-07T12:00:00Z'}},14),false);
  assert.equal(match({...active,status:'На паузе'},7),false);
  assert.equal(match({...active,status:'Завершил'},7),false);
  assert.equal(match({...active,engagement:'occasional'},7),false);
  assert.equal(match({...active,role:'Тренер'},7),false);
  assert.equal(match({...active,telegram:null},7),false);
  assert.equal(match({...active,telegramActivity:null},7),false);
  assert.equal(match(active,7,{last:{status:'sent',date:Date.parse('2026-12-20T12:00:00Z')/1000}}),false);
  assert.equal(match(active,7,{last:{status:'pending',date:Date.parse('2026-12-20T12:00:00Z')/1000}}),true);
  assert.equal(match(active,7,null,'group'),true);assert.equal(match(active,7,null,'online'),false);
  const moreDistant={...active,id:'older',telegramActivity:{peerId:'101',at:'2026-11-10T12:00:00Z'}};
  const pending={last:{status:'pending',date:Date.parse('2026-12-20T12:00:00Z')/1000}};
  assert.deepEqual(sortTelegramDialogs([active,moreDistant],person=>person===moreDistant?pending:null,{oldestFirst:true,confirmedOnly:true}).map(person=>person.id),['older','client']);
});
