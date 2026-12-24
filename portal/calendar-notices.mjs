import {athleteScheduleEntries} from '../src/calendar-ui.js';
import {localDate, TIMEZONE, validDate} from '../src/model-utils.js';

const time=new Intl.DateTimeFormat('ru-RU',{timeZone:TIMEZONE,day:'numeric',month:'long',hour:'2-digit',minute:'2-digit'});
const eventId=/^[A-Za-z0-9_-]{1,300}$/;
const digest=async input=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
  new TextEncoder().encode(input))),byte=>byte.toString(16).padStart(2,'0')).join('');

export function validateCalendar(value){
  const {from,through,events}=value??{};
  if (!validDate(from)||!validDate(through)||through<from||Date.parse(through)-Date.parse(from)>=100*86400000
    ||!Array.isArray(events)||events.length>800) throw Error('Invalid calendar coverage');
  const seen=new Set();
  return {from,through,events:events.map(item=>{
    const {id,start,end,kind,title,location,coachName,rosterCoachName,clientId,cancelled,bookingRequired}=item??{};
    if (!eventId.test(id||'')||seen.has(id)||!Number.isFinite(Date.parse(start))||Date.parse(end)<=Date.parse(start)
      || !Number.isFinite(Date.parse(end)) || !['group','personal',undefined].includes(kind)
      || typeof title!=='string'|| !title.trim() ||title.length>300 || typeof location!=='string'||location.length>300)
      throw Error('Invalid calendar event');
    const day=localDate(new Date(start));
    if (day<from||day>through) throw Error('Event outside calendar snapshot');
    seen.add(id);
    const result={id,start:new Date(start).toISOString(),end:new Date(end).toISOString(),title,location,cancelled:cancelled===true};
    if(kind==='group')return {...result,kind,coachName:String(coachName||'').slice(0,180),
      rosterCoachName:String(rosterCoachName||coachName||'').slice(0,180),bookingRequired:bookingRequired===true};
    return {...result,clientId:typeof clientId==='string'&&eventId.test(clientId)?clientId:undefined};
  })};
}

export async function calendarNotices({before,after,state,grants,snapshotKey,origin,clubOnly=false,now=new Date()}){
  if(!before)return [];
  const previous=new Map(before.events.map(event=>[event.id,event]));
  const changed=after.events.flatMap(next=>{
    const old=previous.get(next.id);
    if (!old||old.cancelled||(Date.parse(old.start)<+now&&Date.parse(next.start)<+now))return [];
    const moved=Date.parse(old.start)!==Date.parse(next.start)||Date.parse(old.end)!==Date.parse(next.end)||old.location!==next.location;
    return moved||next.cancelled?[{old,next}]:[];
  });
  const changes=[];
  for(const grant of grants){
    if(state.clients[grant.clientId]?.status!=='Активный')continue;
    const events=changed.map(({old})=>old);
    const visible=new Set(clubOnly ? events.filter(event=>event.kind==='group').map(event=>event.id)
      : athleteScheduleEntries(state,grant.clientId,events).map(({event})=>event.id));
    for(const {old,next} of changed){
      if(!visible.has(old.id))continue;
      const subject=next.cancelled?'Тренировка THE.TRAIL отменена':'Изменилось расписание THE.TRAIL';
      const was=[time.format(new Date(old.start)),old.location].filter(Boolean).join(' · ');
      const will=[time.format(new Date(next.start)),next.location].filter(Boolean).join(' · ');
      const note=next.cancelled?'Отменена тренировка: '+was+'.':'Было: '+was+'. Теперь: '+will+'.';
      changes.push({id:await digest([grant.user,old.id,snapshotKey,will,subject].join('|')),
        user:grant.user,grantedAt:grant.grantedAt,subject,body:note+'\n\nОткрыть календарь: '+origin+'/#calendar'});
    }
  }
  return changes;
}

export function resendTransport({token,from,fetcher=fetch}){
  return async message=>{
    const response=await fetcher('https://api.resend.com/emails',{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','Idempotency-Key':message.id},
      body:JSON.stringify({from,to:[message.email],subject:message.subject,text:message.body})});
    if(!response.ok)throw Error('Calendar notification provider returned '+response.status);
  };
}

export async function deliverCalendarNotices({claim,complete,send}){
  const batch=await claim();
  let sent=0;
  for(const message of batch){
    try {await send(message);await complete(message.id,true);sent++;}
    catch {await complete(message.id,false);}
  }
  return sent;
}
