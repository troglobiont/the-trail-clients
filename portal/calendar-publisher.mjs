import {calendarNotices,deliverCalendarNotices,validateCalendar} from './calendar-notices.mjs';
import {clientsState} from './model.mjs';

export function calendarPublisher({rpc,owner,origin,send}){
  const call=(name,input={})=>rpc('trail_athlete_portal_'+name,{p_owner:owner,...input});
  return {
    async publish(raw){
      const next=validateCalendar(raw);
      for(let attempt=0;attempt<4;attempt++){
        const source=await call('calendar_input');
        if(!source)throw Error('Calendar owner missing');
        const before=source.calendar;
        const notices=await calendarNotices({before,after:next,state:clientsState(source),
          grants:source.grants,snapshotKey:before?.checkedAt,origin});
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
