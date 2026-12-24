import {localDate,addDays} from '../src/model-utils.js';
import {calendarEvent,calendarRange,createGoogleTokenProvider} from './calendar-edge.js';

// Only the isolated beta Worker may consume this projection.
export async function clubCalendarFeed(request, {readEvents, tokenHash, now=new Date()}) {
  const headers={'Cache-Control':'no-store','Content-Type':'application/json'};
  const deny=()=>new Response(null,{status:401,headers});
  const token=request.headers.get('x-trail-feed-token');
  if(request.method!=='GET'||!token||!tokenHash||token.length>128)return deny();
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token));
  const hash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
  if(hash!==tokenHash)return deny();
  const today=localDate(now);
  const from=addDays(today,-((new Date(today).getUTCDay()+6)%7)),through=addDays(from,27);
  const events=[],cancelledIds=[];
  for(const raw of await readEvents(from,addDays(through,1))){
    if(!raw.id)throw Error('Incomplete calendar');
    if(raw.status!=='cancelled'&&!/^группа\s*·/iu.test(raw.summary?.trim()||''))continue;
    const eventDigest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token+'|'+raw.id));
    const id=Array.from(new Uint8Array(eventDigest),b=>b.toString(16).padStart(2,'0')).join('');
    if(raw.status==='cancelled'){cancelledIds.push(id);continue;}
    const event=calendarEvent(raw,'club',true);
    if(event?.kind!=='group')continue;
    const {start,end,location,coachName}=event;
    events.push({id,start,end,location,coachName,kind:'group',title:'Групповая тренировка'});
  }
  return Response.json({from,through,events,cancelledIds},{headers});
}

export function clubCalendarReader(settings,request=(...args)=>fetch(...args)){
  const send=(url,options)=>request(url,{...options,redirect:'error',signal:AbortSignal.timeout(10000)});
  const token=createGoogleTokenProvider(send);
  return async (from,to)=>{
    const {account,calendarId}=JSON.parse(settings());
    const events=[];
    let page;
    for(let i=0;i<20;i++){
      const params=new URLSearchParams({...calendarRange({from,to}),singleEvents:'true',showDeleted:'true',
        maxResults:'250',fields:'nextPageToken,items(id,summary,start,end,location,status)',...(page&&{pageToken:page})});
      const url='https://www.googleapis.com/calendar/v3/calendars/'+encodeURIComponent(calendarId)+'/events?'+params;
      const response=await send(url,{headers:{Authorization:'Bearer '+await token(account,false)}});
      if(!response.ok)throw Error('Calendar unavailable');
      const result=await response.json();
      if(!Array.isArray(result.items))throw Error('Incomplete calendar');
      events.push(...result.items);
      page=result.nextPageToken;
      if(!page)return events;
    }
    throw Error('Too many pages');
  };
}
