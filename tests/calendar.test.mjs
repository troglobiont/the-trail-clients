import test from 'node:test';
import assert from 'node:assert/strict';
import {createClient, emptyState, linkCalendarTask} from '../src/core.js';
import * as A from '../src/accounting.js';
import {localDate} from '../src/model-utils.js';
import {athleteScheduleEntries, athleteScheduleKinds, calendarClient, calendarPlace, calendarReviewEntries, calendarTodayEvents, cancellationRecipients, isSchedulingTask, matchesScheduleKind, personalBillingOptions, personalBookingTiming, personalWeekMeetings, taskCalendarChoices} from '../src/calendar-ui.js';
import {cancellationText,notifyCancellation} from '../src/schedule-cancellation-ui.js';
import {telegramConnectionForDelivery,sendTelegramOperation} from '../src/telegram-delivery.js';
import {athleteGroupSchedule,athletePlanSessions,athleteWorkoutType,availableGroupMeeting,canTrainWithGroup,combineAthleteWeek,trainingPlanDisplay} from '../src/training-calendar-ui.js';
import {personalCopyStatus} from '../src/personal-week-copy.js';
import {calendarEvent} from '../server/calendar-edge.js';
import {OWNER_COACH,previewGroupScheduleVisible} from '../src/role-preview.js';
import {GROUP_STAFFING} from '../src/coach-accounting.js';

test('older group sessions remain eligible for monthly review while resolved sessions are excluded',async()=>{
  const state=emptyState(),now=Date.parse('2026-12-11T12:00:00Z'),day='2026-12-01';
  const slot=(id,kind)=>({day,event:{id,kind,start:day+'T07:00:00+01:00',end:day+'T08:00:00+01:00'}});
  state.events.push({type:'coach-group-completion',calendarRef:'recorded'});
  const entries=[slot('unmarked','group'),slot('recorded','group'),slot('old-personal')];
  assert.deepEqual((await calendarReviewEntries(state,entries,now,{groupFrom:day})).map(({event})=>event.id),['unmarked']);
});

test('today includes completed and upcoming slots once, using the Belgrade date and excluding cancellations',()=>{
  const s=emptyState();
  s.events.push({type:GROUP_STAFFING,calendarRef:'cancelled-group',cancellation:{day:'2026-12-11'}});
  s.tasks.cancelled={calendarEvent:{id:'cancelled-personal',cancelled:true}};
  const early={id:'early',start:'2026-12-10T23:30:00Z'};
  const evening={id:'evening',start:'2026-12-11T18:00:00Z'};
  const events=[evening,early,evening,
    {id:'next-day',start:'2026-12-11T23:30:00Z'},
    {...evening,id:'cancelled-group',kind:'group'},
    {...evening,id:'cancelled-personal'},
    {...evening,id:'cancelled-in-calendar',status:'cancelled'}];
  assert.deepEqual(calendarTodayEvents(s,events,'2026-12-11').map(e=>e.id),['early','evening']);
});

test('direct booking distinguishes an ended, ongoing and future slot using Belgrade time',()=>{
  const now=Date.parse('2026-11-30T09:30:00Z');
  assert.equal(personalBookingTiming('2026-11-29','23:45',60,now),'ended');
  assert.equal(personalBookingTiming('2026-11-30','09:30',60,now),'ended');
  assert.equal(personalBookingTiming('2026-11-30','10:00',60,now),'ongoing');
  assert.equal(personalBookingTiming('2026-11-30','11:30',60,now),'future');
  assert.equal(personalBookingTiming('2026-10-25','02:30',60,now),'clock-change');
  assert.equal(personalBookingTiming('2026-03-29','02:30',60,now),'clock-change');
  assert.equal(personalBookingTiming('2026-03-29','01:45',60,Date.parse('2026-03-29T01:15:00Z')),'ongoing');
  assert.equal(personalBookingTiming('2026-07-01','09:00',60,Date.parse('2026-07-01T08:00:00Z')),'ended');
});

