import {calendarNotices,deliverCalendarNotices,validateCalendar} from './calendar-notices.mjs';
import {clientsState} from './model.mjs';
import {localDate} from '../src/model-utils.js';

// Google may return a cancelled event with only its ID, or omit it from a complete list.
export function reconcileClubCalendar(previous, next, now=new Date()){
  const active=new Set(next.events.map(event=>event.id));
  const cancelled=new Set(next.cancelledIds);
  const events=[...next.events];
  for(const old of previous?.events??[]){
    if(old.kind!=='group'||active.has(old.id)||old.id.startsWith('beta-'))continue;
    const day=localDate(new Date(old.start));
    if(day<next.from||day>next.through)continue;
    if(old.cancelled||cancelled.has(old.id)||Date.parse(old.start)>+now)
      events.push({...old,cancelled:true});
  }
  return {from:next.from,through:next.through,events};
}

export function calendarPublisher({rpc,owner,origin,send}){
  const call=(name,input={})=>rpc('trail_athlete_portal_'+name,{p_owner:owner,...input});
  return {
    async publish(raw,{clubOnly=false,initial=false}={}){
      const incoming=validateCalendar(raw);
      if(clubOnly&&(!Array.isArray(raw.cancelledIds)||incoming.events.some(e=>e.kind!=='group')))
        throw Error('Invalid club feed');
      for(let attempt=0;attempt<4;attempt++){
        const source=await call('calendar_input');
        if(!source)throw Error('Calendar owner missing');
        const before=source.calendar;
        const next=clubOnly?reconcileClubCalendar(before,{...incoming,cancelledIds:raw.cancelledIds}):incoming;
        const notices=initial?[]:await calendarNotices({before,after:next,state:clientsState(source),
          grants:source.grants,snapshotKey:before?.checkedAt,origin,clubOnly});
        const saved=await call('calendar_commit',{p_revision:source.revision,p_previous:before?.checkedAt??null,
          p_from:next.from,p_through:next.through,p_events:next.events,p_notices:notices});
        if(saved)return;
      }
      throw Error('Calendar changed during publishing');
    },
    deliver(){
      return deliverCalendarNotices({claim:()=>call('notices_claim'),send,
        complete:(id,delivered)=>call('notices_complete',{p_notice:id,p_delivered:delivered})});
    },
  };
}
