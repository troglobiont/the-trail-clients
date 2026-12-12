import {CURRENCIES,accounting,activeService,saveOperation} from './accounting.js';
import {localDate,TIMEZONE,validDate} from './model-utils.js';
import {trainingVenues,venueForLocation} from './training-venues.js';

export const GROUP_COMPLETION='coach-group-completion';
export const GROUP_REPORT='coach-group-report';
export const GROUP_STAFFING='coach-group-staffing';
export const COACH_CASH='coach-cash';
export const GROUP_RATE=200000;
export const COACH_REPORT_KINDS={personal:'Персональная тренировка','club-event':'Клубное событие'};
export const CASH_STATUS={pending:'На проверке',returned:'Нужно уточнить',approved:'Подтверждено'};

const key=value=>typeof value==='string'&&/^[-a-zA-Z0-9_]{1,180}$/u.test(value)&&!['__proto__','constructor','prototype'].includes(value);
const amount=value=>Number.isSafeInteger(value)&&value>0&&value<=100000000000;
const timestamp=value=>typeof value==='string'&&Number.isFinite(Date.parse(value));
const note=(value,max=1000)=>typeof value==='string'&&value.length<=max;
const month=value=>typeof value==='string'&&/^\d{4}-(0[1-9]|1[0-2])$/u.test(value);
const staff=(state,id)=>Object.hasOwn(state.clients,id)?state.clients[id]:null;
const trainer=person=>person&&!person.mergedInto&&
  (person.teamAdmin?.role==='Тренер'||person.role==='Тренер'&&person.teamRole!=='Организатор');
export const assignableGroupCoach=person=>Boolean(trainer(person)&&person.teamAdmin?.participation!=='guest');

export const isGroupRecord=entry=>entry?.type===GROUP_COMPLETION||entry?.type===GROUP_REPORT;
export const countsGroupAccrual=entry=>entry.type===GROUP_COMPLETION||entry.type===GROUP_REPORT&&entry.payConfirmed===true;
export const groupCompletion=(state,eventKey,calendarRef)=>
  state.events.find(e=>e.type===GROUP_REPORT&&!e.reportKind&&calendarRef&&e.calendarRef===calendarRef)
  ?? state.events.find(e=>isGroupRecord(e)&&!e.reportKind&&(e.id===eventKey||calendarRef&&e.calendarRef===calendarRef));

export function groupRecords(state){
  const reports=new Set(state.events.filter(e=>e.type===GROUP_REPORT&&e.calendarRef).map(e=>e.calendarRef));
  return state.events.filter(e=>e.type===GROUP_REPORT&&!e.reportKind||e.type===GROUP_COMPLETION&&!reports.has(e.calendarRef));
}
export function attendanceSummary(attendance){
  const named=attendance?.participantIds?.length??0;
  return {count:attendance?.count??(attendance?.trialCount>0?null:named||null),named};
}
export function groupEventReference(event){
  try{ return new URL(event.url).searchParams.get('eid')||event.id; }
  catch{ return event.id; }
}
export function groupStaffing(state,event){
  const ref=groupEventReference(event);
  return ref&&state.events.find(entry=>entry.type===GROUP_STAFFING&&entry.calendarRef===ref);
}
export function groupCancellations(state,from,to){
  return state.events.filter(e=>e.type===GROUP_STAFFING&&e.cancellation?.day>=from&&e.cancellation.day<=to)
    .map(e=>e.cancellation).sort((a,b)=>a.start.localeCompare(b.start));
}
export const coachCash=(state,coachId)=>state.events.filter(e=>e.type===COACH_CASH&&(!coachId||e.clientId===coachId))
  .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||a.id.localeCompare(b.id));

function replaceEvent(state,entry){
  const index=state.events.findIndex(e=>e.id===entry.id);
  if(index<0)state.events.push(entry);
  else state.events[index]=entry;
  return entry;
}

