import {addDays, id, localDate, TIMEZONE, validDate} from './model-utils.js';
import {linkCalendarTask, normalizeSearch} from './core.js';
import {accounting, activeService, availablePersonalAdvance, clientServices, money, personalVisitSettlements, servicePackage, premiumService, premiumVisits, recordPremiumVisit, PERSONAL_COMPLETION, personalOutcomeSessionId, serviceBalance, tariffLabel} from './accounting.js';
import {saveTrainingExpenses, trainingDayExpenses} from './accounting.js';
import {createCalendarData} from './calendar-data.js';
import {assignedCoach,calendarGroupCoach,coachClientVisible,coachContact,groupCoach,OWNER_COACH,previewCoaches,previewGroupScheduleVisible,previewScheduleVisible} from './role-preview.js';
import {GROUP_REPORT,assignableGroupCoach,attendanceSummary,groupAttendanceSuggestions,groupCompletion,groupEventReference,groupRecords,groupStaffing,isSaturdayTraining,saveGroupCancellation,saveGroupCompletion} from './coach-accounting.js';
import {groupTrainingEditor,createGroupStaffingUI,GROUP_STAFFING_ROUTE} from './group-staffing-ui.js';
import {createScheduleCancellation} from './schedule-cancellation-ui.js';
import {createScheduleTemplateUI,SCHEDULE_BUILDER_ROUTE} from './schedule-template-ui.js';
import {inlineSelect} from './inline-select.js';
import {canonicalTrainingLocation} from './training-venues.js';
import {mapsAnchor} from './training-venues-ui.js';
import {activityCards,activityEdit,activityTypes} from './activity-cards.js';

const clock = new Intl.DateTimeFormat('ru-RU', {timeZone:TIMEZONE, hour:'2-digit', minute:'2-digit'});
const bookingClock = new Intl.DateTimeFormat('sv-SE', {timeZone:TIMEZONE, year:'numeric', month:'2-digit',
  day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23'});
const monthFormat = new Intl.DateTimeFormat('ru-RU', {timeZone:TIMEZONE, month:'long', year:'numeric'});
const hasEnded = event => Date.parse(event.end) <= Date.now();
const historyPageSize = 6;
const sports={0:'Ходьба',1:'Бег',2:'Велосипед',11:'Поход',21:'Плавание',22:'Трейл',24:'Скандинавская ходьба',53:'Беговая дорожка'};
const activityTime=new Intl.DateTimeFormat('ru-RU',{timeZone:TIMEZONE,day:'numeric',month:'long',year:'numeric',
  hour:'2-digit',minute:'2-digit',second:'2-digit'});
export function suuntoSummary(workout){
  const sport=sports[workout.activity]||'Активность №'+workout.activity;
  return activitySummary(workout,'Suunto',sport);
}
export function polarSummary(workout){
  const names={OTHER_OUTDOOR:'Другое на улице',OTHER_INDOOR:'Другое в помещении',
    WALKING:'Ходьба',RUNNING:'Бег',CYCLING:'Велосипед',SWIMMING:'Плавание',HIKING:'Поход'};
  const sport=names[workout.detail]||names[workout.sport]||workout.detail||workout.sport;
  const summary=activitySummary(workout,'Polar',sport);
  if(workout.maxBpm)summary.metrics+=' · Макс. '+workout.maxBpm+' уд/мин';
  return summary;
}
function activitySummary(workout,provider,sport){
  const seconds=Math.round(workout.seconds);
  const duration=seconds<60?seconds+' с':Math.floor(seconds/60)+' мин '+seconds%60+' с';
  const distance=workout.meters==null?null:workout.meters.toLocaleString('ru-RU',{maximumFractionDigits:2})+' м';
  return {title:workout.note?workout.note+' · '+provider+' — '+sport:sport,
    when:activityTime.format(new Date(workout.start)),
    metrics:[duration,distance,workout.bpm&&workout.bpm+' уд/мин'].filter(Boolean).join(' · ')};
}
export {PERSONAL_COMPLETION};

export function personalBookingTiming(day,time,minutes,now=Date.now()) {
  if (!validDate(day)||!/^([01]\d|2[0-3]):[0-5]\d$/u.test(time)||!Number.isInteger(minutes)||minutes<15||minutes>180)
    return null;
  const stamp=day+'T'+time, wall=Date.parse(stamp+'Z');
  const asBelgrade=instant=>bookingClock.format(new Date(instant)).replace(' ','T');
  const estimate=wall+(wall-Date.parse(asBelgrade(wall)+'Z'));
  const candidates=[estimate-3600000,estimate,estimate+3600000].filter(instant=>asBelgrade(instant)===stamp);
  if(candidates.length!==1)return 'clock-change';
  const start=candidates[0];
  return start>now?'future':start+minutes*60000<=now?'ended':'ongoing';
}

const matchesPersonalOutcome=(event,entry)=>entry?.type===PERSONAL_COMPLETION&&entry.entityId===event.id
  &&(!event.clientId||entry.clientId===event.clientId)
  &&Date.parse(entry.start)===Date.parse(event.start)&&Date.parse(entry.end)===Date.parse(event.end);

const confirmedPersonal=(event,entry)=>matchesPersonalOutcome(event,entry)&&!entry.outcome;
const skippedPersonal=(event,entry)=>matchesPersonalOutcome(event,entry)&&entry.outcome==='not-held';

export async function calendarReviewEntries(state,entries,now=Date.now(),{groupFrom}={}) {
  const first=addDays(localDate(new Date(now)),-6);
  const resolved=new Set(groupRecords(state).filter(entry=>entry.calendarRef).map(entry=>entry.calendarRef));
  const cancelled=new Set(Object.values(state.tasks).filter(task=>task.calendarEvent?.cancelled).map(task=>task.calendarEvent.id));
  const operations=accounting(state).operations;
  const personal=new Map(state.events.filter(entry=>entry.type===PERSONAL_COMPLETION).map(entry=>[personalOutcomeSessionId(entry),entry]));
  const results=await Promise.all(entries.filter(({event,day})=>day>=(event.kind==='group'?groupFrom??first:first)
    &&Date.parse(event.end)<=now&&!event.cancelled&&event.status!=='cancelled').map(async item=>{
    const {event}=item;
    if(event.kind==='group')return resolved.has(groupEventReference(event))||resolved.has(event.id)||groupStaffing(state,event)?.cancellation?null:item;
    if(cancelled.has(event.id))return null;
    const {sessionId}=await sessionIds(event.id);
    const entry=personal.get(sessionId),operation=operations[sessionId];
    return operation&&!operation.voided||confirmedPersonal(event,entry)||skippedPersonal(event,entry)?null:item;
  }));
  return results.filter(Boolean).sort((a,b)=>Date.parse(b.event.start)-Date.parse(a.event.start));
}

export function isSchedulingTask(task) {
  return !task.pauseContact && (task.calendarEvent ||
    /согласов|назнач|договор/u.test(task.title.toLowerCase()) && /заняти|трениров/u.test(task.title.toLowerCase()));
}

export function taskCalendarChoices(events, clients, task, tasks) {
  const reserved = new Set(Object.values(tasks).filter(t => t.id !== task.id).map(t => t.calendarEvent?.id));
  return events.filter(event => !reserved.has(event.id) && calendarClient(event,clients)?.id === task.clientId);
}

const calendarName = event => event.title.split('·')[1]?.trim() || event.title;

export function calendarClient(event, clients, linkedId, {allowFirstName=true}={}) {
  if(event.kind==='group')return;
  const available = client => client && !client.mergedInto && (!client.role || client.role === 'Клиент');
  if (linkedId || event.clientId) {
    const direct = clients[linkedId || event.clientId];
    const client = direct?.mergedInto ? clients[direct.mergedInto] : direct;
    return available(client) ? client : undefined;
  }
  const words = name => name.trim().split(/\s+/u).map(normalizeSearch).filter(Boolean);
  const signature = parts => [...parts].sort().join(' ');
  const person = words(calendarName(event)), target = signature(person);
  if (!person.length || person.length===1&&!allowFirstName) return;
  const matches = Object.values(clients).filter(client => available(client) && [client.name,...(client.aliases || [])].some(name => {
    const parts = words(name);
    return person.length > 1 ? signature(parts) === target : parts.includes(person[0]);
  }));
  return matches.length === 1 ? matches[0] : undefined;
}

async function sessionIds(eventId) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(eventId)));
  const key = Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');
  return {sessionId:'calendar-session-'+key,paymentId:'calendar-payment-'+key};
}

export function calendarPlace(location) {
  const name = canonicalTrainingLocation(location).toLowerCase();
  if (/^улица\s*·/u.test(name)) return 'Улица';
  if (/\bgym\b|teretana|(^|\s)зал(\s|$)|fitness|фитнес/u.test(name)) return 'Зал';
  if (/кал[еи]мегдан|kalemegdan|улица|outdoor|\bpark\b|парк|ада циганлия|ada ciganlija/u.test(name)) return 'Улица';
  return null;
}

export const TRAINING_KIND_LABELS = {group:'Группа',gym:'Зал',outside:'Улица'};
const personalKind = place => place==='Зал'?'gym':place==='Улица'?'outside':null;
const calendarKind = event => event.kind==='group'?'group':personalKind(calendarPlace(event.location));

export function personalLocationLabel(location) {
  return canonicalTrainingLocation(location).replace(/^Зал\s*·\s*/iu,'');
}

export function matchesScheduleKind(event, kind) {
  return !kind || calendarKind(event)===kind;
}

export function athleteScheduleKinds(state, clientId, day,{includePremium=true}={}) {
  const client = state.clients[clientId];
  if (client?.role!=='Клиент' || client.mergedInto) return [];
  const kinds = new Set(clientServices(state,clientId).filter(service=>activeService(service,day))
    .map(service=>service.kind==='belgrade'?'group':service.kind==='personal'?personalKind(service.place):null));
  if(includePremium&&premiumService(state,clientId,day)){kinds.add('gym');kinds.add('outside');}
  return Object.keys(TRAINING_KIND_LABELS).filter(kind=>kinds.has(kind));
}

export function personalWeekMeetings(state, clientId, events) {
  const client = state.clients[clientId];
  if (client?.role!=='Клиент' || client.mergedInto) return [];
  const tariffs = clientServices(state,clientId).filter(service=>service.kind==='personal');
  const links = new Map();
  for (const task of Object.values(state.tasks)) {
    if (!task.calendarEvent?.id || task.calendarEvent.cancelled) continue;
    const eventId = task.calendarEvent.id;
    if (!links.has(eventId)) links.set(eventId,[]);
    links.get(eventId).push(task.clientId);
  }
  return [...new Map(events.map(event=>[event.id,event])).values()]
    .filter(event=>event.kind!=='group')
    .sort((a,b)=>Date.parse(a.start)-Date.parse(b.start))
    .flatMap(event=>{
      const day = localDate(new Date(event.start)), place = calendarPlace(event.location);
      if (!place || (event.premiumServiceId?!premiumService(state,clientId,day,event.premiumServiceId):
        !tariffs.some(tariff=>tariff.place===place&&activeService(tariff,day)))) return [];
      const ids = [...(links.get(event.id) || [])];
      if (event.clientId) ids.push(event.clientId);
      const named = calendarClient({...event,clientId:null},state.clients,undefined,{allowFirstName:false});
      const matches = ids.length ? (!named || named.id===clientId)
        && ids.every(id=>id&&calendarClient(event,state.clients,id)?.id===clientId) : named?.id===clientId;
      return matches ? [{event,day,place}] : [];
    });
}