test('the opt-in calendar feed keeps groups separate from clients and scopes group meetings to the assigned coach',()=>{
  const dateTime='2026-11-26T19:00:00+01:00';
  const raw={id:'group-event',summary:'Группа · Калемегдан · Алексей',start:{dateTime},end:{dateTime:'2026-11-26T20:00:00+01:00'}};
  assert.equal(calendarEvent(raw,'calendar'),null);
  assert.equal(calendarEvent({...raw,status:'cancelled'},'calendar',true),null);
  const event=calendarEvent(raw,'calendar',true);
  assert.equal(event.kind,'group');
  assert.equal(event.location,'Калемегдан');
  const s=emptyState(),coach=createClient(s,{name:'Соболев Алексей',role:'Тренер'});
  assert(previewGroupScheduleVisible(event,s,{role:'superadmin'}));
  assert(previewGroupScheduleVisible(event,s,{role:'coach',coachId:coach.id}));
  assert(!previewGroupScheduleVisible(event,s,{role:'coach',coachId:OWNER_COACH}));
  assert(!previewGroupScheduleVisible(event,s,{role:'athlete'}));
  assert.equal(calendarClient(event,s.clients,coach.id),undefined);
  const personal={...raw,summary:'Персональная · Тестовый клиент · Сергей'};
  assert.deepEqual(calendarEvent(personal,'calendar',true),calendarEvent(personal,'calendar'));
});

test('finding a session by a unique first name does not associate an ambiguous first name', () => {
  const task = {id:'task-1',clientId:'c1',title:'Согласовать день недели и время тренировки'};
  const clients = {c1:{id:'c1',name:'Тестова Эмилия'},c2:{id:'c2',name:'Тестов Иван'}};
  const singleName = {id:'one',title:'Персональная · Эмилия · Сергей'};
  const fullName = {id:'two',title:'Персональная · Эмилия Тестова · Сергей'};
  const foreign = {id:'three',title:fullName.title,clientId:'c2'};
  assert.ok(isSchedulingTask(task));
  assert.deepEqual(taskCalendarChoices([singleName,fullName,foreign],clients,task,{}),[singleName,fullName]);
  clients.c3 = {id:'c3',name:'Примерова Эмилия'};
  assert.deepEqual(taskCalendarChoices([singleName,fullName,foreign],clients,task,{}),[fullName]);
});

test('linking keeps the calendar event on the completed task and rejects another task using it', () => {
  const task = {id:'task-1',clientId:'c1',phase:'todo'}, other = {...task,id:'task-2'};
  const s = {tasks:{[task.id]:task,[other.id]:other},events:[]};
  const event = {id:'google-event',start:'2026-11-19T15:30:00+01:00',end:'2026-11-19T16:30:00+01:00'};
  linkCalendarTask(s,task.id,event);
  assert.equal(task.phase,'done');
  assert.equal(task.calendarEvent.id,event.id);
  assert.throws(()=>linkCalendarTask(s,other.id,event),/уже привязана/u);
  assert.equal(other.phase,'todo');
});

test('the abbreviated title for an outdoor session resolves to the client and outdoor tariff', () => {
  const client = {id:'c1',name:'Тестов Владимир'};
  const event = {title:'Персональная · Владимир · Сергей',location:'Калемегдан'};
  assert.equal(calendarClient(event,{c1:client}),client);
  assert.equal(calendarPlace(event.location),'Улица');
  assert.equal(calendarPlace('Mega Gym'),'Зал');
});

test('schedule filters keep group meetings separate from personal gym and outdoor sessions', () => {
  const group = {kind:'group', location:'Mega Gym'};
  const gym = {location:'Mega Gym'};
  const outdoor = {location:'Калемегдан'}, explicitlyOutdoor = {location:'Улица · Fitness Park'};
  const unknown = {location:''};
  const events = [group,gym,outdoor,explicitlyOutdoor,unknown];
  assert.deepEqual(events.filter(event=>matchesScheduleKind(event,null)),events);
  assert.deepEqual(events.filter(event=>matchesScheduleKind(event,'group')),[group]);
  assert.deepEqual(events.filter(event=>matchesScheduleKind(event,'gym')),[gym]);
  assert.deepEqual(events.filter(event=>matchesScheduleKind(event,'outside')),[outdoor,explicitlyOutdoor]);
});