export function updateGroupStaffing(state,eventKey,event,{action,coachId,requesterId,revision},context,now=new Date()){
  const calendarRef=groupEventReference(event);
  if(!key(eventKey)||!calendarRef||!note(calendarRef,1000)||event.kind!=='group'||!timestamp(event.start))
    throw Error('Групповая тренировка не найдена');
  if(Date.parse(event.start)<=now.getTime())throw Error('Тренировка уже началась');
  const previous=groupStaffing(state,event);
  if((previous?.revision??0)!==revision)throw Error('Назначение изменилось. Открой тренировку снова');
  if(previous?.cancellation)throw Error('Тренировка отменена');
  const admin=context.role==='superadmin';
  if(action==='request'){
    if(context.role!=='coach'||!trainer(staff(state,context.coachId)))throw Error('Запрос может отправить тренер');
  }else if(!admin)throw Error('Утвердить назначение может только суперадмин');
  const at=now.toISOString();
  const entry=previous?{...previous,requests:{...previous.requests}}:
    {id:eventKey,type:GROUP_STAFFING,calendarRef,at,revision:0,coachId:null,draftCoachId:null,requests:{}};
  if(action==='decline'){
    if(!Object.hasOwn(entry.requests,requesterId))throw Error('Запрос уже рассмотрен');
    delete entry.requests[requesterId];
  }else{
    if(!key(coachId)||!assignableGroupCoach(staff(state,coachId)))throw Error('Выбери тренера для группового расписания');
    if(action==='draft')entry.draftCoachId=coachId;
    else if(action==='request')entry.requests[context.coachId]={coachId,at};
    else if(action==='approve'){
      const candidate=requesterId?entry.requests[requesterId]?.coachId:entry.draftCoachId;
      if(coachId!==candidate)throw Error('Предложение изменилось');
      entry.coachId=coachId;
      entry.draftCoachId=null;
      entry.requests={};
    }else throw Error('Действие с назначением неизвестно');
  }
  return replaceEvent(state,{...entry,updatedAt:at,revision:entry.revision+1});
}

export function saveGroupCancellation(state,eventKey,event,comment,context,now=new Date()){
  if(context.role!=='superadmin')throw Error('Расписание меняет суперадмин');
  const calendarRef=groupEventReference(event);
  if(!key(eventKey)||!calendarRef||!note(calendarRef)||event.kind!=='group'||!timestamp(event.start)
      ||!note(event.location,180)||!note(comment,300))throw Error('Проверь данные отмены');
  const existing=groupStaffing(state,event);
  if(existing?.cancellation)return existing;
  const at=now.toISOString();
  const entry=existing??{id:eventKey,type:GROUP_STAFFING,calendarRef,at,revision:0,coachId:null,draftCoachId:null,requests:{}};
  const cancellation={day:localDate(new Date(event.start)),start:event.start,location:event.location,comment:comment.trim()};
  return replaceEvent(state,{...entry,cancellation,updatedAt:at,revision:entry.revision+1});
}

function validAttendance(state,value) {
  return value&&Array.isArray(value.participantIds)&&value.participantIds.length<=500
    &&new Set(value.participantIds).size===value.participantIds.length
    &&value.participantIds.every(id=>key(id)&&Boolean(staff(state,id)))
    &&(value.count===null||Number.isInteger(value.count)&&value.count>=value.participantIds.length&&value.count<=500)
    &&(value.trialCount===undefined||Number.isInteger(value.trialCount)&&value.trialCount>=0&&value.trialCount<=(value.count??500))
    &&(value.trialNames===undefined||Array.isArray(value.trialNames)&&value.trialNames.length>0
      &&value.trialNames.length<=value.trialCount
      &&value.trialNames.every(name=>note(name,120)&&name.length>0&&name===name.trim()&&!name.includes(',')))
    &&timestamp(value.start)&&note(value.location,180);
}

export const ATTENDANCE_TIMES={morning:'Утро',day:'День',evening:'Вечер',any:'Любое время'};
const attendanceHour=new Intl.DateTimeFormat('en-GB',{timeZone:TIMEZONE,hour:'2-digit',hourCycle:'h23'});
function attendancePeriod(date) {
  const hour=Number(attendanceHour.format(date));
  return hour<12?'morning':hour<17?'day':'evening';
}
export function isSaturdayTraining(start) {
  const date=new Date(start);
  return Number.isFinite(date.getTime())&&new Date(localDate(date)+'T12:00:00Z').getUTCDay()===6;
}
const venueKey=value=>String(value||'').trim().toLocaleLowerCase('ru').replace(/ё/gu,'е').replace(/[^\p{L}\p{N}]/gu,'');
const preferenceKey=({venueId,time})=>venueId+'/'+time;
function validAttendancePreferences(value,venueIds) {
  return Array.isArray(value)&&value.length<=100&&
    value.every(item=>item&&venueIds.has(item.venueId)&&Object.hasOwn(ATTENDANCE_TIMES,item.time))&&
    new Set(value.map(preferenceKey)).size===value.length;
}

