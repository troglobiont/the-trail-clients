import test from 'node:test';
import assert from 'node:assert/strict';
import {telegramDialogPerson,linkedTelegramPeople,telegramDialogPeers,telegramUnread,telegramDialogTime,sortTelegramDialogs} from '../src/telegram-dialogs.js';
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