test('gym draft distinguishes past dates, prior copies, trainer overlaps and a second session',()=>{
  const from='2026-11-30',now=new Date('2026-11-30T10:00:00+01:00'),gym=value=>value==='Зал';
  const proposed={sourceId:'last',clientId:'a',day:'2026-12-01',time:'18:00',location:'Зал',minutes:60};
  const event={clientId:'a',location:'Зал',start:'2026-12-01T19:00:00+01:00',end:'2026-12-01T20:00:00+01:00'};
  const status=(item,target)=>personalCopyStatus({...proposed,...item},target,from,gym,now);
  assert.equal(status({day:from,time:'09:00'},[]),'past');
  assert.equal(status({time:'19:00'},[event]),'existing');
  assert.equal(status({},[{...event,copyWeek:from,copySource:'last'}]),'existing');
  assert.equal(status({time:'18:30'},[{...event,clientId:'b'}]),'overlap');
  assert.equal(status({},[event]),'same-day');
  assert.equal(status({allowSameDay:true},[event]),null);
});

test('the athlete calendar combines only an explicit same-day event link and keeps other sessions on that day',()=>{
  const day='2026-11-28',club={id:'calendar:club',calendarEventId:'club',start:day+'T10:00:00+01:00',
    title:'Групповая тренировка',kind:'group',day,subtitle:'10:00 · Парк'};
  const gym={...club,id:'calendar:gym',calendarEventId:'gym',kind:'gym',start:day+'T13:00:00+01:00'};
  const exact={id:'100',calendarEventId:'club',title:'Лёгкий бег',description:'Усилие на подъёмах',day};
  const unlinked={id:'101',title:club.title,day,kind:'group'};
  const moved={id:'102',calendarEventId:'moved',title:'ОФП',day};
  const report={id:'103',title:'Отчёт',day,kind:'weekly-report'};
  const meetings=[club,gym,{...club,id:'calendar:moved',calendarEventId:'moved',day:'2026-11-29'}];
  const items=combineAthleteWeek([exact,unlinked,moved,report],meetings);
  assert.deepEqual(items.map(item=>item.id),['calendar:club','calendar:gym','101','102','103','calendar:moved']);
  assert.deepEqual(items[0],{...club,title:exact.title,description:exact.description,assignedWorkoutId:exact.id});
  assert(!availableGroupMeeting(items[0]));
  assert(availableGroupMeeting(items.find(item=>item.id==='calendar:moved')));
  assert(!availableGroupMeeting(unlinked));
  assert.deepEqual(combineAthleteWeek([exact,{...exact,id:'104'}],[club]).map(item=>item.id),['calendar:club','100','104']);
});

test('cancellation includes the calendar roster and only an unambiguous personal client',()=>{
  const state=emptyState(), first=createClient(state,{name:'Тестов Иван'}),
    second=createClient(state,{name:'Тестова Мария'}), paused=createClient(state,{name:'Примерова Мария',status:'На паузе'}),
    coach=createClient(state,{name:'Тестов Алексей',role:'Тренер'});
  second.coachId=coach.id;
  for(const client of [first,second,paused]){
    A.saveService(state,{clientId:client.id,kind:'belgrade',block:'belgrade',place:null,currency:'RSD',rate:800000,
      startsOn:'2026-11-01',endsOn:null,day:20,reminder:false});
  }
  const group={id:'group',kind:'group',start:'2026-11-28T18:00:00+01:00',coachName:'Алексей',rosterCoachName:'Сергей'};
  assert.deepEqual(cancellationRecipients(state,group).map(c=>c.id),[first.id]);
  assert.deepEqual(cancellationRecipients(state,{...group,rosterCoachName:'Другой'}),[]);
  const personal={id:'personal',title:'Персональная · Тестова Мария · Сергей'};
  assert.deepEqual(cancellationRecipients(state,personal).map(c=>c.id),[second.id]);
  assert.deepEqual(cancellationRecipients(state,{...personal,clientId:first.id}),[]);
  assert.deepEqual(cancellationRecipients(state,{...personal,title:'Персональная · Иван · Сергей'}),[]);
  assert.deepEqual(cancellationRecipients(state,personal,first.id).map(c=>c.id),[first.id]);
});