export function saveAttendancePreferences(state,clientId,preferences,expected,{saturday,expectedSaturday}={}) {
  const client=state.clients[clientId],venueIds=new Set(trainingVenues(state).map(venue=>venue.id));
  if(client?.role!=='Клиент'||client.mergedInto||!validAttendancePreferences(preferences,venueIds)||
    saturday!==undefined&&typeof saturday!=='boolean')
    throw Error('Проверь клиента, места и время. Каждое сочетание можно добавить один раз.');
  const current=client.attendancePreferences??[];
  if(expected&&current.map(preferenceKey).join('|')!==expected.map(preferenceKey).join('|')||
    expectedSaturday!==undefined&&Boolean(client.attendanceSaturday)!==expectedSaturday)
    throw Error('Подсказки уже изменились. Открой карточку заново.');
  if(preferences.length)client.attendancePreferences=preferences.map(({venueId,time})=>({venueId,time}));
  else delete client.attendancePreferences;
  if(saturday===true)client.attendanceSaturday=true;
  else if(saturday===false)delete client.attendanceSaturday;
}

export function groupAttendanceSuggestions(state,event,limit=6) {
  const date=new Date(event.start);
  if(!Number.isFinite(date.getTime()))return [];
  const saturday=isSaturdayTraining(event.start);
  const time=attendancePeriod(date),eventRef=groupEventReference(event);
  const place=location=>venueForLocation(state,location)?.id??venueKey(location);
  const venue=place(event.location);
  const active=client=>client?.role==='Клиент'&&client.status==='Активный'&&!client.mergedInto;
  const compare=(a,b)=>a.name.localeCompare(b.name,'ru')||a.id.localeCompare(b.id);
  const assigned=Object.values(state.clients).filter(client=>active(client)&&(saturday
    ? client.attendanceSaturday
    : client.attendancePreferences?.some(item=>item.venueId===venue&&(item.time===time||item.time==='any'))));
  if(!venue)return assigned.sort(compare).slice(0,limit);

  const canceled=new Set(state.events.filter(entry=>entry.type===GROUP_STAFFING&&entry.cancellation).map(entry=>entry.calendarRef));
  const lastVisit=new Map();
  for(const entry of groupRecords(state)){
    const attendance=entry.attendance;
    if(entry.voided||!attendance||eventRef&&entry.calendarRef===eventRef||canceled.has(entry.calendarRef))continue;
    const visit=new Date(attendance.start);
    if(visit>=date||isSaturdayTraining(attendance.start)!==saturday||place(attendance.location)!==venue||
      !saturday&&attendancePeriod(visit)!==time)continue;
    for(const storedId of attendance.participantIds){
      const id=state.clients[storedId]?.mergedInto||storedId;
      if(active(state.clients[id])&&visit.getTime()>(lastVisit.get(id)??-Infinity))lastVisit.set(id,visit.getTime());
    }
  }
  const observed=[...lastVisit.keys()].sort((a,b)=>lastVisit.get(b)-lastVisit.get(a)||
    compare(state.clients[a],state.clients[b])).map(id=>state.clients[id]);
  return [...observed,...assigned.filter(client=>!lastVisit.has(client.id)).sort(compare)].slice(0,limit);
}

export function saveGroupCompletion(state,eventKey,event,coachId,context,voided=false,now=new Date(),attendance){
  const calendarRef=groupEventReference(event),previous=groupCompletion(state,eventKey,calendarRef);
  if(!key(eventKey)||event.kind!=='group'||!timestamp(event.start)||!timestamp(event.end))throw Error('Тренировка не найдена');
  const own= context.role==='coach'&&context.coachId===coachId;
  const attendanceOnly=own&&attendance!==undefined&&previous?.clientId===coachId&&!previous.voided&&!voided;
  if(context.role!=='superadmin'&&(!own||previous&&!attendanceOnly)) {
    if(own&&previous?.clientId===coachId&&!previous.voided&&!voided&&attendance===undefined)return previous;
    throw Error('Отметку может изменить суперадмин');
  }
  if(!trainer(staff(state,coachId)))throw Error('Выбери ответственного тренера');
  const minutes=Math.round((Date.parse(event.end)-Date.parse(event.start))/60000);
  if(minutes<1||minutes>1440||Date.parse(event.end)>now.getTime())throw Error('Отметку можно поставить после занятия');
  if(groupStaffing(state,event)?.cancellation)throw Error('Тренировка отменена в расписании');
  const visit=attendance!==undefined&&!voided?{...attendance,start:event.start,location:String(event.location||'').trim().slice(0,180)}:null;
  if(visit&&(!validAttendance(state,visit)||visit.participantIds.some(id=>!previous?.attendance?.participantIds.includes(id)&&
    (staff(state,id).role!=='Клиент'||staff(state,id).mergedInto))))throw Error('Проверь участников и их количество');
  const at=now.toISOString();
  const next={...previous,id:previous?.id??eventKey,type:previous?.type??GROUP_COMPLETION,calendarRef,clientId:coachId,at:previous?.at??at,updatedAt:at,
    day:localDate(new Date(event.start)),minutes,
    amount:(previous?.clientId===coachId?previous.amount:staff(state,coachId).teamAdmin?.groupRate)??GROUP_RATE,currency:'RSD',
    note:String(event.location||'').trim().slice(0,180),voided};
  if(attendanceOnly){
    return replaceEvent(state,{...previous,updatedAt:at,attendance:visit});
  }
  if(visit)next.attendance=visit;
  if(previous&&['clientId','day','minutes','note','voided'].every(k=>previous[k]===next[k])&&
    JSON.stringify(previous.attendance)===JSON.stringify(next.attendance))return previous;
  return replaceEvent(state,next);
}