export function personalBillingOptions(state,clientId,kind,date,eventId=null){
  if(!clientId||!validDate(date)||!['gym','outside'].includes(kind))return [];
  const paid=athleteScheduleKinds(state,clientId,date,{includePremium:false}).includes(kind);
  const premium=premiumService(state,clientId,date);
  const used=premiumVisits(state,clientId,date.slice(0,7)).some(entry=>entry.entityId!==eventId);
  return [...(paid?[['paid','Персональный тариф']]:[]),...(premium&&!used?[[premium.id,'Включено в Премиум']]:[])];
}

const rosterCoach=(state,event)=>calendarGroupCoach({...event,coachName:event.rosterCoachName||event.coachName},state);
const groupEligible=(tariff,day)=>tariff.kind==='belgrade'&&activeService(tariff,day);

export function cancellationRecipients(state,event,selectedId) {
  if(event.kind==='group'){
    const coach=rosterCoach(state,event);
    const day=localDate(new Date(event.start));
    if(!coach)return [];
    return [...new Set(Object.values(accounting(state).services).filter(tariff=>groupEligible(tariff,day)).map(tariff=>tariff.clientId))]
      .map(id=>state.clients[id]).filter(client=>client?.role==='Клиент'&&!client.mergedInto&&client.status==='Активный'
        &&assignedCoach(state,client)===coach)
      .sort((a,b)=>a.name.localeCompare(b.name,'ru'));
  }
  const manual=selectedId&&calendarClient(event,state.clients,selectedId);
  if(manual)return [manual];
  const named=calendarClient({...event,clientId:null},state.clients,undefined,{allowFirstName:false});
  const ids=[event.clientId,...Object.values(state.tasks).filter(task=>task.calendarEvent?.id===event.id).map(task=>task.clientId)].filter(Boolean);
  const linked=ids.map(id=>calendarClient(event,state.clients,id));
  const client=linked[0]||named;
  return client&&linked.every(item=>item?.id===client.id)&&(!named||named.id===client.id)?[client]:[];
}

export function athleteScheduleEntries(state, clientId, events) {
  const client = state.clients[clientId];
  if (client?.role!=='Клиент' || client.mergedInto) return [];
  const groupTariffs = clientServices(state,clientId).filter(service=>service.kind==='belgrade');
  const own = new Map(personalWeekMeetings(state,clientId,events).map(entry=>[entry.event.id,entry]));
  return events.flatMap(event=>{
    if (event.kind!=='group') {
      const meeting = own.get(event.id);
      return meeting ? [{event,client,day:meeting.day}] : [];
    }
    const day = localDate(new Date(event.start));
    return groupTariffs.some(tariff=>groupEligible(tariff,day)) ? [{event,day}] : [];
  });
}

export const CALENDAR_ARCHIVE_ROUTE = '#todo/schedule/past';
export const CALENDAR_REVIEW_ROUTE = '#todo/schedule/review';
export const CALENDAR_TODAY_ROUTE = '#todo/schedule/today';
export const CALENDAR_ARCHIVE_SECTION = 'calendar-past';
export const CALENDAR_UPCOMING_SECTION = 'calendar-upcoming';
export const CALENDAR_REVIEW_SECTION = 'calendar-review';

export function calendarTodayEvents(state,events,day=localDate()){
  const cancelled=new Set(Object.values(state.tasks).filter(task=>task.calendarEvent?.cancelled).map(task=>task.calendarEvent.id));
  const today=events.filter(event=>localDate(new Date(event.start))===day&&!event.cancelled&&event.status!=='cancelled'
    &&!cancelled.has(event.id)&&!(event.kind==='group'&&groupStaffing(state,event)?.cancellation));
  return [...new Map(today.map(event=>[event.id,event])).values()].sort((a,b)=>Date.parse(a.start)-Date.parse(b.start));
}