test('cancellation notifications use TDLib without Mac and retry only existing uncertain sends',async()=>{
  const event={id:'group',kind:'group',start:'2026-11-28T18:00:00+01:00',location:'Парк'};
  const body=cancellationText(event,'28 нояб.','18:00–19:00','Из-за погоды');
  const binding={peerId:'123',accountPeerId:'456'};
  const clients={a:{id:'a',telegram:binding},b:{id:'b',telegram:binding},c:{id:'c',telegram:{...binding,peerId:'789'}}};
  const calls=[];
  const direct={status:async()=>({state:'authorizationStateReady',connection:'connectionStateReady',account:{peerId:'456'}}),
    sendConfirmed:async(...args)=>{
      calls.push(args);
      return calls.length===1?{delivery:'unknown',reason:'native-pending'}:{delivery:'sent',messageId:'10',sentAt:'2026-11-27T13:00:00Z'};
    }};
  const service=async()=>{assert.fail('Mac service must not be called');};
  const send=(recipients)=>notifyCancellation({event,body,state:()=>({clients}),recipients,
    connectionForSend:requiredTransport=>telegramConnectionForDelivery({direct,service,serviceAvailable:false,requiredTransport}),
    sendOperation:(operation,{resumeOnly})=>sendTelegramOperation(operation,{direct,service,resumeOnly})});
  const results=await send(Object.values(clients).map(client=>({client,binding})));
  assert.equal(calls.length,1);
  assert.match(results[0].error,/не подтвердил/u);
  assert.equal(results[1].error,results[0].error);
  assert.match(results[2].error,/изменилась/u);
  assert.equal((await send(results.slice(0,2)))[0].error,null);
  assert.equal(calls.length,2);
  assert.deepEqual(calls[0].slice(0,4),calls[1].slice(0,4));
  assert.match(calls[0][3],/^message-[a-zA-Z0-9-]{1,80}$/);
  assert.match(calls[0][2],/18:00–19:00 · Парк\nИз-за погоды/u);
  assert.equal(calls[0][4],false);assert.equal(calls[1][4],true);
});

test('cancellation checks the Telegram session and bound account before sending',async()=>{
  const event={id:'personal',kind:'personal',start:'2026-11-28T18:00:00+01:00'};
  const binding={peerId:'123',accountPeerId:'456'};
  const client={id:'a',telegram:binding};
  const params={event,body:'Тренировка отменена',state:()=>({clients:{a:client}}),recipients:[{client,binding}],
    sendOperation:async()=>assert.fail('Unverified recipient must not be sent a message')};
  const offline=await notifyCancellation({...params,connectionForSend:async()=>{throw Error('Войди в Telegram через Настройки → Агент и Telegram');}});
  assert.match(offline[0].error,/Войди в Telegram/u);
  assert.equal(offline[0].attempt,undefined);
  const differentAccount=await notifyCancellation({...params,connectionForSend:async()=>({connected:true,transport:'tdlib',account:{peerId:'999'}})});
  assert.match(differentAccount[0].error,/аккаунту Telegram/u);
  const legacy=await notifyCancellation({...params,connectionForSend:async()=>({connected:true,transport:'service',account:{peerId:'456'}})});
  assert.match(legacy[0].error,/Подключи Telegram/u);
});

test('the athlete week requires an unambiguous client and a personal tariff at the venue on that date', () => {
  const s = emptyState(), first = createClient(s,{name:'Тестов Иван'}), second = createClient(s,{name:'Тестова Мария'});
  const day = '2026-11-28';
  for (const [client,place] of [[first,'Зал'],[second,'Улица']]) {
    A.saveService(s,{clientId:client.id,kind:'personal',block:'personal',place,currency:'RSD',rate:400000,
      startsOn:'2026-11-01',endsOn:null,day:null,reminder:false});
  }
  const meeting=(id,name,location,date=day)=>({id,title:'Персональная · '+name+' · Сергей',location,
    start:date+'T11:45:00+01:00',end:date+'T12:45:00+01:00'});
  const gym=meeting('gym','Иван Тестов','Mega Gym'), outdoor=meeting('outdoor','Тестова Мария','Парк «Галерея»');
  const linked=meeting('linked','Иван','Mega Gym'), conflict={...meeting('conflict','Иван','Mega Gym'),clientId:second.id};
  s.tasks={one:{clientId:first.id,calendarEvent:{id:linked.id}},two:{clientId:first.id,calendarEvent:{id:conflict.id}}};
  const events=[gym,gym,outdoor,linked,conflict,meeting('only-first-name','Иван','Mega Gym'),
    meeting('wrong-place','Тестов Иван','Калемегдан'),meeting('before-tariff','Тестов Иван','Mega Gym','2026-10-31'),
    {...meeting('conflicting-name','Тестова Мария','Mega Gym'),clientId:first.id},
    {...gym,id:'group',kind:'group'}];
  assert.deepEqual(personalWeekMeetings(s,first.id,events).map(item=>item.event.id),['gym','linked']);
  assert.deepEqual(personalWeekMeetings(s,second.id,events).map(item=>item.event.id),['outdoor']);
  second.aliases=['Иван Тестов'];
  assert.deepEqual(personalWeekMeetings(s,first.id,events).map(item=>item.event.id),['linked']);
});

