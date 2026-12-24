import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {clubCalendarFeed} from '../server/club-calendar-feed.js';
import {calendarPublisher} from '../portal/calendar-publisher.mjs';
import {portalView} from '../portal/model.mjs';

const now=new Date('2026-12-24T09:00:00Z');
const token='fixture-token';
const tokenHash=createHash('sha256').update(token).digest('hex');
const request=new Request('https://example.com',{headers:{'x-trail-feed-token':token}});
const meeting=(id,hour)=>({id,summary:'Группа · Калемегдан · Алексей',start:{dateTime:'2026-12-26T'+hour+':00:00Z'},
  end:{dateTime:'2026-12-26T'+hour+':30:00Z'},description:'Заметка тренера',attendees:[{email:'example@example.com'}]});
const project=async events=>(await clubCalendarFeed(request,{tokenHash,now,readEvents:async()=>events})).json();

test('club feed checks authorization before reading and projects only group meetings',async()=>{
  const denied=await clubCalendarFeed(new Request('https://example.com'),{tokenHash,readEvents:()=>assert.fail()});
  assert.equal(denied.status,401);
  const feed=await project([meeting('group','09'),{...meeting('private','10'),summary:'Персональная · Клиент · Сергей'}]);
  assert.equal(feed.events.length,1);
  assert.deepEqual(Object.keys(feed.events[0]).sort(),['coachName','end','id','kind','location','start','title']);
  assert.equal(feed.events[0].id.length,64);
  assert.equal(feed.events[0].coachName,'Алексей');
  assert.equal(feed.from,'2026-12-21');
  assert.equal(feed.through,'2027-01-17');
});

test('the authorised beta tester can see group events without a paid tariff',async()=>{
  const calendar={...await project([meeting('group','09')]),checkedAt:now.toISOString()};
  const source={clientId:'athlete',weeks:[],results:[],calendar,
    data:{clients:{athlete:{id:'athlete',status:'Активный',role:'Клиент',name:'Тест'}}}};
  const view=clubOnly=>portalView(source,{identity:{clubOnly},week:calendar.from,today:'2026-12-24'});
  assert.equal(view(false).calendar.sessions.length,0);
  assert.equal(view(true).calendar.sessions.length,1);
  assert.deepEqual(view(true).billing.tariffs,[]);
});

test('club snapshot handles a move, an ID-only cancellation and repeated polling without duplicates',async t=>{
  t.mock.timers.enable({apis:['Date'],now});
  const input={revision:1,grants:[{user:'tester',clientId:'athlete',grantedAt:'2026-12-01'}],
    data:{clients:{athlete:{id:'athlete',status:'Активный',role:'Клиент'}}}};
  const notices=[];
  const rpc=async(name,body)=>{
    if(name.endsWith('calendar_input'))return input;
    assert.ok(name.endsWith('calendar_commit'));
    input.calendar={from:body.p_from,through:body.p_through,events:body.p_events,checkedAt:now.toISOString()};
    notices.push(...body.p_notices);
    return true;
  };
  const publisher=calendarPublisher({rpc,owner:'owner',origin:'https://beta.thetrail.space'});
  await publisher.publish(await project([meeting('move','08'),meeting('cancel','09')]),{clubOnly:true,initial:true});
  assert.equal(notices.length,0);
  const changed=await project([meeting('move','10'),{id:'cancel',status:'cancelled'}]);
  await publisher.publish(changed,{clubOnly:true});
  await publisher.publish(changed,{clubOnly:true});
  assert.deepEqual(notices.map(n=>n.subject),['Изменилось расписание THE.TRAIL','Тренировка THE.TRAIL отменена']);
  assert.equal(input.calendar.events.filter(e=>e.cancelled).length,1);
  assert.ok(notices.every(n=>n.user==='tester'));
  await assert.rejects(publisher.publish({...changed,events:[{...changed.events[0],kind:'personal'}]},{clubOnly:true}));
});
