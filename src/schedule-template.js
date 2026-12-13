import {addDays,id,localDate,normalizeSearch,TIMEZONE,validDate} from './model-utils.js';

const TEMPLATE='weekly-schedule-template';
const BOOKING='weekly-schedule-booking';
const EXTRA='weekly-schedule-extra';
export const SCHEDULE_WEEKDAYS=['Понедельник','Вторник','Среда','Четверг','Пятница','Суббота','Воскресенье'];
export const SCHEDULE_TYPES={group:'Группа',gym:'Зал',outside:'Улица'};
const key=value=>typeof value==='string'&&/^[-a-zA-Z0-9_]{1,180}$/u.test(value)&&!['__proto__','constructor','prototype'].includes(value);
const validTime=value=>typeof value==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/u.test(value);
const timeFormat=new Intl.DateTimeFormat('en-GB',{timeZone:TIMEZONE,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const timeAt=start=>timeFormat.format(new Date(start));
const minutesAt=time=>Number(time.slice(0,2))*60+Number(time.slice(3));
const minuteKey=(day,time)=>Date.parse(day+'T00:00Z')/60000+minutesAt(time);
export const scheduleMonday=day=>addDays(day,-((new Date(day+'T12:00Z').getUTCDay()+6)%7));
const weekday=day=>(new Date(day+'T12:00Z').getUTCDay()+6)%7;
const locationKey=value=>normalizeSearch(String(value??'').replace(/^(зал|улица)\s*·\s*/iu,''));
const cleanLocation=value=>String(value??'').trim().replace(/\s+/gu,' ');
export const weeklyTemplate=state=>state.events.find(event=>event.id===TEMPLATE&&event.type===TEMPLATE);
export const weekBookingId=(week,slotId)=>BOOKING+'-'+week+'-'+slotId;
export const weekBooking=(state,week,slotId)=>state.events.find(event=>event.id===weekBookingId(week,slotId)&&event.type===BOOKING);
const extraId=(week,slotId)=>EXTRA+'-'+week+'-'+slotId;
export const extraWeekSlots=(state,week)=>state.events.filter(event=>event.type===EXTRA&&event.week===week).map(event=>event.slot);
export const sortScheduleSlots=slots=>[...slots].sort((a,b)=>a.weekday-b.weekday||a.time.localeCompare(b.time));

export function validateScheduleSlot(slot) {
  if (!key(slot?.id)||slot.id.length>120||!Object.hasOwn(SCHEDULE_TYPES,slot.kind)
      ||!Number.isInteger(slot.weekday)||slot.weekday<0||slot.weekday>6||!validTime(slot.time)
      ||!Number.isInteger(slot.minutes)||slot.minutes<15||slot.minutes>180
      ||typeof slot.location!=='string'||!slot.location.trim()||slot.location.length>180||/[\r\n]/u.test(slot.location)
      ||(slot.kind==='group'?!key(slot.coachId):!key(slot.clientId))) throw Error('Проверь день, время, место и участника тренировки.');
}

export function validateWeeklySchedule(state) {
  const template=weeklyTemplate(state);
  if (template) {
    if (!Array.isArray(template.slots)||template.slots.length>80||new Set(template.slots.map(slot=>slot?.id)).size!==template.slots.length)
      throw Error('Некорректный шаблон расписания.');
    for (const slot of template.slots) validateScheduleSlot(slot);
  }
  for (const entry of state.events.filter(event=>event.type===BOOKING||event.type===EXTRA)) {
    validateScheduleSlot(entry.slot);
    const expectedId=entry.type===BOOKING?weekBookingId:extraId;
    if (!validDate(entry.week)||scheduleMonday(entry.week)!==entry.week
        ||entry.id!==expectedId(entry.week,entry.slot.id)||entry.eventId!==undefined&&!key(entry.eventId))
      throw Error('Некорректная отметка применения шаблона.');
  }
}

function replaceEntry(state,entry) {
  const index=state.events.findIndex(event=>event.id===entry.id);
  if (index===-1) state.events.push(entry);
  else state.events[index]=entry;
  return entry;
}

export function saveWeeklyTemplate(state,slots,expectedRevision,now=new Date()) {
  const current=weeklyTemplate(state);
  if (current?.revision!==expectedRevision) throw Error('Шаблон уже изменился. Открой его заново.');
  const entry={type:TEMPLATE,id:TEMPLATE,at:now.toISOString(),revision:id('revision'),slots:sortScheduleSlots(slots)};
  return replaceEntry(state,entry);
}

export function saveExtraWeekSlot(state,week,slot,now=new Date()) {
  if (weekBooking(state,week,slot.id)) throw Error('Эта тренировка уже отправлена в расписание.');
  return replaceEntry(state,{id:extraId(week,slot.id),type:EXTRA,week,slot,at:now.toISOString()});
}

export function reserveWeekBooking(state,week,slot,now=new Date()) {
  const current=weekBooking(state,week,slot.id);
  if (current) return current;
  return replaceEntry(state,{id:weekBookingId(week,slot.id),type:BOOKING,week,slot,at:now.toISOString()});
}

export function settleWeekBooking(state,week,slot,eventId) {
  const entry=weekBooking(state,week,slot.id);
  if (!entry) throw Error('Не найдена отметка создания тренировки.');
  if (entry.eventId&&entry.eventId!==eventId) throw Error('Тренировка уже связана с другой карточкой расписания.');
  entry.eventId=eventId;
}

export function releaseWeekBooking(state,week,slotId) {
  const entry=weekBooking(state,week,slotId);
  if (entry&&!entry.eventId) state.events.splice(state.events.indexOf(entry),1);
}

function mostFrequent(samples,project) {
  const counts=new Map();
  for (const sample of samples) {
    const value=project(sample);
    const current=counts.get(value);
    counts.set(value,{value,count:(current?.count??0)+1,last:sample.start});
  }
  return [...counts.values()].sort((a,b)=>b.count-a.count||b.last.localeCompare(a.last))[0]?.value;
}

export function suggestWeeklySlots(entries) {
  const series=new Map();
  for (const {event,kind,clientId,coachId} of [...entries].sort((a,b)=>Date.parse(a.event.start)-Date.parse(b.event.start))) {
    const start=event.start, day=localDate(new Date(start)), time=timeAt(start);
    const week=scheduleMonday(day), index=weekday(day);
    const location=cleanLocation(event.location), minutes=Math.round((Date.parse(event.end)-Date.parse(start))/60000);
    if (!Object.hasOwn(SCHEDULE_TYPES,kind)||!location||location.length>180||minutes<15||minutes>180||event.cancelled||event.status==='cancelled'
        ||(kind==='group'?!key(coachId):!key(clientId))) continue;
    const groupKey=kind==='group'?locationKey(location)+'|'+(minutesAt(time)<720?'morning':'later'):clientId;
    const group=index+'|'+(kind==='group'?'group':'personal')+'|'+groupKey;
    const occurrences=series.get(group)??new Map();
    occurrences.set(week,{start,weekday:index,time,minutes,location,kind,clientId,coachId});
    series.set(group,occurrences);
  }
  const candidates=[...series.values()].flatMap(occurrences=>{
    if (occurrences.size<2) return [];
    const samples=[...occurrences.values()];
    const kind=mostFrequent(samples,sample=>sample.kind);
    const matching=samples.filter(sample=>sample.kind===kind);
    const time=mostFrequent(matching,sample=>sample.time);
    const minutes=mostFrequent(matching.filter(sample=>sample.time===time),sample=>sample.minutes);
    const {weekday,clientId}=matching.at(-1);
    const location=mostFrequent(matching,sample=>sample.location);
    const coachId=mostFrequent(matching,sample=>sample.coachId);
    const slot={id:id('slot'),kind,weekday,time,minutes,location,coachId,...(kind==='group'?{}:{clientId})};
    return [{slot,alternatives:matching.filter(sample=>sample.time!==time).reverse()}];
  });
  for (const candidate of candidates) {
    const {slot,alternatives}=candidate;
    const occupied=candidates.filter(other=>other!==candidate).map(other=>other.slot);
    if (!occupied.some(other=>templateSlotsOverlap(slot,other))) continue;
    const alternative=alternatives.find(({time,minutes})=>
      !occupied.some(other=>templateSlotsOverlap({...slot,time,minutes},other)));
    if (alternative) Object.assign(slot,{time:alternative.time,minutes:alternative.minutes,location:alternative.location});
  }
  return sortScheduleSlots(candidates.map(({slot})=>slot)).slice(0,80);
}

export function templateSlotsOverlap(a,b) {
  const startA=minutesAt(a.time),startB=minutesAt(b.time);
  return a.weekday===b.weekday&&startA<startB+b.minutes&&startB<startA+a.minutes
    &&(a.kind!=='group'&&b.kind!=='group'||a.coachId&&a.coachId===b.coachId||
      a.kind==='group'&&b.kind==='group'&&locationKey(a.location)===locationKey(b.location));
}

export function inspectWeekSlot(slot,day,entries) {
  const start=minuteKey(day,slot.time), end=start+slot.minutes;
  let existing, conflict;
  for (const {event,clientId,coachId} of entries) {
    if (event.cancelled||event.status==='cancelled') continue;
    const eventStart=minuteKey(localDate(new Date(event.start)),timeAt(event.start));
    const eventEnd=eventStart+Math.round((Date.parse(event.end)-Date.parse(event.start))/60000);
    if (eventStart>=end||start>=eventEnd) continue;
    const sameParticipant=slot.kind==='group'
      ? event.kind==='group'&&locationKey(slot.location)===locationKey(event.location)
      : event.kind!=='group'&&slot.clientId===clientId;
    if (start===eventStart&&sameParticipant) existing=event;
    if (sameParticipant||event.kind!=='group'&&slot.kind!=='group'||slot.coachId&&slot.coachId===coachId) conflict=event;
  }
  return {existing,conflict};
}