function cashValues(state,values,today){
  const {serviceId,date,currency,amount:received,period,note:description}=values;
  const service=accounting(state).services[serviceId],person=state.clients[service?.clientId];
  if(!service||person?.role!=='Клиент'||person.mergedInto||service.oneOff)throw Error('Выбери услугу клиента');
  if(!validDate(date)||date>today||!activeService(service,date)||!CURRENCIES.includes(currency)||!amount(received)||!note(description))
    throw Error('Проверь дату, валюту и сумму получения');
  if(service.kind==='personal'?period!==null:!month(period)||period<service.startsOn.slice(0,7)
    ||service.endsOn&&period>service.endsOn.slice(0,7))throw Error('Проверь месяц оплаты');
  return {payerClientId:service.clientId,serviceId,date,currency,amount:received,period,note:description.trim()};
}

export function submitCoachCash(state,requestId,values,context,now=new Date()){
  const at=now.toISOString(),previous=coachCash(state).find(e=>e.id===requestId);
  if(!key(requestId)||context.role!=='coach'||!trainer(staff(state,context.coachId))||
    previous&&previous.clientId!==context.coachId)throw Error('Наличные отправляет получивший их тренер');
  if(previous?.status==='pending'&&!values.expectedUpdatedAt)return previous;
  if(previous&&(previous.status!=='returned'||values.expectedUpdatedAt!==previous.updatedAt))throw Error('Запись уже изменилась');
  const fields=cashValues(state,values,localDate(now));
  if(previous&&(previous.payerClientId!==fields.payerClientId))
    throw Error('Проверь исходную услугу');
  return replaceEvent(state,{...previous,id:requestId,type:COACH_CASH,clientId:context.coachId,
    at:previous?.at??at,updatedAt:at,status:'pending',...fields,
    history:[...(previous?.history??[]),{at,action:previous?'resubmitted':'submitted',actor:context.coachId,values:fields}]});
}

export function reviewCoachCash(state,requestId,expectedUpdatedAt,decision,values,context,now=new Date()){
  if(context.role!=='superadmin')throw Error('Подтвердить оплату может суперадмин');
  const previous=coachCash(state).find(e=>e.id===requestId);
  if(!previous)throw Error('Запись не найдена');
  if(previous.status==='approved'&&decision==='approved')return previous;
  if(previous.status!=='pending'||previous.updatedAt!==expectedUpdatedAt)throw Error('Запись уже изменилась');
  const at=now.toISOString(),actor=context.actorId||'superadmin';
  if(decision==='returned'){
    const reason=String(values.reason??'').trim();
    if(!reason||!note(reason))throw Error('Укажи, что нужно уточнить');
    return replaceEvent(state,{...previous,status:'returned',reason,updatedAt:at,
      history:[...previous.history,{at,action:'returned',actor,reason}]});
  }
  if(decision!=='approved')throw Error('Выбери решение по оплате');
  const fields=cashValues(state,{...previous,...values},localDate(now));
  if(fields.payerClientId!==previous.payerClientId)throw Error('Выбери услугу того же клиента');
  const service=accounting(state).services[fields.serviceId];
  const credit=fields.currency===service.currency?fields.amount:values.credit;
  if(!amount(credit))throw Error('Укажи зачёт в валюте тарифа');
  const operationId='payment-'+requestId;
  if(accounting(state).operations[operationId])throw Error('Эта оплата уже записана');
  const label=('Наличные · принял '+state.clients[previous.clientId].name).slice(0,300);
  saveOperation(state,{kind:'payment',date:fields.date,currency:fields.currency,amount:fields.amount,payer:'',
    note:[label,fields.note].filter(Boolean).join(' · ').slice(0,300),
    allocations:[{serviceId:fields.serviceId,month:fields.period,part:fields.amount,credit}]},operationId);
  return replaceEvent(state,{...previous,...fields,status:'approved',operationId,updatedAt:at,
    history:[...previous.history,{at,action:'approved',actor,values:fields,credit}]});
}