test('the athlete schedule includes all coaches with the group tariff and respects tariff pauses', () => {
  const state=emptyState(), athlete=createClient(state,{name:'Тестов Иван'}),
    outdoor=createClient(state,{name:'Тестова Мария'}), coach=createClient(state,{name:'Тестов Алексей',role:'Тренер'});
  const base={startsOn:'2026-11-01',endsOn:null,currency:'RSD',rate:400000,reminder:false};
  A.saveService(state,{...base,clientId:athlete.id,kind:'belgrade',block:'belgrade',day:20,place:null,
    pauses:[{from:'2026-11-29',until:null}]});
  A.saveService(state,{...base,clientId:athlete.id,kind:'personal',block:'personal',day:null,place:'Зал'});
  A.saveService(state,{...base,clientId:outdoor.id,kind:'personal',block:'personal',day:null,place:'Улица'});
  const saturday='2026-11-28',sunday='2026-11-29';
  const meeting=(id,coachName,day)=>({id,kind:'group',coachName,location:'Калемегдан',title:'Группа',start:day+'T09:00:00+01:00'});
  const events=[meeting('ours','Сергей',saturday),meeting('other','Алексей',saturday),meeting('paused','Сергей',sunday)];
  assert.deepEqual(athleteScheduleKinds(state,athlete.id,saturday),['group','gym']);
  assert.deepEqual(athleteScheduleKinds(state,outdoor.id,saturday),['outside']);
  assert.deepEqual(athleteScheduleEntries(state,athlete.id,events).map(({event})=>event.id),['ours','other']);
  assert.deepEqual(athleteScheduleEntries(state,outdoor.id,events),[]);
  athlete.coachId=coach.id;
  assert.deepEqual(athleteScheduleEntries(state,athlete.id,events).map(({event})=>event.id),['ours','other']);
  const plan=[{day:saturday,title:'Бег'},{day:saturday,title:'ОФП'},{day:saturday,title:'Индивидуальный план'},{day:sunday,title:'Бег'}];
  const group={sessions:plan.filter(session=>session.title!=='Индивидуальный план')};
  assert.deepEqual(athletePlanSessions(state,athlete.id,plan,group).map(slot=>slot.kind||null),['group','group',null,null]);
});

test('completing a calendar session uses advance once and can record a separate actual payment', () => {
  const s = emptyState();
  const date = localDate();
  const client = createClient(s,{name:'Тестов Владимир'},date);
  const service = A.saveService(s,{clientId:client.id,kind:'personal',block:'personal',place:'Улица',currency:'RSD',rate:400000,
    startsOn:date,endsOn:null,day:null,reminder:false,openingCredit:{date,amount:3200000}});
  const data = {clientId:client.id,serviceId:service.id,place:service.place,amount:service.rate,currency:service.currency,date,
    sessionId:'calendar-session-one',paymentId:'calendar-payment-one'};
  A.recordCalendarSession(s,data);
  assert.deepEqual(A.serviceBalance(s,service.id),{received:0,used:400000,balance:2800000});
  assert.throws(()=>A.recordCalendarSession(s,data),/уже записана/u);
  assert.equal(A.operations(s).length,1);
  const sameDay = {...data,sessionId:'calendar-session-two',paymentId:'calendar-payment-two',received:400000,receivedOn:date};
  const [session,receipt] = A.recordCalendarSession(s,sameDay);
  assert.equal(receipt.sessionId,session.id);
  assert.equal(A.serviceBalance(s,service.id).balance,2800000);
  A.setVoided(s,session.id,true);
  assert.throws(()=>A.recordCalendarSession(s,sameDay),/уже есть оплата/u);
});