export function createCalendarUI({state, service, readCalendar, readSuunto, readPolar, editActivity, writeCalendar, saveCalendar, roleContext=()=>({role:'superadmin'}), el, append, button, row, field, input, select, text, section, modal, commit, formatDate,
    navigate, openClient, message, searchClients, scheduledSession, trainingExpenses, addScheduledTariff, groupProtocol, venues, canNotifyTelegram, telegramConnectionForSend, sendCancellationOperation}) {
  const dataSource = createCalendarData({read:readCalendar,saved:()=>state().settings.calendarCache,save:saveCalendar});
  const selectedClients = new Map();
  const aligning = new Set();
  let archiveView,staffingWeek,lastRetroBooking,activeSchedule;
  const load = dataSource.load;
  const timeRange = event => clock.format(new Date(event.start)) + '–' + clock.format(new Date(event.end));
  const cancelTraining=createScheduleCancellation({state,canNotifyTelegram,connectionForSend:telegramConnectionForSend,sendOperation:sendCancellationOperation,
    roleContext,el,append,text,button,field,input,modal,formatDate,timeRange,message,
    recipientsFor:event=>cancellationRecipients(state(),event,selectedClients.get(event.id))});
  async function athleteMeetings(clientId, weekStart) {
    const services=clientServices(state(),clientId);
    if (!services.some(service=>(['personal','belgrade'].includes(service.kind)||servicePackage(service)==='coaching')&&
        Array.from({length:7},(_,i)=>addDays(weekStart,i)).some(day=>activeService(service,day)))) return {sessions:[]};
    const data = await dataSource.loadWeek(weekStart);
    const sessions = athleteScheduleEntries(state(),clientId,data.events).map(({event,day})=>{
      const kind=calendarKind(event);
      return {id:'calendar:'+event.id,calendarEventId:event.id,day,kind,start:event.start,
        title:kind==='group'?'Групповая тренировка':'Персональная · '+TRAINING_KIND_LABELS[kind],
        subtitle:[timeRange(event),canonicalTrainingLocation(event.location),event.premiumServiceId?'Включено в Премиум':null].filter(Boolean).join(' · '),time:timeRange(event),location:canonicalTrainingLocation(event.location),mapUrl:venues.mapUrl(event.location),
        ...(event.cancelled||event.status==='cancelled'||kind==='group'&&groupStaffing(state(),event)?.cancellation||
          Object.values(state().tasks).some(task=>task.calendarEvent?.id===event.id&&task.calendarEvent.cancelled)?{cancelled:true}:{})};
    });
    return {sessions, saved:data.mode==='saved'};
  }
  const eventLink = (event, label) => {
    if (!/^https:\/\/calendar\.google\.com\/calendar\/event\?eid=[A-Za-z0-9_-]+$/u.test(event.url||'')) return null;
    const link = el('a', label, 'calendar-link');
    link.href = event.url; link.target = '_blank'; link.rel = 'noopener noreferrer';
    return link;
  };
  const modeHint = data => data.mode === 'saved'
    ? 'Сохранено на устройстве · '+formatDate(data.asOf,true)+'. '+
      (data.coversToday ? 'Проверь обновления при появлении связи.' : 'Сохранённый период закончился. Нужно обновить расписание.')
    : data.mode === 'snapshot'
    ? 'Снимок календаря · '+formatDate(data.asOf)+'. Автообновление пока не подключено.'
    : data.mode === 'not-connected' ? 'Google Календарь ещё не подключён.' : '';

  function resolveClient(event, clientId) {
    const s = state();
    const task = Object.values(s.tasks).find(item=>item.calendarEvent?.id===event.id);
    return calendarClient(event,s.clients,clientId || selectedClients.get(event.id) || event.clientId || task?.clientId);
  }
  async function accountingSchedule(month) {
    const data=await dataSource.loadMonth(month);
    const s=state(),{operations}=accounting(s);
    const outcomes=new Map(s.events.filter(entry=>entry.type===PERSONAL_COMPLETION).map(entry=>[entry.entityId,entry]));
    const cancelled=Object.values(s.tasks).filter(task=>task.calendarEvent?.cancelled&&task.calendarEvent.start)
      .map(task=>({...task.calendarEvent,clientId:task.clientId,title:'Персональная',kind:'personal'}));
    for (const outcome of outcomes.values()) {
      if (outcome.scheduleCancelled&&outcome.outcome==='not-held') cancelled.push({id:outcome.entityId,
        title:'Персональная',start:outcome.start,end:outcome.end,clientId:outcome.clientId,location:outcome.location,cancelled:true});
    }
    const events=new Map([...cancelled,...data.events].map(event=>[event.id,event]));
    const sessions=await Promise.all([...events.values()].filter(event=>event.kind!=='group').map(async event=>{
      const date=localDate(new Date(event.start));
      if(!date.startsWith(month+'-'))return null;
      const {sessionId}=await sessionIds(event.id);
      const operation=operations[sessionId];
      const recorded=operation&&!operation.voided?operation:null;
      const client=cancellationRecipients(s,event,selectedClients.get(event.id))[0];
      const absent=event.cancelled||event.status==='cancelled'||skippedPersonal(event,outcomes.get(event.id));
      return {key:sessionId,date,start:event.start,clientId:client?.id,place:calendarPlace(event.location),recorded,
        premiumServiceId:event.premiumServiceId||outcomes.get(event.id)?.includedServiceId,
        ended:hasEnded(event),cancelled:Boolean(absent&&!recorded)};
    }));
    return {sessions:sessions.filter(Boolean),live:data.mode==='live',asOf:data.asOf};
  }
  const template = createScheduleTemplateUI({
    state,isAdmin:()=>roleContext().role==='superadmin',el,append,button,row,field,input,text,modal,commit,formatDate,navigate,venues,
    readCalendar,writeCalendar,ownerCoachId:OWNER_COACH,clients:()=>searchClients(''),
    coaches:()=>previewCoaches(state()).flatMap(([key,label])=>{
      const coach=coachContact(state(),key);
      return assignableGroupCoach(coach)||key===OWNER_COACH&&!coach?[[key,coach?.name??label]]:[];
    }),
    calendarEntry:event=>{
      const s=state(), kind=calendarKind(event);
      if(kind==='group'){
        const staffing=groupStaffing(s,event);
        const coachId=groupCoach(event,s);
        return {event:staffing?.cancellation?{...event,cancelled:true}:event,kind,coachId};
      }
      const client=cancellationRecipients(s,event)[0];
      return {event,kind,clientId:client?.id,coachId:OWNER_COACH};
    },
    eligible:(clientId,kind,day)=>athleteScheduleKinds(state(),clientId,day,{includePremium:false}).includes(kind),
    timing:personalBookingTiming,refreshSchedule:()=>dataSource.invalidate()
  });
  function visible(event,client,context){
    if(event.kind==='group')return previewGroupScheduleVisible(event,state(),context);
    if(context.role==='coach'){
      const access=coachContact(state(),context.coachId)?.teamAdmin?.clientAccess;
      if(access==='group'||['assigned','groupAndAssigned'].includes(access)&&!coachClientVisible(state(),client,context))return false;
    }
    return previewScheduleVisible(event,client,Object.values(state().tasks).find(task=>task.calendarEvent?.id===event.id),context);
  }
  function scheduleEntries(events, kind, context) {
    const candidates = events.filter(event=>matchesScheduleKind(event,kind));
    if (context.role==='athlete') return athleteScheduleEntries(state(),context.athleteId,candidates);
    return candidates.map(event=>({event,client:resolveClient(event),day:localDate(new Date(event.start))}))
      .filter(({event,client})=>visible(event,client,context));
  }

  async function align(event, client) {
    if (!client || !event.canAlign || aligning.has(event.id)) return;
    const title = 'Персональная · '+client.name+' · Сергей';
    if (event.title===title && event.clientId===client.id) return;
    aligning.add(event.id);
    try {
      const response = await writeCalendar({action:'align-personal',eventId:event.id,clientId:client.id,clientName:client.name,expectedTitle:event.title});
      if (response.status==='changed' || response.status==='unchanged') {
        event.title = title;
        event.clientId = client.id;
      }
    } finally {
      aligning.delete(event.id);
    }
  }

  const canReview=(context)=>context.role==='coach'||context.role==='superadmin';
  async function reviewEntries(data,kind,context,month) {
    const groupFrom=month?month+'-01':addDays(localDate().slice(0,7)+'-01',-1).slice(0,7)+'-01';
    const previous=dataSource.loadHistory(groupFrom.slice(0,7));
    const archived=month?await previous:await previous.catch(()=>null);
    const source=month?archived.events:[...(archived?.events??[]),...(data?.events??[])];
    const events=[...new Map(source.map(event=>[event.id,event])).values()];
    const entries=scheduleEntries(events,kind,context)
      .filter(({event})=>event.kind==='group'||!month&&context.role==='superadmin');
    return calendarReviewEntries(state(),entries,Date.now(),{groupFrom});
  }

  function watchReview(node,context,kind,draw,{month,onError}={}) {
    let timer,version=0;
    const refresh=async data=>{
      clearTimeout(timer);
      const run=++version;
      try{
        const entries=await reviewEntries(data,kind,context,month);
        if(run!==version||!node.isConnected)return;
        draw(entries);
      }catch(error){
        if(run===version&&node.isConnected)onError?.(error);
        return;
      }
      const now=Date.now();
      const next=(data?.events??[]).reduce((end,event)=>{
        const time=Date.parse(event.end);
        return time>now?Math.min(end,time):end;
      },Infinity);
      if(Number.isFinite(next))timer=setTimeout(()=>{if(node.isConnected)void refresh(data).catch(()=>{});},
        Math.max(250,Math.min(next-now+100,60000)));
    };
    return data=>void refresh(data).catch(()=>{});
  }

  function reviewNotice(open) {
    const context=roleContext(),notice=el('div',null,'calendar-review-notice');
    notice.hidden=true;
    if(!canReview(context))return notice;
    const draw=watchReview(notice,context,null,entries=>{
      notice.hidden=!entries.length;
      notice.replaceChildren(...(entries.length?
        [button('Тренировки без отметки · '+entries.length,open,'panel calendar-review-link')]:[]));
    });
    void load().then(draw).catch(()=>{});
    return notice;
  }

  function todayNotice(open){
    const context=roleContext(),notice=el('div',null,'calendar-today-notice');
    notice.hidden=true;
    const display=data=>{
      if(!data)return;
      const entries=scheduleEntries(calendarTodayEvents(state(),data.events),null,context);
      notice.hidden=!entries.length;
      const link=button('Тренировки сегодня · '+entries.length,open,'panel calendar-today-link');
      if(data.mode==='saved')link.title=modeHint(data);
      notice.replaceChildren(link);
    };
    display(dataSource.snapshot());
    void load().then(data=>{if(notice.isConnected)display(data);}).catch(()=>{});
    return notice;
  }

  function todaySchedule(openSchedule){
    const context=roleContext();
    const status=text('Загружаю расписание…'),list=el('div',null,'stack');
    status.setAttribute('role','status');
    const display=data=>{
      const entries=scheduleEntries(calendarTodayEvents(state(),data.events),null,context);
      status.textContent=modeHint(data);
      list.replaceChildren(entries.length?calendarEntries(entries,false,CALENDAR_TODAY_ROUTE):
        text(data.mode==='saved'&&!data.coversToday?'Сохранённое расписание не охватывает сегодня.':'На сегодня тренировок нет.'));
    };
    const page=append(el('section',null,'stack'),append(el('div',null,'page-title calendar-heading'),
      el('h2','Тренировки сегодня'),button('Всё расписание',openSchedule,'subtle')),status,list);
    const snapshot=dataSource.snapshot();
    if(snapshot)display(snapshot);
    void load().then(data=>{if(page.isConnected)display(data);}).catch(error=>{status.textContent=error.message;});
    return page;
  }

  function reviewPanel(context,kind,month){
    const reviewList=el('div',null,'stack');
    const current=localDate().slice(0,7),previous=addDays(current+'-01',-1).slice(0,7);
    const months=[...new Set([current,previous,...(month?[month]:[])])];
    const options=months.map(period=>{
      const label=monthFormat.format(new Date(period+'-15T12:00:00Z')).replace(/\s*г\.$/u,'');
      return [period,label[0].toUpperCase()+label.slice(1)];
    });
    const picker=inlineSelect(reviewList.ownerDocument,[['','Недавние'],...options],month||'','Период проверки');
    picker.field.classList.add('calendar-review-period');
    picker.element.addEventListener('change',()=>navigate(picker.value?CALENDAR_REVIEW_ROUTE+'/'+picker.value:'#todo/schedule'));
    const scope=month?'Групповые тренировки за выбранный месяц.':
      'С начала прошлого месяца. Чтобы проверить групповые за конкретный месяц, выбери его в списке.';
    const review=section('Тренировки без отметки',CALENDAR_REVIEW_SECTION,[
      picker.field,text(scope),reviewList]);
    reviewList.append(text('Загружаю отметки…'));
    review.classList.add('calendar-history','calendar-review');
    const draw=watchReview(review,context,kind,entries=>{
      review.firstElementChild.textContent='Тренировки без отметки'+(entries.length?' · '+entries.length:'');
      reviewList.replaceChildren(...(entries.length?[
        text('Открой тренировку и отметь, состоялась ли она.'),
        calendarEntries(entries,true,undefined,month?CALENDAR_REVIEW_ROUTE:undefined)
      ]:[text('В этом периоде тренировок без отметки нет.')]));
    },{month,onError:error=>reviewList.replaceChildren(text(error.message))});
    return {node:review,draw};
  }

  function activityPanel(){
    const body=el('div',null,'stack');
    const panel=section('Мои тренировки','schedule-activities',[body]);
    panel.hidden=true;
    let version=0;
    function cardNode(entry){
      const {polar,suunto}=entry;
      const first=polar&&polarSummary(polar);
      const second=suunto&&suuntoSummary(suunto);
      const original=second?.title||first.title;
      const type=polar?.displayType||suunto?.displayType;
      const title=type||original;
      const details=el('div',null,'stack');
      for(const [provider,summary] of [['Polar',first],['Suunto',second]]){
        if(!summary)continue;
        const label=summary.title===original?provider:provider+' · '+summary.title;
        details.append(text(label+' · '+summary.when+' · '+summary.metrics,'muted small'));
      }
      const edit=()=>modal('Изменить тренировку',form=>{
        const choice=select([['','Как в источнике · '+original],...activityTypes],type||'');
        const remove=()=>modal('Удалить из расписания?',confirmForm=>{
          append(confirmForm,el('strong',title),details.cloneNode(true),
            text('Запись останется в приложении источника. В расписании она больше не появится.'));
          return ()=>editActivity(activityEdit(entry,null,true));
        },{saveLabel:'Удалить',saveClass:'danger',onSaved:refresh});
        append(form,details.cloneNode(true),field('Тип тренировки',choice),button('Удалить из расписания',remove,'subtle danger'));
        return ()=>editActivity(activityEdit(entry,choice.value));
      },{onSaved:refresh});
      return append(el('div',null,'stack'),row(el('strong',title),editActivity&&button('Изменить',edit,'subtle')),details);
    }
    async function refresh(){
      const current=++version;
      const [polar,suunto]=await Promise.allSettled([readPolar?.(),readSuunto?.()]);
      if(current!==version||roleContext().role!=='superadmin')return;
      const data=polar.value;
      const issues=[];
      if(polar.status==='rejected')issues.push('Не удалось загрузить тренировки Polar.');
      if(suunto.status==='rejected')issues.push('Не удалось загрузить тренировки Suunto.');
      if(data?.issue)issues.push({
          polar_reauthorization_required:'Подключите Polar заново.',
          polar_consent_required:'Проверьте разрешения в Polar Flow.',
          polar_not_connected:'Подключите Polar Flow.'
        }[data.issue]||'Синхронизация Polar прервана. Повторим автоматически.');
      const cards=activityCards(data?.workouts||[],suunto.value||[]);
      panel.hidden=!cards.length&&!issues.length;
      panel.querySelector('summary').textContent='Мои тренировки · '+cards.length;
      const show=count=>{
        body.replaceChildren(...issues.map(message=>text(message)),...cards.slice(0,count).map(cardNode));
        if(count<cards.length)body.append(button('+ Ещё',()=>show(count+historyPageSize),'subtle'));
      };
      show(historyPageSize);
    }
    return {panel,refresh};
  }
  function schedule(kind,{reviewMonth}={}) {
    const context=roleContext();
    const review=canReview(context)&&reviewPanel(context,kind,reviewMonth);
    if(reviewMonth&&review){
      queueMicrotask(()=>review.draw(null));
      return append(el('section',null,'stack'),button('← К расписанию',()=>navigate('#todo/schedule'),'back subtle'),review.node);
    }
    const list = el('div', null, 'stack'), status = text('','muted small calendar-load-status'), box = el('section', null, 'stack');
    const archive = pastSchedule(kind,context);
    const showFacts=!kind&&context.role==='superadmin';
    const facts=showFacts&&(readSuunto||readPolar)&&activityPanel();
    const upcomingSection = section('Ближайшие тренировки',CALENDAR_UPCOMING_SECTION,[list]);
    status.setAttribute('role', 'status');
    const display = async data => {
        const upcoming = scheduleEntries(data.events.filter(event=>!hasEnded(event)),kind,context);
        status.textContent = modeHint(data);
        archive.display(data);
        if(review)review.draw(data);
        list.replaceChildren();
        const empty = {group:'групповых тренировок',gym:'тренировок в зале',outside:'тренировок на улице'};
        append(list,upcoming.length ? calendarEntries(upcoming) :
          data.mode === 'live' && text('На ближайшие 30 дней '+(empty[kind] || 'тренировок')+' нет.'));
        for (const {event,client} of context.role==='superadmin'&&data.mode==='live' ? upcoming : []) {
          if (!list.isConnected) break;
          try { await align(event,client); }
          catch { break; } // Name alignment on the Mac must not hide a working cloud schedule.
        }
    };
    let refreshing;
    const update=force=>refreshing??=(async()=>{
      if(facts)void facts.refresh();
      const snapshot=dataSource.snapshot();
      if(snapshot&&!list.children.length)await display(snapshot);
      status.textContent=snapshot?modeHint(snapshot)+' Обновляю…':'Загружаю расписание…';
      try{await display(await load(force));}
      catch(error){status.textContent=error.message;}
    })().finally(()=>{refreshing=null;});
    const staffing=(!kind||kind==='group')&&['coach','superadmin'].includes(context.role)
      && button('Расписание групповых',()=>{staffingWeek=null;navigate(GROUP_STAFFING_ROUTE);},'subtle');
    const refresh=()=>{if(box.isConnected)return update(true);};
    activeSchedule={box,refresh};
    function personalSaved(event){
      if(!hasEnded(event)){void refresh();return;}
      lastRetroBooking=event;
      archive.fold.open=true;
      const month=localDate(new Date(event.start)).slice(0,7);
      const loadedMonth=archiveView?.months.get(month);
      if(loadedMonth)loadedMonth.events=[...loadedMonth.events.filter(item=>item.id!==event.id),event];
      navigate(CALENDAR_ARCHIVE_ROUTE+'/'+month+'/'+encodeURIComponent(event.id));
    }
    const newTraining=context.role==='superadmin'&&button('Добавить',()=>{
      modal('Добавить тренировку',form=>{
        append(form,append(el('div',null,'stack'),
          button('Персональная',()=>bookPersonal(['gym','outside'].includes(kind)?kind:undefined,personalSaved),'subtle'),
          button('Групповая',()=>bookGroup(refresh),'subtle')));
      },{saveLabel:null,cancelLabel:'Назад'});
    },'primary');
    const pull=append(el('div',null,'calendar-pull-status'),el('span',null,'calendar-pull-spinner'),el('span','Обновляю расписание…'));
    pull.hidden=true;
    pull.setAttribute('role','status');
    let origin,gesture;
    box.addEventListener('touchstart',event=>{
      origin=event.touches.length===1&&window.scrollY<=1&&!event.target.closest('input, select, textarea')?event.touches[0]:null;
      gesture=false;
    },{passive:true});
    box.addEventListener('touchmove',event=>{
      if(!origin||event.touches.length!==1){origin=null;gesture=false;return;}
      const point=event.touches[0],dy=point.clientY-origin.clientY;
      gesture=window.scrollY<=1&&dy>=70&&dy>Math.abs(point.clientX-origin.clientX)*1.5;
    },{passive:true});
    box.addEventListener('touchcancel',()=>{origin=null;gesture=false;},{passive:true});
    box.addEventListener('touchend',async()=>{
      if(!gesture||!origin||!pull.hidden)return;
      origin=null;gesture=false;pull.hidden=false;
      try{await refresh();}finally{pull.hidden=true;}
    },{passive:true});
    append(box,append(el('div',null,'page-title calendar-heading'),el('h2','Тренировки'),newTraining),
      (context.role==='superadmin'||staffing)&&row(context.role==='superadmin'&&
        button('Собрать неделю',()=>navigate(SCHEDULE_BUILDER_ROUTE),'subtle'),staffing),
      pull,status,append(el('div'),review&&review.node,facts&&facts.panel,archive.fold,upcomingSection));
    void update(false);
    return box;
  }

  function bookGroup(refresh){
    const bookingId=id('group-booking');
    let saved;
    modal('Групповая тренировка',(form,enable)=>{
      const choices=previewCoaches(state()).flatMap(([key,label])=>{
        const coach=coachContact(state(),key);
        return assignableGroupCoach(coach)?[[coach.id,label]]:[];
      });
      const coach=inlineSelect(form.ownerDocument,[['','Выбери тренера'],...choices],'','Тренер');
      const day=input('date',localDate()),time=input('time'),minutes=input('number','60');
      minutes.min=15;minutes.max=180;
      let busy=false;
      const update=()=>{
        let validPlace;
        try{validPlace=place.read().location;}catch{}
        enable(!busy&&Boolean(validPlace)&&assignableGroupCoach(state().clients[coach.value])&&
          personalBookingTiming(day.value,time.value,Number(minutes.value))==='future');
      };
      const place=venues.picker({kind:'outside',required:true,onChange:update});
      append(form,field('Дата',day),field('Время Белграда',time),field('Длительность, мин',minutes),place.element,coach.field);
      for(const control of [day,time,minutes])control.addEventListener('input',update);
      coach.element.addEventListener('change',update);
      update();
      return async()=>{
        const trainer=state().clients[coach.value];
        const slot={day:day.value,time:time.value,minutes:Number(minutes.value)};
        if(roleContext().role!=='superadmin'||!assignableGroupCoach(trainer)||
            personalBookingTiming(slot.day,slot.time,slot.minutes)!=='future')
          throw Error('Выбери тренера и время в будущем.');
        busy=true;update();
        try{
          const location=await place.confirm();
          saved=await writeCalendar({action:'book-group',bookingId,...slot,location,coachName:trainer.name});
          if(saved?.event?.kind!=='group')throw Error('Календарь не подтвердил встречу. Можно повторить.');
        }finally{busy=false;update();dataSource.invalidate();}
      };
    },{saveLabel:'Добавить в расписание',onSaved:()=>{
      void refresh();
      message(saved.status==='existing'?'Тренировка уже в расписании':'Групповая тренировка добавлена');
    }});
  }

  const groupEditor=groupTrainingEditor({state,context:roleContext,field,input,row,modal,button,venues,timeRange,
    writeCalendar:async action=>{
      try{return await writeCalendar(action);}
      finally{dataSource.invalidate();}
    },commit,eventKey:staffingKey,message});

  function groupSchedule(){
    return createGroupStaffingUI({state,context:roleContext,el,append,text,button,row,field,input,modal,section,formatDate,timeRange,
      navigate,commit,message,loadWeek:dataSource.loadWeek,initialWeek:staffingWeek,onWeekChange:day=>{staffingWeek=day;},
      writeCalendar:async action=>{
        try{return await writeCalendar(action);}
        finally{dataSource.invalidate();}
      },
      eventKey:staffingKey,cancelTraining:cancelGroup,venues});
  }

  function pastSchedule(kind, context) {
    const month = localDate().slice(0,7);
    const key = [month,kind,context.role,context.coachId,context.athleteId].join('|');
    if (archiveView?.key!==key) archiveView = {key,limit:historyPageSize,months:new Map()};
    const view = archiveView;
    const status = text('','muted small calendar-history-status'), list = el('div',null,'stack');
    status.setAttribute('role','status');
    let current, entries = [], rendering = 0;
    const more = button('Показать ещё',async()=>{
      const shown = Math.min(entries.length,view.limit);
      if (shown===entries.length) {
        const oldest = [...view.months.keys()].at(-1) || month;
        const previous = addDays(oldest+'-01',-1).slice(0,7);
        status.textContent = 'Загружаю более ранние тренировки…';
        try {
          const data = await dataSource.loadHistory(previous);
          view.months.set(previous,data);
          const found = scheduleEntries(data.events.filter(hasEnded),kind,context).length;
          const period = monthFormat.format(new Date(previous+'-15T12:00:00Z'));
          status.textContent = found ? '' : 'Нет тренировок за '+period;
          if (data.mode==='saved') status.textContent = [status.textContent,'Показаны сохранённые данные.'].filter(Boolean).join(' ');
        } catch(error) {
          status.textContent = error.message;
          return;
        }
      } else status.textContent = '';
      view.limit = shown+historyPageSize;
      await draw();
    },'subtle');
    more.hidden = true;
    const fold = section('Прошлые тренировки',CALENDAR_ARCHIVE_SECTION,[list,status,more]);
    fold.classList.add('calendar-history');
    async function draw() {
      if (!fold.open || !current) return;
      const run = ++rendering;
      const past = [...view.months.values()].flatMap(data=>data.events);
      past.push(...current.events.filter(event=>localDate(new Date(event.start)).startsWith(month+'-')));
      const newestFirst = [...new Map(past.filter(hasEnded).map(event=>[event.id,event])).values()]
        .sort((a,b)=>Date.parse(b.start)-Date.parse(a.start));
      entries = scheduleEntries(newestFirst,kind,context);
      const visibleEntries = entries.slice(0,view.limit);
      const operations = accounting(state()).operations;
      const confirmations = new Map(state().events.filter(entry=>entry.type===PERSONAL_COMPLETION).map(entry=>[personalOutcomeSessionId(entry),entry]));
      await Promise.all(visibleEntries.filter(item=>item.event.kind!=='group').map(async item=>{
        const {sessionId} = await sessionIds(item.event.id);
        const operation = operations[sessionId];
        item.recorded = Boolean(operation && !operation.voided);
        const entry=confirmations.get(sessionId);
        item.confirmed=confirmedPersonal(item.event,entry);
        item.skipped=skippedPersonal(item.event,entry);
      }));
      if (run!==rendering) return;
      list.replaceChildren(visibleEntries.length ? calendarEntries(visibleEntries,true) : text('В загруженном периоде тренировок нет.'));
      const remaining = entries.length-visibleEntries.length;
      more.textContent = 'Показать ещё'+(remaining?' · '+remaining:'');
      more.hidden = false;
    }
    fold.addEventListener('toggle',()=>void draw());
    return {fold,display(data){current=data;void draw();}};
  }

  function calendarEntries(entries, past = false, upcomingRoute = '#todo/schedule',pastRoute=CALENDAR_ARCHIVE_ROUTE) {
    const list = el('div',null,'stack');
    const context=roleContext(),athlete=context.role==='athlete';
    const completed=new Map(groupRecords(state()).filter(e=>e.calendarRef).map(e=>[e.calendarRef,e]));
    let previousDay;
    for (const {event,client,day,recorded,confirmed,skipped} of entries) {
      const group=event.kind==='group';
      if (day !== previousDay) list.append(el('h3',formatDate(day),'calendar-day'));
      previousDay = day;
      const kind = calendarKind(event);
      const completion=group&&completed.get(groupEventReference(event));
      const responsible=group&&(state().clients[completion?.clientId]?.name||
        coachContact(state(),groupCoach(event,state()))?.name||event.coachName||'требует уточнения');
      const title = group ? (event.location?'Групповая · '+event.location:'Групповая тренировка') :
        athlete?'Персональная · '+TRAINING_KIND_LABELS[kind]:client?.name || calendarName(event);
      const route = past ? pastRoute+'/'+day.slice(0,7) : upcomingRoute;
      const card = button('',()=>navigate(route+'/'+encodeURIComponent(event.id)),'panel calendar-event');
      if (kind) card.dataset.kind = kind;
      const mark=group&&(completion?.voided||groupStaffing(state(),event)?.cancellation)||skipped?'Не проведена':
        group&&completion?.type===GROUP_REPORT?'Проведена · отчёт':(group?completion:recorded)?'Проведена':
        confirmed?'Состоялась':'Без отметки';
      list.append(append(card,
        text(timeRange(event),'calendar-time'),
        append(el('div'),el('strong',title),
          group?text('Ответственный · '+responsible):event.location&&text(personalLocationLabel(event.location)),
          event.premiumServiceId&&text('Включено в Премиум'),
          past&&(mark!=='Без отметки'||canReview(context)&&(context.role==='superadmin'||group))&&
            el('span',mark,mark==='Без отметки'?'chip calendar-review-mark':'chip'))));
    }
    return list;
  }

  async function changeEvent(event, action, changes, verifyFirst=false) {
    if(roleContext().role!=='superadmin')throw Error('Расписание меняет суперадмин');
    if(verifyFirst){
      const day=localDate(new Date(event.start));
      const {events}=await dataSource.readDay(day);
      const current=events.find(item=>item.id===event.id);
      if(!current||['start','end','location','clientId','title','premiumServiceId'].some(key=>current[key]!==event[key]))
        throw Error('Тренировка изменилась. Обнови расписание перед сохранением.');
      if(current.canEdit===false)throw Error('Google Календарь ограничил изменения этой встречи.');
    }
    const {start,end,location} = event;
    const cancellation=action==='cancel'&&await sessionIds(event.id);
    const client=cancellation&&cancellationRecipients(state(),event,selectedClients.get(event.id))[0];
    const response = await writeCalendar({eventId:event.id,action:action==='edit'?'edit-personal':'cancel-personal',
      expected:{start,end,location:location||'',title:event.title,clientId:event.clientId??null,premiumServiceId:event.premiumServiceId??null},...changes});
    if (action==='edit' && response.event?.id!==event.id || action==='cancel' && response.status!=='cancelled') {
      throw Error('Не удалось сохранить изменения в календаре');
    }
    if(action==='edit'&&(changes?.clientId&&response.event.clientId!==changes.clientId||
      Object.hasOwn(changes||{},'premiumServiceId')&&(response.event.premiumServiceId??null)!==changes.premiumServiceId))throw Error('Календарь не подтвердил замену клиента или тарифа');
    if(action==='edit'&&changes?.clientId)selectedClients.set(event.id,response.event.clientId);
    dataSource.invalidate();
    if (archiveView) for (const data of archiveView.months.values()) {
      data.events = data.events.filter(item=>item.id!==event.id);
      if (action==='edit' && localDate(new Date(response.event.start)).startsWith(data.from.slice(0,7)+'-')) data.events.push(response.event);
    }
    if (cancellation||Object.values(state().tasks).some(task=>task.calendarEvent?.id===event.id)) await commit(s=>{
      if(cancellation){
        const index=s.events.findIndex(entry=>personalOutcomeSessionId(entry)===cancellation.sessionId&&entry.type===PERSONAL_COMPLETION);
        const at=new Date().toISOString();
        const entry={id:cancellation.sessionId,type:PERSONAL_COMPLETION,entityId:event.id,clientId:client?.id??null,
          start,end,location:location||'',at:s.events[index]?.at??at,updatedAt:at,outcome:'not-held',scheduleCancelled:true};
        if(index<0)s.events.push(entry);else s.events[index]=entry;
      }
      for (const task of Object.values(s.tasks)) if (task.calendarEvent?.id===event.id) {
        if (action==='cancel') task.calendarEvent.cancelled = true;
        else if(response.event.clientId&&task.clientId!==response.event.clientId)delete task.calendarEvent;
        else {
          const {id,start,end,location,url} = response.event;
          const coachId=response.event.coachId||task.calendarEvent.coachId;
          task.calendarEvent = {id,start,end,location,url,...(coachId&&{coachId})};
        }
      }
    },false);
    return response.event;
  }

  async function checkPremiumBooking(clientId,serviceId,slot,location,eventId=null){
    if(!premiumService(state(),clientId,slot.day,serviceId))throw Error('Тариф Премиум больше не действует на эту дату');
    if(premiumVisits(state(),clientId,slot.day.slice(0,7)).some(entry=>entry.entityId!==eventId))
      throw Error('В этом месяце включённая в Премиум тренировка уже использована');
    const data=await dataSource.loadMonth(slot.day.slice(0,7),true);
    if(data.mode!=='live')throw Error('Не удалось проверить встречу Премиум в расписании за месяц');
    const outcomes=state().events.filter(entry=>entry.type===PERSONAL_COMPLETION&&entry.clientId===clientId);
    const existing=data.events.find(item=>item.id!==eventId&&item.clientId===clientId&&item.premiumServiceId&&!item.cancelled&&
      !outcomes.some(entry=>skippedPersonal(item,entry)));
    if(!existing)return;
    const sameSlot=!eventId&&localDate(new Date(existing.start))===slot.day&&clock.format(new Date(existing.start))===slot.time&&
      Math.round((Date.parse(existing.end)-Date.parse(existing.start))/60000)===slot.minutes&&canonicalTrainingLocation(existing.location)===canonicalTrainingLocation(location);
    if(!sameSlot)throw Error('В этом месяце уже назначена встреча Премиум: '+formatDate(existing.start,true));
  }

  function editEvent(event, client, onSaved, verifyFirst) {
    let updated;
    modal('Изменить тренировку',form=>{
      const date=input('date',localDate(new Date(event.start))),time=input('time',clock.format(new Date(event.start)));
      const minutes=input('number',String(Math.round((Date.parse(event.end)-Date.parse(event.start))/60000)));
      const tariffField=el('div'),placeField=el('div'),billingField=el('div');
      const originalKind=calendarKind(event),allowClientChange=roleContext().role==='superadmin'&&Date.parse(event.start)>Date.now();
      const timing=row(field('Дата',date),field('Время Белграда',time));
      date.required=time.required=minutes.required=true;minutes.min='1';minutes.max='1440';
      if(hasEnded(event)){
        append(form,text(client?.name||calendarName(event)),text(personalLocationLabel(event.location)),
          timing,field('Длительность, мин',minutes));
        return async()=>{
          if(!form.reportValidity())throw Error('Проверь дату, время и длительность');
          const slot={day:date.value,time:time.value,minutes:Number(minutes.value)};
          if(personalBookingTiming(slot.day,slot.time,slot.minutes)!=='future')throw Error('Выбери новую дату и время в будущем.');
          if(event.premiumServiceId){
            if(!client)throw Error('Уточни клиента для занятия Премиум.');
            await checkPremiumBooking(client.id,event.premiumServiceId,slot,event.location,event.id);
          }
          updated=await changeEvent(event,'edit',{...slot,location:event.location||''},verifyFirst);
        };
      }
      const people=searchClients('').filter(person=>person.status==='Активный'||person.id===client?.id);
      const picker=allowClientChange?inlineSelect(form.ownerDocument,[['','Выбери клиента'],...people.map(person=>[person.id,person.name])],client?.id||'','Клиент',{search:'Фамилия или имя'}):null;
      const selectedClient=()=>picker?state().clients[picker.value]:client;
      const availableKinds=()=>selectedClient()&&validDate(date.value)
        ? athleteScheduleKinds(state(),selectedClient().id,date.value).filter(kind=>kind!=='group'):[];
      let tariff,place,placeKind,billing;
      const updateBilling=()=>{
        const kind=tariff.value||originalKind,person=selectedClient();
        const options=person?personalBillingOptions(state(),person.id,kind,date.value,event.id):[];
        const existingPremium=person?.id===client?.id?event.premiumServiceId:null;
        if(existingPremium&&!options.some(([id])=>id===existingPremium))options.unshift([existingPremium,'Премиум · требуется проверка']);
        const preferred=billing?.value||existingPremium||'paid';
        if(!options.length){billing=null;billingField.replaceChildren(person?text('На эту дату нет подходящего тарифа. Его можно добавить в карточке клиента.'):text('Выбери клиента.'));return;}
        billing=inlineSelect(form.ownerDocument,options,preferred,'Условия занятия');
        billingField.replaceChildren(billing.field);
      };
      const updatePlace=()=>{
        const kind=tariff.value;
        if(kind!==placeKind){
          placeKind=kind;
          place=kind?venues.picker({kind,personal:true,initial:kind===originalKind?event.location:''}):null;
          placeField.replaceChildren(...(place?[place.element]:[]));placeField.hidden=!place;
        }
        updateBilling();
      };
      const updateTariffs=()=>{
        const kinds=availableKinds(),options=kinds.map(kind=>[kind,TRAINING_KIND_LABELS[kind]]);
        if(!kinds.includes(originalKind))options.unshift(['','Оставить текущее место']);
        const selected=tariff?.value||originalKind;
        tariff=inlineSelect(form.ownerDocument,options,kinds.includes(selected)?selected:originalKind,'Вид занятия');
        tariff.element.addEventListener('change',updatePlace);tariffField.replaceChildren(tariff.field);updatePlace();
      };
      append(form,picker?.field,timing,field('Длительность, мин',minutes),tariffField,placeField,billingField);
      picker?.element.addEventListener('change',()=>{billing=null;updateTariffs();});
      date.addEventListener('input',updateTariffs);updateTariffs();
      return async()=>{
        if(!form.reportValidity())throw Error('Проверь дату, время и длительность');
        const person=selectedClient(),kind=tariff.value;
        if(picker&&!person)throw Error('Выбери клиента');
        if(kind&&!availableKinds().includes(kind))throw Error('Тариф клиента изменился. Проверь варианты на выбранную дату.');
        const slot={day:date.value,time:time.value,minutes:Number(minutes.value)};
        const premiumServiceId=billing?.value&&billing.value!=='paid'?billing.value:null;
        const location=canonicalTrainingLocation(kind?(await place.confirm()||TRAINING_KIND_LABELS[kind]):event.location||'');
        if(premiumServiceId)await checkPremiumBooking(person.id,premiumServiceId,slot,location,event.id);
        const replacement=allowClientChange&&person&&(person.id!==client?.id||premiumServiceId&&!event.clientId);
        const premiumChanged=premiumServiceId!==(event.premiumServiceId??null);
        updated=await changeEvent(event,'edit',{...slot,location,...(replacement&&{clientId:person.id,clientName:person.name}),
          ...((replacement||premiumChanged)&&{premiumServiceId})},verifyFirst);
      };
    },{onSaved:()=>{onSaved(updated);message('Тренировка обновлена в календаре');}});
  }

  async function staffingKey(event){
    return (await sessionIds('staffing:'+groupEventReference(event))).sessionId;
  }

  function cancelGroup(event,onCancelled){
    cancelTraining(event,async comment=>{
      if(roleContext().role!=='superadmin')throw Error('Расписание меняет суперадмин');
      const id=await staffingKey(event),{start,end,location}=event;
      const result=await writeCalendar({action:'cancel-group',id:event.id,expected:{start,end,location}});
      if(!result?.cancelled)throw Error('Google Календарь не подтвердил отмену');
      dataSource.invalidate();
      await commit(s=>saveGroupCancellation(s,id,event,comment,roleContext()),false);
    },onCancelled);
  }

  function attendanceFields(form,event,existing) {
    const context=roleContext();
    const chosen=new Set((existing?.participantIds??[]).map(id=>state().clients[id]?.mergedInto||id));
    const count=input('number',existing?.count??'');
    count.min=0;count.max=500;count.step=1;
    const trials=input('number',existing?.trialCount??'');
    trials.min=0;trials.max=500;trials.step=1;
    const trialNames=input('text',existing?.trialNames?.join(', ')??'','Вася, Петя');
    trialNames.maxLength=2000;
    const query=input('search','','Фамилия или имя');
    query.setAttribute('aria-label','Поиск участников');
    const selected=el('div',null,'row'),matches=el('div',null,'stack');
    const search=append(el('details',null,'fold'),el('summary','Отметить по именам'),
      append(el('div',null,'fold-body stack'),query,matches,selected));
    search.open=chosen.size>0;
    const suggestions=groupAttendanceSuggestions(state(),event,Infinity);
    const suggestionLabel=isSaturdayTraining(event.start)?'Подсказки на субботу':'Обычно здесь в это время';
    const visibleChecks=new Map();
    let suggestionLimit=6;
    function drawSelected(){
      const current=[...chosen].map(id=>state().clients[id]).filter(client=>client&&coachClientVisible(state(),client,context));
      selected.replaceChildren(...current.map(client=>{
        const remove=button(client.name+' ×',()=>{
          chosen.delete(client.id);
          const check=visibleChecks.get(client.id);
          if(check)check.checked=false;
          drawSelected();
        },'subtle');
        remove.setAttribute('aria-label','Убрать '+client.name);
        return remove;
      }));
      selected.hidden=!current.length;
    }
    function drawMatches(){
      const byName=query.value.trim();
      const source=byName?searchClients(byName):suggestions;
      const available=source.filter(client=>coachClientVisible(state(),client,context));
      const options=available.slice(0,byName?12:suggestionLimit);
      visibleChecks.clear();
      matches.replaceChildren(...(options.length?[
        !byName&&text(suggestionLabel),
        ...options.map(client=>{
          const check=input('checkbox');
          check.checked=chosen.has(client.id);
          check.addEventListener('change',()=>{
            if(check.checked)chosen.add(client.id);else chosen.delete(client.id);
            drawSelected();
          });
          visibleChecks.set(client.id,check);
          return append(el('label',null,'checkbox'),check,el('span',client.name));
        }),
        !byName&&available.length>suggestionLimit&&button('Показать ещё · '+(available.length-suggestionLimit),()=>{
          suggestionLimit+=6;drawMatches();
        },'subtle')
      ].filter(Boolean):byName?[text('Совпадений нет')]:[]));
    }
    query.addEventListener('input',drawMatches);
    drawMatches();drawSelected();
    append(form,field('Количество участников · необязательно',count),field('Из них пробных · необязательно',trials),
      field('Имена пробных через запятую',trialNames),search);
    return ()=>{
      const value=count.value===''?null:Number(count.value);
      const names=trialNames.value.split(',').map(name=>name.trim()).filter(Boolean);
      const enteredTrials=trials.value===''?undefined:Number(trials.value);
      const trialCount=names.length?Math.max(enteredTrials??0,names.length):enteredTrials;
      if(count.validity.badInput||value!==null&&(!Number.isInteger(value)||value<chosen.size||value>500))
        throw Error('Количество участников должно быть не меньше числа выбранных имён');
      if(trials.validity.badInput||enteredTrials!==undefined&&(!Number.isInteger(enteredTrials)||enteredTrials<0)||
        trialCount!==undefined&&trialCount>(value??500))
        throw Error('Пробных участников должно быть не больше общего количества');
      if(names.some(name=>name.length>120))throw Error('Имя пробного участника должно быть не длиннее 120 символов');
      return {count:value,participantIds:[...chosen],...(trialCount!==undefined&&{trialCount}),
        ...(names.length>0&&{trialNames:names})};
    };
  }

  function session(eventId, month, back = month ? CALENDAR_ARCHIVE_ROUTE : '#todo/schedule') {
    const context=roleContext();
    const athlete=context.role==='athlete', restricted=athlete||context.role==='coach';
    const content = el('section',null,'stack-lg');
    const backLabel=back.startsWith('#admin')?'← К учёту тренера':back.startsWith(CALENDAR_REVIEW_ROUTE)?'← К тренировкам без отметки':
      month?'← К прошлым тренировкам':'← К расписанию';
    const page = append(el('div',null,'stack-lg'),button(backLabel,()=>navigate(back),'back subtle'),content);
    function locationLink(event){
      if(!event.location)return null;
      const label=personalLocationLabel(event.location);
      if(calendarKind(event)!=='gym')return append(el('div',null,'stack'),el('p',label),venues.link(event.location));
      const address=label==='Mega Gym Central'?'Mega Gym Central, Viline vode 47, Beograd':label+', Белград';
      const url=venues.mapUrl(event.location)||'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(address);
      return mapsAnchor(el,url,label);
    }
    function attendanceDetails(attendance,id,edit){
      if(!attendance&&!edit)return null;
      const {count}=attendanceSummary(attendance);
      const current=state();
      const present=(attendance?.participantIds??[]).map(id=>current.clients[id])
        .filter(client=>client&&coachClientVisible(current,client,context));
      const trialNames=attendance?.trialNames??[];
      const namedCount=present.length+trialNames.length;
      return section(count===null?'Посещаемость':'Посещаемость · '+count,'calendar-attendance-'+id,[
        attendance?.trialCount!==undefined&&append(el('div',null,'stack'),
          text('Пробных · '+attendance.trialCount),
          trialNames.length>0&&text(trialNames.join(', '))),
        ...present.map(client=>text(client.name)),count>namedCount&&text('По именам отмечено · '+namedCount),edit
      ]);
    }
    const display = async (event, ids, mode, refreshError) => {
      const s = state(), date = localDate(new Date(event.start));
      if (athlete && !athleteScheduleEntries(s,context.athleteId,[event]).length) {
        content.replaceChildren(text('Тренировка недоступна в этом режиме.'));
        return;
      }
      if(event.kind==='group'){
        if(!athlete&&!visible(event,null,context)){
          if(storedVisible)displayStored();
          else content.replaceChildren(text('Тренировка недоступна в этом режиме.'));
          return;
        }
        const calendarRef=groupEventReference(event);
        const hash=await sessionIds('group:'+calendarRef);
        if(!content.isConnected)return;
        const entry=groupCompletion(state(),hash.sessionId,calendarRef);
        const matched=groupCoach(event,state()),expectedCoach=matched&&coachContact(state(),matched);
        const actual=state().clients[entry?.clientId]||expectedCoach;
        const complete=(memberId,voided=false,attendance)=>commit(draft=>{
          const currentContext=roleContext();
          const actor=coachContact(draft,currentContext.coachId)?.id;
          if(currentContext.role==='coach'&&coachContact(draft,groupCoach(event,draft))?.id!==actor)
            throw Error('Тренировка закреплена за другим тренером');
          const latest=groupCompletion(draft,hash.sessionId,calendarRef);
          if(latest?.updatedAt!==entry?.updatedAt)throw Error('Отметка уже изменилась. Открой тренировку заново');
          return saveGroupCompletion(draft,hash.sessionId,event,memberId,{...currentContext,coachId:actor},voided,new Date(),attendance);
        });
        const canManage=context.role==='superadmin';
        const attendance=entry?.attendance;
        const correct=(voided=false,onlyAttendance=false)=>modal(voided?'Тренировка не состоялась':
          onlyAttendance?'Посещаемость':entry&&!entry.voided?'Исправить проведение':'Подтвердить проведение',form=>{
          const choices=previewCoaches(state()).flatMap(([id,name])=>{
            const coach=coachContact(state(),id);
            return coach?[[coach.id,name]]:[];
          });
          const choice=canManage&&!onlyAttendance&&inlineSelect(form.ownerDocument,
            [['','Выбери тренера'],...choices],actual?.id||'','Ответственный тренер');
          if(choice)form.append(choice.field);
          if(voided&&entry&&!entry.voided)form.append(text('Начисление за это занятие будет снято.'));
          const details=!voided&&attendanceFields(form,event,attendance);
          return ()=>{
            const id=choice?.value||actual?.id;
            const value=details&&details();
            return complete(id,voided,value&&(onlyAttendance||value.count!==null||value.participantIds.length||value.trialCount!==undefined)?value:undefined);
          };
        },{saveLabel:voided?'Не состоялась':onlyAttendance?'Сохранить':'Провёл'});
        const canComplete=mode==='live'&&hasEnded(event)&&!groupStaffing(s,event)?.cancellation&&!athlete;
        const canEditAttendance=canComplete&&entry&&!entry.voided&&(canManage||entry.clientId===expectedCoach?.id);
        const actions=canComplete&&append(el('div',null,'row'),
          !entry&&button('Провёл',()=>correct(),'primary'),
          !entry&&button('Не состоялась',()=>correct(true),'subtle'),
          canManage&&entry&&button(entry.voided?'Подтвердить проведение':'Исправить проведение',()=>correct(),'subtle'),
          canManage&&entry&&!entry.voided&&button('Снять отметку',()=>correct(true),'subtle'));
        const attendancePanel=entry&&!entry.voided&&!athlete&&attendanceDetails(attendance,event.id,
          canEditAttendance&&button(attendance?'Изменить посещаемость':'Указать участников',()=>correct(false,true),'subtle'));
        content.replaceChildren(el('h1','Групповая тренировка'),append(el('section',null,'panel stack calendar-detail'),
          event.location&&el('h2',event.location),text('Ответственный · '+(actual?.name||event.coachName||'требует уточнения')),
          entry&&el('span',entry.voided?'Не проведена':entry.type===GROUP_REPORT?'Проведена · отчёт':'Проведена','chip'),
          !entry&&canComplete&&el('span','Без отметки','chip calendar-review-mark'),
          !athlete&&entry?.source&&text(entry.source),
          !athlete&&event.coachName&&(calendarGroupCoach(event,state())!==matched||entry&&expectedCoach?.id!==actual?.id)
            &&text('В Google Календаре · '+event.coachName),
          text([formatDate(date),timeRange(event)].join(' · '),'calendar-time'),
          venues.link(event.location),actions?.children?.length&&actions,attendancePanel,
          canManage&&mode==='live'&&event.canEdit&&Date.parse(event.start)>Date.now()&&
            row(button('Изменить',()=>groupEditor.editTraining({event,entry:groupStaffing(state(),event),current:expectedCoach},
              ()=>loadDetails(true),true),'subtle'),
              button('Отменить тренировку',()=>cancelGroup(event,()=>navigate(back)),'subtle danger'))),
          ...(athlete?[]:[groupProtocol(date)]));
        return;
      }
      const {services,operations} = accounting(s);
      const operation = operations[ids.sessionId];
      const recorded = operation && !operation.voided;
      const outcome=s.events.find(entry=>entry.type===PERSONAL_COMPLETION&&personalOutcomeSessionId(entry)===ids.sessionId);
      const confirmed=confirmedPersonal(event,outcome),skipped=skippedPersonal(event,outcome);
      const premiumRecorded=confirmed&&Boolean(outcome.includedServiceId);
      const existingClientId = operation && services[operation.serviceId]?.clientId;
      const client = athlete?s.clients[context.athleteId]:resolveClient(event,restricted?null:existingClientId);
      if(!visible(event,client,context)){
        content.replaceChildren(text('Тренировка недоступна в этом режиме.'));
        return;
      }
      if(restricted){
        content.replaceChildren(el('h1','Персональная тренировка'),append(el('section',null,'panel stack calendar-detail'),
          client&&(context.role==='coach'?button(client.name,()=>openClient(client.id),'calendar-client'):el('h2',client.name)),
          text([formatDate(date),timeRange(event)].join(' · '),'calendar-time'),locationLink(event),
          (recorded||confirmed)&&el('span',recorded?'Проведена':'Состоялась','chip')));
        return;
      }
      const place = calendarPlace(event.location);
      const tariffs = client ? clientServices(s,client.id).filter(tariff=>tariff.kind==='personal' && !tariff.oneOff
        && activeService(tariff,date) && (!place || tariff.place===place)) : [];
      const tariff = recorded ? services[operation.serviceId] : tariffs.length===1 ? tariffs[0] : null;
      const settlement = recorded && personalVisitSettlements(s,client?.id).get(operation.id);
      const credit = tariff && (recorded && !settlement?.fromOtherAdvance
        ? serviceBalance(s,tariff.id).balance : availablePersonalAdvance(s,tariff,recorded?undefined:date));
      const started = Date.parse(event.start) <= Date.now();
      const pickClient = () => modal('Выбрать клиента',form=>{
        const query = input('search',calendarName(event),'Поиск (фамилия имя)');
        query.setAttribute('aria-label','Поиск (фамилия имя)');
        const matches = el('div',null,'stack');
        const update = () => {
          const found = searchClients(query.value).slice(0,10);
          matches.replaceChildren(...found.map(person=>button(person.name,async()=>{
            selectedClients.set(event.id,person.id);
            form.closest('dialog').close();display(event,ids,mode);
            await align(event,person);
          },'client-tile')), ...(!found.length?[text('Клиенты не найдены')]:[]));
        };
        query.addEventListener('input',update);update();append(form,query,matches);
      },{saveLabel:null});

      const canReviewPersonal=mode==='live'&&context.role==='superadmin'&&hasEnded(event)&&!recorded&&!confirmed;
      const editable=!recorded&&!confirmed&&!skipped&&context.role==='superadmin';
      const verifyFirst=mode!=='live'||event.canEdit===false;
      const edit=button('Изменить',()=>editEvent(event,client,updated=>{
        if(hasEnded(event))navigate(back);
        else display(updated,ids,mode);
      },verifyFirst),'subtle');
      const cancel=button('Отменить',()=>cancelTraining(event,()=>changeEvent(event,'cancel',undefined,verifyFirst),()=>navigate(back)),'subtle danger');
      const status=text(refreshError?'Показана сохранённая копия. '+refreshError:mode==='live'?
        'Google Календарь ограничил изменения этой встречи.':'Проверяю расписание…');
      status.setAttribute('role','status');
      const retry=button('Обновить расписание',async()=>{
        status.textContent='Проверяю тренировку в Google Календаре…';
        try{
          const data=await dataSource.readDay(date);
          const current=data.events.find(matchesEvent);
          if(!current){
            dataSource.invalidate();
            content.replaceChildren(text('На эту дату тренировки в Google Календаре больше нет.'),button('К расписанию',()=>navigate(back),'subtle'));
            return;
          }
          await display(current,ids,'live');
          message('Расписание обновлено');
        }catch(error){
          status.textContent='Не удалось обновить расписание. '+error.message;
        }
      },'subtle');
      const markPersonal=()=>modal(skipped?'Вернуть тренировку на проверку':'Тренировка не состоялась',form=>{
        form.append(text(formatDate(date)+' · '+timeRange(event)));
        return ()=>commit(draft=>{
          if(roleContext().role!=='superadmin'||!hasEnded(event))throw Error('Проверь время тренировки');
          if(accounting(draft).operations[ids.sessionId]?.voided===false)throw Error('Тренировка уже учтена');
          const index=draft.events.findIndex(entry=>entry.type===PERSONAL_COMPLETION&&personalOutcomeSessionId(entry)===ids.sessionId);
          const previous=draft.events[index];
          if(previous?.outcome!==outcome?.outcome||confirmedPersonal(event,previous))throw Error('Отметка уже изменилась');
          const at=new Date().toISOString();
          const entry={id:ids.sessionId,type:PERSONAL_COMPLETION,entityId:event.id,clientId:event.clientId||client?.id||null,
            start:event.start,end:event.end,at:previous?.at??at,updatedAt:at,outcome:skipped?'pending':'not-held'};
          if(index<0)draft.events.push(entry);else draft.events[index]=entry;
        });
      },{saveLabel:skipped?'Вернуть на проверку':'Не состоялась'});
      content.replaceChildren(el('h1','Персональная тренировка'),
        append(el('section',null,'panel stack calendar-detail'),
          append(el('div',null,'row between'),
            client ? button(client.name,()=>openClient(client.id),'calendar-client') : el('h2',calendarName(event)),
            (recorded||confirmed||skipped||canReviewPersonal) && el('span',recorded||premiumRecorded?'Проведена':confirmed?'Состоялась':
              skipped?'Не проведена':'Без отметки',canReviewPersonal&&!skipped?'chip calendar-review-mark':'chip')),
          text([date===localDate()?'Сегодня':null,formatDate(date),timeRange(event)].filter(Boolean).join(' · '),'calendar-time'),
          locationLink(event),
          (!client||!started&&roleContext().role==='superadmin'&&!cancellationRecipients(s,event,selectedClients.get(event.id)).length)
            &&button(client?'Уточнить клиента':'Выбрать клиента',pickClient,'subtle'),
          place!=='Зал'&&eventLink(event,'Открыть в Google Календаре'),
          editable&&append(el('div',null,'row calendar-action-row'),edit,cancel),
          editable&&verifyFirst&&append(el('div',null,'stack'),status,retry),
          canReviewPersonal&&button(skipped?'Вернуть на проверку':'Не состоялась',markPersonal,'subtle')));
      if (!client||skipped) return;
      const actions = el('section',null,'stack calendar-actions');
      const expenses = (recorded || premiumRecorded) && trainingDayExpenses(s,client.id,date)
        .filter(entry=>entry.sessionId===ids.sessionId);
      if (expenses?.length) {
        content.append(append(el('section',null,'panel stack'),el('h2','Расходы на тренировке'),
          ...expenses.map(entry=>row(text(entry.note),el('strong',money(entry.amount,entry.currency),'money-amount')))));
      }
      if(event.premiumServiceId&&!recorded){
        const premium=premiumService(s,client.id,date,event.premiumServiceId);
        append(actions,el('h2','Включено в Премиум'),text(premiumRecorded?'Занятие учтено. Дополнительная оплата не требуется.':
          'Одна совместная персональная встреча в месяц входит в тариф.'));
        if(!premiumRecorded&&mode==='live'){
          const complete=button('Тренировка состоялась',()=>modal('Подтвердить тренировку',form=>{
            const costs=trainingExpenses(form,client.id,{date,sessionId:ids.sessionId});
            form.append(text(client.name+' · '+formatDate(date)),text('Занятие входит в Премиум. Начисления и аванс не изменятся.'),costs.field);
            return ()=>commit(draft=>{if(roleContext().role!=='superadmin')throw Error('Отметку меняет суперадмин');
              recordPremiumVisit(draft,{clientId:client.id,serviceId:event.premiumServiceId,sessionId:ids.sessionId,event,place});
              saveTrainingExpenses(draft,costs.read());
            });
          },{saveLabel:'Подтвердить'}),'primary');
          complete.disabled=!hasEnded(event)||!premium;
          append(actions,complete,!premium&&text('Проверь действующий тариф Премиум на дату встречи.'));
        }
        content.append(actions);return;
      }
      append(actions,tariff && append(el('div',null,'row between'),el('h2',tariffLabel(tariff)),
        el('strong',money(recorded?operation.amount:tariff.rate,tariff.currency),'money-amount')),
        credit > 0 && text('Остаток аванса · '+money(credit,tariff.currency)),
        settlement?.fromOtherAdvance > 0 && text('Зачтено из аванса · '+money(settlement.fromOtherAdvance,tariff.currency)),
        settlement?.remaining > 0 && text('К оплате за занятие · '+money(settlement.remaining,tariff.currency)));
      if (!recorded) {
        if (tariffs.length) {
          const complete = button(confirmed?'Учесть занятие в оплатах':'Тренировка состоялась',
            ()=>scheduledSession(client.id,{...ids,date},tariffs),'primary');
          complete.disabled = !started;
          append(actions,tariffs.length>1&&text('Тариф можно выбрать при записи'),complete);
        } else if (started) {
          append(actions,text('На дату тренировки нет подходящего персонального тарифа'),
            button('Добавить тариф',()=>addScheduledTariff(client.id,{date,place}),'subtle'));
        }
      }
      if (actions.children.length) content.append(actions);
    };
    const matchesEvent=item=>item.id===eventId||item.kind==='group'&&groupEventReference(item)===eventId;
    const stored=month&&groupRecords(state()).find(item=>item.day.startsWith(month+'-')&&(item.id===eventId||item.calendarRef===eventId));
    const storedVisible=stored&&(context.role==='superadmin'||context.role==='coach'&&coachContact(state(),context.coachId)?.id===stored.clientId);
    function displayStored(){
      content.replaceChildren(el('h1','Групповая тренировка'),append(el('section',null,'panel stack calendar-detail'),
        stored.note&&el('h2',stored.note),text(formatDate(stored.day)),text(state().clients[stored.clientId]?.name),
        el('span',stored.voided?'Не проведена':'Проведена','chip'),stored.minutes&&text(stored.minutes+' мин'),
        stored.source&&text(stored.source),!stored.voided&&attendanceDetails(stored.attendance,stored.id)),
        ...(!stored.voided?[groupProtocol(stored.day)]:[]));
    }
    content.append(text('Загружаю тренировку…'));
    const snapshot = month ? dataSource.historySnapshot(month) : dataSource.snapshot();
    const fresh = lastRetroBooking?.id===eventId ? lastRetroBooking : null;
    lastRetroBooking=null;
    const savedEvent = fresh || snapshot?.events.find(matchesEvent);
    const identifiers = sessionIds(eventId);
    if (savedEvent && savedEvent.kind!=='group') void identifiers.then(ids=>display(savedEvent,ids,'saved'));
    const loadDetails=force=>Promise.all([month?dataSource.loadHistory(month,force):load(force),identifiers]).then(([data,ids])=>{
      const event = data.events.find(matchesEvent) || fresh;
      if (!event) throw Error('Тренировка не найдена в расписании');
      return display(event,ids,data.mode,data.refreshError);
    }).catch(error=>{if(storedVisible)displayStored();else if(!fresh)content.replaceChildren(text(error.message));});
    void loadDetails(context.role==='superadmin'&&Boolean(month)&&savedEvent?.kind!=='group');
    return page;
  }

  function bookPersonal(scheduleKind,refreshSchedule){
    const bookingId=id('personal-booking');
    let saved;
    modal('Добавить тренировку',(form,enable)=>{
      const doc=form.ownerDocument;
      const tariff=inlineSelect(doc,['gym','outside'].map(kind=>[kind,TRAINING_KIND_LABELS[kind]]),scheduleKind,'Вид занятия');
      const day=input('date',localDate()),time=input('time'),minutes=input('number','60'),placeField=el('div');
      minutes.min=15;minutes.max=180;
      const clientField=el('div'),billingField=el('div');
      const completion=input('checkbox'),hint=text('');
      hint.setAttribute('role','status');
      const confirmation=append(el('label',null,'checkbox'),completion,el('span','Тренировка состоялась'));
      let picker, place,billing, submitting=false;
      const optionsFor=id=>personalBillingOptions(state(),id,tariff.value,day.value);
      const eligible=id=>optionsFor(id).length>0;
      const timing=()=>personalBookingTiming(day.value,time.value,Number(minutes.value));
      const ready=when=>state().clients[picker?.value]?.status==='Активный'&&eligible(picker?.value)&&billing&&optionsFor(picker.value).some(([key])=>key===billing.value)&&(when==='future'||when==='ended'&&completion.checked);
      const refresh=()=>{
        const when=timing();
        confirmation.hidden=when!=='ended';
        const info={ended:'Выбрано прошедшее время. Подтверди, что тренировка состоялась.',
          ongoing:'Выбранное время уже началось. Добавить состоявшуюся тренировку можно после её окончания.',
          'clock-change':'В это время переводят часы в Белграде. Выбери другое время.'}[when]||'';
        hint.textContent=info;hint.hidden=!info;
        enable(!submitting&&ready(when));
      };
      const updateBilling=()=>{
        const options=optionsFor(picker?.value);
        if(!options.length){billing=null;billingField.replaceChildren();refresh();return;}
        billing=inlineSelect(doc,options,options.at(-1)[0],'Условия занятия');
        billing.element.addEventListener('change',()=>{completion.checked=false;refresh();});billingField.replaceChildren(billing.field);refresh();
      };
      const updateClients=previousId=>{
        const clients=searchClients('').filter(client=>client.status==='Активный'&&eligible(client.id));
        picker=inlineSelect(doc,[['',clients.length?'Выбери клиента':'Нет клиентов с этим тарифом на эту дату'],
          ...clients.map(client=>[client.id,client.name])],previousId,'Клиент',{search:'Фамилия или имя'});
        picker.element.addEventListener('change',()=>{completion.checked=false;updateBilling();});
        clientField.replaceChildren(picker.field);
        updateBilling();
      };
      const updatePlace=()=>{
        place=venues.picker({kind:tariff.value,personal:true});
        placeField.replaceChildren(place.element);
      };
      append(form,tariff.field,field('Дата',day),clientField,billingField,field('Время Белграда',time),
        field('Длительность, мин',minutes),placeField,hint,confirmation);
      tariff.element.addEventListener('change',()=>{completion.checked=false;updatePlace();updateClients();});
      day.addEventListener('input',()=>{completion.checked=false;updateClients(picker.value);});
      for(const control of [time,minutes])control.addEventListener('input',()=>{completion.checked=false;refresh();});
      completion.addEventListener('change',refresh);
      updatePlace();updateClients();
      return async()=>{
        if(roleContext().role!=='superadmin')throw Error('Расписание меняет суперадмин');
        const when=timing();
        if(!ready(when)){refresh();throw Error('Проверь тариф клиента, дату, время и подтверждение.');}
        const completed=when==='ended';
        const client=state().clients[picker.value],kind=tariff.value;
        const slot={day:day.value,time:time.value,minutes:Number(minutes.value)};
        const premiumServiceId=billing.value==='paid'?null:billing.value;
        submitting=true;refresh();
        try{
          const location=canonicalTrainingLocation(await place.confirm()||TRAINING_KIND_LABELS[kind]);
          if(premiumServiceId)await checkPremiumBooking(client.id,premiumServiceId,slot,location);
          saved=await writeCalendar({action:'book-personal',bookingId,kind,clientId:client.id,clientName:client.name,...slot,location,completed,...(premiumServiceId&&{premiumServiceId})});
          if(!saved?.event?.id||!['created','existing'].includes(saved.status)||(saved.event.premiumServiceId??null)!==premiumServiceId)
            throw Error('Google Календарь не подтвердил встречу. Можно повторить.');
          if(completed){
            const {event}=saved,{sessionId}=await sessionIds(event.id);
            await commit(s=>{
              if(premiumServiceId)return recordPremiumVisit(s,{clientId:client.id,serviceId:premiumServiceId,sessionId,event,place:calendarPlace(location)});
              const index=s.events.findIndex(entry=>personalOutcomeSessionId(entry)===sessionId&&entry.type===PERSONAL_COMPLETION);
              if(confirmedPersonal(event,s.events[index])&&s.events[index].clientId===client.id)return;
              const entry={id:sessionId,type:PERSONAL_COMPLETION,entityId:event.id,clientId:client.id,
                start:event.start,end:event.end,at:new Date().toISOString()};
              if(index<0)s.events.push(entry);else s.events[index]=entry;
            },false);
          }
        }finally{submitting=false;refresh();dataSource.invalidate();}
      };
    },{saveLabel:'Добавить в расписание',onSaved:()=>{
      refreshSchedule(saved.event);
      const label=saved.status==='created'?'Тренировка добавлена':
        hasEnded(saved.event)?'Проведение тренировки подтверждено':'Тренировка уже в расписании';
      message(label+' · '+
        formatDate(saved.event.start,true)+' · '+canonicalTrainingLocation(saved.event.location));
    }});
  }

  function book(task, onSaved) {
    const client = state().clients[task.clientId];
    const context=roleContext();
    modal('Назначить тренировку', (form, enable) => {
      const status = text('Загружаю расписание…'), options = select([], ''), liveForm = el('div',null,'stack');
      status.setAttribute('role','status');
      const choiceField = field('Тренировка', options);
      choiceField.hidden = true; liveForm.hidden = true;
      const today = localDate(), day = input('date', today), time = input('time');
      const minutes = input('number', '60'), place=venues.picker({personal:true});
      day.min = today; minutes.min = '15'; minutes.max = '180';
      append(liveForm, row(field('Дата',day), field('Время Белграда',time)), field('Длительность, мин',minutes),place.element);
      append(form, text(client.name,'task-title'), status, choiceField, liveForm);
      let choices = [], ready = false;
      const refresh = () => {
        liveForm.hidden = options.value !== 'new';
        enable(ready && !!options.value && (liveForm.hidden || day.value && time.value && minutes.value && minutes.validity.valid));
      };
      form.addEventListener('input',refresh);
      queueMicrotask(refresh);
      void load().then(data => {
        const s = state();
        choices = taskCalendarChoices(data.events.filter(event=>!hasEnded(event)&&visible(event,resolveClient(event),context)), s.clients, task, s.tasks);
        const items = choices.map(event => [event.id, [formatDate(event.start), timeRange(event), canonicalTrainingLocation(event.location)].filter(Boolean).join(' · ')]);
        if (data.mode === 'live'&&(context.role!=='coach'||context.coachId===OWNER_COACH)) items.push(['new','Создать в Google Календаре']);
        for (const [value,label] of items) {
          const option = el('option',label); option.value = value; options.append(option);
        }
        choiceField.hidden = !items.length;
        status.textContent = [modeHint(data), choices.length ? 'Можно связать задачу с уже записанной тренировкой.' :
          data.mode === 'live' ? 'Выбери дату и время.' : 'Подходящей тренировки в расписании пока нет.'].filter(Boolean).join(' ');
        ready = !!items.length;
        refresh();
      }).catch(error => { status.textContent = error.message; });
      return async () => {
        let event = choices.find(item => item.id === options.value);
        if (options.value === 'new') {
          const location=await place.confirm();
          const response = await writeCalendar({action:'book-task',taskId:task.id, clientId:client.id, clientName:client.name,
            day:day.value, time:time.value, minutes:Number(minutes.value), location});
          event = response.event;
          dataSource.invalidate();
        }
        if (!event) throw Error('Выбери тренировку');
        await commit(s => linkCalendarTask(s, task.id, event),false);
      };
    },{saveLabel:'Подтвердить и завершить задачу',onSaved});
  }

  function linked(task) {
    if (!Number.isFinite(Date.parse(task.calendarEvent?.start))) return null;
    const event = task.calendarEvent;
    if(!previewScheduleVisible(event,state().clients[task.clientId],task,roleContext()))return null;
    return append(el('div',null,'row'),text(formatDate(event.start,true)+(event.cancelled?' · Тренировка отменена':' · Тренировка')),
      !event.cancelled&&eventLink(event,'Календарь'));
  }

  return {schedule, todaySchedule, todayNotice, groupSchedule, session, book, linked, athleteMeetings,reviewNotice,accountingSchedule,
    weekBuilder:template.page,refreshSchedule:()=>activeSchedule?.box.isConnected&&activeSchedule.refresh(),preload:()=>dataSource.refresh().catch(()=>{})};
}