export function validateCoachAccounting(state){
  const venueIds=new Set(trainingVenues(state).map(venue=>venue.id));
  for(const client of Object.values(state.clients)){
    if(client.attendancePreferences!==undefined&&!validAttendancePreferences(client.attendancePreferences,venueIds))
      throw Error('Некорректные подсказки посещаемости');
    if(client.attendanceSaturday!==undefined&&typeof client.attendanceSaturday!=='boolean')
      throw Error('Некорректная субботняя отметка');
  }
  const seen=new Set(),staffed=new Set();
  for(const e of state.events){
    if(e?.type===GROUP_STAFFING){
      const knownCoach=id=>key(id)&&Boolean(staff(state,id));
      if(!key(e.id)||seen.has(e.id)||!e.calendarRef||!note(e.calendarRef,1000)||staffed.has(e.calendarRef)
        ||!timestamp(e.at)||!timestamp(e.updatedAt)||!Number.isSafeInteger(e.revision)||e.revision<1
        ||e.coachId!==null&&!knownCoach(e.coachId)||e.draftCoachId!==null&&!knownCoach(e.draftCoachId)
        ||e.cancellation!==undefined&&(!validDate(e.cancellation?.day)||!timestamp(e.cancellation.start)
          ||!note(e.cancellation.location,180)||!note(e.cancellation.comment,300))
        ||!e.requests||typeof e.requests!=='object'||Array.isArray(e.requests)
        ||Object.entries(e.requests).some(([id,r])=>!knownCoach(id)||!knownCoach(r?.coachId)||!timestamp(r.at)))
        throw Error('Некорректное назначение группового тренера');
      seen.add(e.id);staffed.add(e.calendarRef);
      continue;
    }
    if(!isGroupRecord(e)&&e?.type!==COACH_CASH)continue;
    if(!key(e.id)||seen.has(e.id)||!state.clients[e.clientId]||!timestamp(e.at)||!timestamp(e.updatedAt))
      throw Error('Некорректная запись учёта тренера');
    seen.add(e.id);
    if(isGroupRecord(e)){
      const report=e.type===GROUP_REPORT;
      const hasDuration=Number.isInteger(e.minutes)&&e.minutes>=1&&e.minutes<=1440;
      const hasCalendarRef=Boolean(e.calendarRef)&&note(e.calendarRef,1000);
      if(!validDate(e.day)||!amount(e.amount)||e.currency!=='RSD'||typeof e.voided!=='boolean'||!note(e.note,180)
        ||!(hasDuration||report&&e.minutes===null)||!(hasCalendarRef||report&&e.calendarRef===null)
        ||e.payConfirmed!==undefined&&(!report||typeof e.payConfirmed!=='boolean'||e.payConfirmed&&(!hasDuration||!hasCalendarRef))
        ||e.reportKind!==undefined&&(!report||!Object.hasOwn(COACH_REPORT_KINDS,e.reportKind)||hasCalendarRef||e.payConfirmed===true)
        ||report&&(!e.source||!note(e.source,180))
        ||e.attendance!==undefined&&!validAttendance(state,e.attendance))
        throw Error('Некорректная отметка о групповой тренировке');
    }else if(!Object.hasOwn(CASH_STATUS,e.status)||!state.clients[e.payerClientId]||
      !key(e.serviceId)||!validDate(e.date)||!CURRENCIES.includes(e.currency)||!amount(e.amount)||!note(e.note)||
      !(e.period===null||month(e.period))||!Array.isArray(e.history)||!e.history.length||
      e.status==='approved'&&(e.operationId!=='payment-'+e.id||accounting(state).operations[e.operationId]?.kind!=='payment'))
      throw Error('Некорректная запись о получении наличных');
  }
}