test('training expenses remain separate from the advance and preserve repeated purchases', () => {
  const s = emptyState(), date = localDate();
  const client = createClient(s,{name:'Тестовый клиент'},date);
  const service = A.saveService(s,{clientId:client.id,kind:'personal',block:'personal',place:'Зал',currency:'RSD',
    rate:400000,startsOn:date,endsOn:null,day:null,reminder:false,openingCredit:{date,amount:800000}});
  const session = {clientId:client.id,serviceId:service.id,place:service.place,amount:service.rate,currency:service.currency,
    date,sessionId:'calendar-session-one',paymentId:'calendar-payment-one'};
  const water = {note:'Вода',currency:'RSD',amount:10000};
  const costs = {...session,previous:[],expenses:[{...water,note:'Зал',amount:75000},water,water]};
  assert.throws(()=>A.saveTrainingExpenses(s,{...costs,expenses:[water,{...water,amount:0}]}));
  assert.equal(A.trainingDayExpenses(s,client.id,date).length,0);
  A.recordCalendarSession(s,session);
  const saved = A.saveTrainingExpenses(s,costs);
  assert.equal(new Set(saved.map(entry=>entry.id)).size,3);
  assert.ok(saved.every(entry=>entry.sessionId===session.sessionId));
  assert.throws(()=>A.saveTrainingExpenses(s,costs),/изменились/);
  assert.equal(A.serviceBalance(s,service.id).balance,400000);
  assert.deepEqual(A.reimbursementsByClient(s,client.id).outstanding,{RSD:95000});
  assert.deepEqual(A.combinedSummary(s,date.slice(0,7)).receipts,{});
  A.validateAccounting(s);
});

test('taking money first preserves a separate session and prevents a duplicate receipt', () => {
  const s = emptyState(), date = localDate();
  const client = createClient(s,{name:'Тестовый клиент'},date);
  const service = A.saveService(s,{clientId:client.id,kind:'personal',block:'personal',place:'Улица',currency:'RSD',rate:400000,
    startsOn:date,endsOn:null,day:null,reminder:false});
  const entry = {clientId:client.id,serviceId:service.id,place:service.place,amount:service.rate,currency:service.currency,date,
    sessionId:'calendar-session-one',paymentId:'calendar-payment-one'};
  A.recordCalendarSession(s,{...entry,performed:false,received:400000,receivedOn:date});
  assert.deepEqual(A.operations(s).map(item=>item.kind),['payment']);
  assert.throws(()=>A.recordCalendarSession(s,{...entry,received:400000,receivedOn:date}),/уже есть оплата/u);
  A.recordCalendarSession(s,entry);
  assert.deepEqual(A.serviceBalance(s,service.id),{received:400000,used:400000,balance:0});
});

test('schedule review queues only finished and unresolved events from the last seven days',async()=>{
  const state=emptyState();
  const now=Date.parse('2026-12-10T10:00:00Z');
  const item=(id,day,kind='group',end='08:00')=>({day,event:{id,kind,start:day+'T06:00:00Z',end:day+'T'+end+':00Z'}});
  const resolved=item('resolved','2026-12-09');
  state.events.push({type:'coach-group-completion',id:'some-record',calendarRef:resolved.event.id,voided:true});
  const personal=item('unknown-personal','2026-12-09','personal');
  const done=item('done-personal','2026-12-10','personal');
  const missing=item('not-held','2026-12-08','personal');
  for(const {event} of [done,missing]){
    const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(event.id)));
    const id='calendar-session-'+[...bytes].map(b=>b.toString(16).padStart(2,'0')).join('');
    state.events.push({type:'personal-calendar-completed',id,entityId:event.id,start:event.start,end:event.end,
      ...(event===missing.event&&{outcome:'not-held'})});
  }
  const entries=[item('too-old','2026-12-03'),item('ongoing','2026-12-10','group','11:00'),
    resolved,personal,done,missing,item('unmarked','2026-12-10')];
  assert.deepEqual((await calendarReviewEntries(state,entries,now)).map(({event})=>event.id),['unmarked','unknown-personal']);
});

test('club meeting choices remain optional alongside the athlete’s personal workout',()=>{
  const state=emptyState(),athlete=createClient(state,{name:'Тестова Юлия'});
  A.saveService(state,{clientId:athlete.id,kind:'belgrade',block:'belgrade',day:20,place:null,
    currency:'RSD',rate:800000,startsOn:'2026-12-01',endsOn:null,reminder:false});
  const tue='2026-12-22',sat='2026-12-26';
  const personal=[{id:'1',day:tue,title:'Drills (easy mode)',description:'Индивидуальное задание'},
    {id:'2',day:sat,title:'Предсоревновательная',description:'Короткая разминка'},
    {id:'3',day:sat,title:'Weekly report',kind:'weekly-report'}];
  const group={sessions:[{day:tue,title:'Drills'},{day:sat,title:'Long Run'}]};
  const meeting=(id,day,time)=>({id:'calendar:'+id,calendarEventId:id,day,start:day+'T'+time+':00+01:00',title:'Групповая тренировка',kind:'group'});
  const choices=[meeting('k',tue,'07:00'),meeting('s',tue,'09:00'),meeting('sat',sat,'10:00')];
  const assignments=athletePlanSessions(state,athlete.id,personal,group);
  assert.equal(assignments[0].kind,'group');
  assert.equal(assignments[1].kind,undefined);
  const combined=combineAthleteWeek(assignments,choices);
  assert.deepEqual(combined.filter(item=>!availableGroupMeeting(item)).map(item=>item.id),['1','2','3']);
  assert.deepEqual(combined.filter(availableGroupMeeting).map(item=>item.id),choices.map(item=>item.id));
  assert.equal(combined.find(item=>item.id==='2').description,'Короткая разминка');
});

test('the separate group timetable exposes dates, time and place only and links a matching personal workout',()=>{
  const tue='2026-12-22',sat='2026-12-26';
  const meeting=(id,day,start,time,location,extra={})=>({id:'calendar:'+id,calendarEventId:id,kind:'group',day,start:day+'T'+start+':00+01:00',time,location,
    title:'Circle Run',coach:'Тренер',mapUrl:'https://maps.example',description:'Общий протокол',...extra});
  const morning=meeting('k',tue,'07:00','07:00–08:00','Калемегдан');
  const later=meeting('s',tue,'09:00','09:00–10:00','Шумице',{mapUrl:'https://www.google.com/maps/search/?api=1&query=Park%20%C5%A0umice'});
  const saturday=meeting('sat',sat,'10:00','10:00–11:30','Калемегдан');
  const personal={...morning,id:'calendar:p',kind:'gym'};
  const schedule=athleteGroupSchedule([saturday,later,personal,morning]);
  assert.deepEqual(schedule,[{day:tue,time:'07:00–08:00',location:'Калемегдан',cancelled:false},
    {day:tue,time:'09:00–10:00',location:'Шумице',cancelled:false,mapUrl:'https://www.google.com/maps/search/?api=1&query=Park%20%C5%A0umice'},
    {day:sat,time:'10:00–11:30',location:'Калемегдан',cancelled:false}]);
  const drills={id:'1',day:tue,kind:'group',title:'Drills (easy mode)',description:'СБУ, три серии.',trainingPeaks:{duration:'0:40:00'}};
  const racePrep={id:'2',day:sat,title:'Предсоревновательная',description:'Кросс 30 мин'};
  const groupWeek={sessions:[{day:tue,title:drills.title,main:drills.description,duration:'0:40:00'},
    {day:sat,title:'Circle Run',main:'Круговая',duration:'0:45:00'}]};
  assert(canTrainWithGroup(drills,groupWeek,schedule));
  assert(!canTrainWithGroup(racePrep,groupWeek,schedule));
  assert(!canTrainWithGroup({...drills,description:'Иное задание'},groupWeek,schedule));
  assert(!canTrainWithGroup(drills,groupWeek,schedule.map(m=>({...m,cancelled:true}))));
  assert.deepEqual(athleteGroupSchedule([meeting('cancelled',tue,'09:00','09:00–10:00','Шумице',{cancelled:true})]),
    [{day:tue,time:'09:00–10:00',location:'Шумице',cancelled:true}]);
});

test('weekly markers distinguish notes, races and reports from workouts and confirm group availability',()=>{
  const tue='2026-12-22',wed='2026-12-23';
  const drills={day:tue,title:'Drills (easy mode)',kind:'group',description:'СБУ',trainingPeaks:{cardType:'workout',duration:'0:40:00'}};
  const easy={...drills,day:wed,title:'Easy Run',description:'30 минут спокойно.',trainingPeaks:{cardType:'workout',duration:'0:30:00'}};
  const groupWeek={sessions:[{day:tue,title:drills.title,main:drills.description,duration:'0:40:00'},
    {day:wed,title:easy.title,main:'40 минут спокойно.',duration:'0:40:00'}]};
  const schedule=[{day:tue,cancelled:false}];
  assert.deepEqual(athleteWorkoutType(drills,canTrainWithGroup(drills,groupWeek,schedule)),{kind:'group',label:'С группой'});
  assert.deepEqual(athleteWorkoutType(easy,canTrainWithGroup(easy,groupWeek,schedule)),{kind:'workout',label:'Тренировка'});
  assert.deepEqual(athleteWorkoutType({title:'Цель недели — Старт 5 км',kind:'external',trainingPeaks:{cardType:'note'}}),{kind:'note',label:'Цель'});
  assert.deepEqual(athleteWorkoutType({title:'Ušće 5K',kind:'external',trainingPeaks:{cardType:'event'}}),{kind:'race',label:'Старт'});
  assert.deepEqual(athleteWorkoutType({kind:'weekly-report',title:'Weekly report'}),{kind:'weekly-report',label:'Отчёт'});
});

test('planned metric display omits duplicate duration and preserves additional source values',()=>{
  const drills={sport:'Run',cardType:'workout',duration:'0:40:00',startTime:null,details:[],planned:[{name:'Duration',value:'0:40:00',unit:'h:m:s'}]};
  assert.deepEqual(trainingPlanDisplay(drills),{summary:'Бег · 40 мин',rows:[]});
  const racePace={...drills,duration:'0:37:00',planned:[{name:'Duration',value:'0:37:00',unit:'h:m:s'},
    {name:'Distance',value:'6.39',unit:'km'},{name:'Average Pace',value:'05:48',unit:'min/km'},{name:'TSS',value:'78',unit:'TSS'},{name:'IF',value:'1.07',unit:'IF'}]};
  assert.deepEqual(trainingPlanDisplay(racePace),{summary:'Бег · 37 мин',rows:[{name:'Дистанция',value:'6.39',unit:'км'},
    {name:'Средний темп',value:'05:48',unit:'мин/км'},{name:'Нагрузка (TSS)',value:'78',unit:''},{name:'Интенсивность (IF)',value:'1.07',unit:''}]});
  assert.equal(trainingPlanDisplay({...drills,duration:null}).summary,'Бег · 40 мин');
});


test('one included premium session per calendar month is recordable without a separate tariff or charge',()=>{
  const state=emptyState(),customer=createClient(state,{name:'Премиум'}),service=A.saveService(state,{clientId:customer.id,kind:'coaching',block:'online',
    currency:'EUR',rate:15000,day:1,reminder:true,place:null,startsOn:'2026-12-01',endsOn:null});
  const makeEvent=(id,day)=>({id,clientId:customer.id,title:'Персональная · Премиум · Сергей',location:'Зал · Mega Gym Central',
    start:day+'T10:00:00+01:00',end:day+'T11:00:00+01:00',premiumServiceId:service.id});
  const first=makeEvent('a','2026-12-25'),second=makeEvent('b','2026-12-26'),next=makeEvent('c','2027-01-02');
  assert.deepEqual(athleteScheduleKinds(state,customer.id,'2026-12-25'),['gym','outside']);
  assert.deepEqual(personalBillingOptions(state,customer.id,'gym','2026-12-25'),[[service.id,'Включено в Премиум']]);
  assert.equal(personalWeekMeetings(state,customer.id,[first]).length,1);
  const complete=(event,sessionId)=>A.recordPremiumVisit(state,{clientId:customer.id,serviceId:service.id,event,sessionId,place:'Зал'},Date.parse('2027-01-03T12:00:00Z'));
  const result=complete(first,'calendar-session-a');assert.equal(complete(first,'calendar-session-a'),result);
  assert.equal(A.premiumVisits(state,customer.id,'2026-12').length,1);
  assert.deepEqual(personalBillingOptions(state,customer.id,'gym','2026-12-26'),[]);
  assert.throws(()=>complete(second,'calendar-session-b'),/уже использована/u);
  complete(next,'calendar-session-c');
  assert.equal(Object.keys(A.accounting(state).services).length,1);assert.equal(Object.keys(A.accounting(state).operations).length,0);
  const history=A.clientAccountHistory(state,customer.id,'2027-01-03');
  assert.equal(history.filter(item=>item.type==='premium-visit').length,2);
  assert.equal(A.filterClientAccountHistory(state,history,customer.id,'coaching').filter(item=>item.type==='premium-visit').length,2);
  assert.equal(A.filterClientAccountHistory(state,history,customer.id,'personal-gym').length,2);
  A.undoPremiumVisit(state,result.id,result.updatedAt);assert.equal(A.premiumVisits(state,customer.id,'2026-12').length,0);
  complete(second,'calendar-session-b');assert.equal(A.premiumVisits(state,customer.id,'2026-12').length,1);
});
