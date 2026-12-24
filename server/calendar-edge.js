// Supabase Edge Function `trail-calendar`, scoped to the configured club calendar.
// Google credentials stay in server secrets; callers use their existing app login.
const cors = {'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization, apikey, content-type',
  'Access-Control-Allow-Methods':'POST, OPTIONS','Cache-Control':'no-store','Content-Type':'application/json'};
const responseHeaders={...cors,'X-Trail-Calendar-Revision':'2026-12-21.1'};
const fields = 'id,summary,start,end,location,status,colorId,description,extendedProperties,recurringEventId,recurrence,attendees(self),etag';
const encoder = new TextEncoder();
const base64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/u,'');
const encodeJSON = value => base64url(encoder.encode(JSON.stringify(value)));
const zone='Europe/Belgrade';
const localFormat=new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
const localStamp=value=>localFormat.format(new Date(value)).replace(' ','T');
const dayShift=(day,days)=>new Date(Date.parse(day)+days*86400000).toISOString().slice(0,10);
const changeError=(status,message)=>Object.assign(Error(message),{status,calendarAction:true});
const draftLine='Статус назначения: предварительное';
const approvedLine='Статус назначения: утверждено';
const colorForCoach=name=>{
  const words=name.toLocaleLowerCase('ru').split(/\s+/u);
  return words.includes('алексей')?'6':words.includes('сергей')?'10':undefined;
};
function staffingFields(place,coach,status,description=''){
  const note=description.split('\n').filter(line=>line!==draftLine&&line!==approvedLine&&!/^Тип: групповая тренировка\. Тренер: .*\.$/u.test(line)).join('\n').trim();
  return {summary:'Группа · '+place+' · '+coach,
    description:['Тип: групповая тренировка. Тренер: '+coach+'.',status==='draft'?draftLine:status==='approved'?approvedLine:'',note].filter(Boolean).join('\n')};
}

function localInstant(stamp) {
  let time = Date.parse(stamp+'Z');
  const target = time;
  for (let i=0;i<3;i++) {
    const difference = target-Date.parse(localStamp(time)+'Z');
    time += difference;
    if (!difference)return time;
  }
  throw changeError(400,'В это время часы переводятся. Выбери другое время.');
}
const midnight=day=>new Date(localInstant(day+'T00:00:00')).toISOString();

function timedFields(day,time,duration){
  const stamp=day+'T'+time;
  const start=localInstant(stamp);
  if(localStamp(start-3600000)===stamp||localStamp(start+3600000)===stamp)
    throw changeError(400,'В это время часы переводятся. Выбери другое время.');
  const field=value=>({dateTime:new Date(value).toISOString(),timeZone:zone});
  return {start:field(start),end:field(start+duration)};
}

export function calendarRange({from,to}) {
  for (const day of [from,to]) if (typeof day!=='string' || !/^\d{4}-\d{2}-\d{2}$/u.test(day)
      || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0,10)!==day) throw Error('Проверь даты расписания');
  const days = (Date.parse(to)-Date.parse(from))/86400000;
  if (days<=0 || days>31) throw Error('Выбери период не длиннее месяца');
  return {timeMin:midnight(from),timeMax:midnight(to)};
}

export function calendarEvent(raw,calendar,includeGroups=false) {
  const title = raw.summary?.trim() || '';
  const group = includeGroups && title.match(/^группа\s*·\s*([^·]+?)\s*·\s*([^·]+)$/iu);
  if (raw.status==='cancelled' || !raw.id || !Number.isFinite(Date.parse(raw.start?.dateTime))
      || !Number.isFinite(Date.parse(raw.end?.dateTime))) return null;
  if (!group && !/^персональная\s*·[^·]+·\s*сергей$/iu.test(title)) return null;
  const eid = base64url(encoder.encode(raw.id+' '+calendar));
  const url='https://calendar.google.com/calendar/event?eid='+eid;
  if (group) return {id:raw.id,title,start:raw.start.dateTime,end:raw.end.dateTime,location:raw.location||group[1].trim(),
    kind:'group',coachName:group[2].trim(),rosterCoachName:raw.extendedProperties?.private?.trailRosterCoach||group[2].trim(),
    ...(raw.description?.split('\n').includes(draftLine)&&{assignmentStatus:'draft'}),
    ...(raw.description?.split('\n').includes(approvedLine)&&{assignmentStatus:'approved'}),
    ...(raw.colorId&&{colorId:raw.colorId}),
    ...(raw.extendedProperties?.private?.trailGroupCopy&&{copiedWeek:raw.extendedProperties.private.trailGroupCopy}),
    canEdit:Boolean(raw.etag&&!raw.recurrence),url};
  const properties=raw.extendedProperties?.private;
  const copySource=properties?.trailOutdoorCopySource??properties?.trailGymCopySource;
  const copyWeek=properties?.trailOutdoorCopyWeek??properties?.trailGymCopyWeek;
  return {id:raw.id,title,start:raw.start.dateTime,end:raw.end.dateTime,location:raw.location||'',
    clientId:properties?.trailClientId||null,...(properties?.trailPremiumServiceId&&{premiumServiceId:properties.trailPremiumServiceId}),...(copySource&&{copySource}),...(copyWeek&&{copyWeek}),
    canEdit:Boolean(raw.etag && !raw.recurrence),canAlign:!Boolean(raw.attendees?.length || raw.recurringEventId || raw.recurrence),
    url};
}

const slot=({start,location})=>localStamp(start)+'|'+location.trim().toLowerCase().replace(/\s+/gu,' ');
const label=value=>typeof value==='string'&&/^[^·\r\n]{1,180}$/u.test(value)&&Boolean(value.trim());
const eventId=value=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,300}$/u.test(value);
const clientKey=value=>eventId(value)&&value.length<=180;
const validLocation=value=>typeof value==='string'&&value.trim().length<=180&&!/[\r\n]/u.test(value);
const gymPlace=value=>!/^улица\s*·/iu.test(value)&&/\bgym\b|mega\s*gym|teretana|(^|\s)зал(\s|$)|fitness|фитнес/iu.test(value);
const outdoorPlace=value=>!gymPlace(value)&&/кал[еи]мегдан|kalemegdan|улица|outdoor|\bpark\b|парк|ада циганлия|ada ciganlija/iu.test(value);
const personalTitle=name=>'Персональная · '+name.trim()+' · Сергей';
const normalizedName=title=>title.split('·')[1]?.trim().toLowerCase().replaceAll('ё','е').split(/\s+/u).sort().join(' ');
const sameClient=(event,clientId,title)=>event.kind!=='group'&&(event.clientId?event.clientId===clientId:
  Boolean(normalizedName(event.title))&&normalizedName(event.title)===normalizedName(title));
const sameSlot=(event,timing,location)=>Date.parse(event.start)===Date.parse(timing.start.dateTime)
  &&Date.parse(event.end)===Date.parse(timing.end.dateTime)&&event.location===location;
const overlaps=(event,timing)=>Date.parse(event.start)<Date.parse(timing.end.dateTime)&&Date.parse(event.end)>Date.parse(timing.start.dateTime);
const sergeyEvents=events=>events.filter(event=>event.kind!=='group'||/(^|[^\p{L}])сергей([^\p{L}]|$)/iu.test(event.coachName));
const missing=response=>[404,410].includes(response.status);
const stale=response=>missing(response)||response.status===412;
const updates={sendUpdates:'none'};
const personalCopyActions=['preview-gym-week','publish-gym-week','preview-personal-week','publish-personal-week'];
const personalActions=['align-personal','edit-personal','cancel-personal','book-personal','book-task',...personalCopyActions];

async function stableId(key,length=40){
  const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(key)));
  return Array.from(bytes.slice(0,length/2),byte=>byte.toString(16).padStart(2,'0')).join('');
}

function personalTimes({day,time,minutes},minimum=1,maximum=1440){
  try{calendarRange({from:day,to:dayShift(day,1)});}
  catch{throw changeError(400,'Проверь дату тренировки');}
  if(typeof time!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/u.test(time))throw changeError(400,'Проверь время тренировки');
  if(!Number.isInteger(minutes)||minutes<minimum||minutes>maximum)throw changeError(400,'Проверь длительность тренировки');
  return timedFields(day,time+':00',minutes*60000);
}

function personalBody(id,clientName,location,timing,properties){
  return {id,summary:personalTitle(clientName),location,description:'Тип: персональная тренировка. Тренер: Сергей.',colorId:'10',
    ...timing,extendedProperties:{private:properties}};
}

function requireCalendarWrite(response){
  if(response.status===403)throw changeError(403,'У календаря клуба пока нет разрешения на изменение событий');
  if(!response.ok)throw Error('Calendar write failed');
}

async function changePersonal({input,calendarId,google,now}){
  const {action,eventId:id}=input;
  if(!eventId(id))throw changeError(400,'Проверь тренировку');
  const align=action==='align-personal',cancel=action==='cancel-personal';
  if(align&&(!clientKey(input.clientId)||!label(input.clientName)||typeof input.expectedTitle!=='string'))
    throw changeError(400,'Проверь клиента и тренировку');
  const path='/'+id;
  const response=await google(path,{fields});
  const conflict=()=>changeError(409,'Тренировка изменилась в Google Календаре. Обнови расписание.');
  if(missing(response)){
    if(cancel)return {status:'cancelled'};
    if(align)return {status:'skipped'};
    throw conflict();
  }
  if(!response.ok)throw Error('Calendar read failed');
  const raw=await response.json(),event=calendarEvent(raw,calendarId);
  if(cancel&&raw.status==='cancelled')return {status:'cancelled'};
  let body;
  if(align){
    const title=personalTitle(input.clientName);
    if(event?.title===title&&event.clientId===input.clientId)return {status:'unchanged'};
    if(!event?.canAlign||!raw.etag||event.title!==input.expectedTitle||event.clientId&&event.clientId!==input.clientId)
      return {status:'skipped'};
    body={summary:title,extendedProperties:{private:{...raw.extendedProperties?.private,trailClientId:input.clientId}}};
  }else{
    if(!event?.canEdit)throw changeError(400,'Открой тренировку в Google Календаре, чтобы изменить её.');
    if(!cancel){
      if(!validLocation(input.location))throw changeError(400,'Проверь место тренировки');
      body={...personalTimes(input),location:input.location.trim()};
      const changeClient=Object.hasOwn(input,'clientId'),changePremium=Object.hasOwn(input,'premiumServiceId');
      if(changeClient&&(!clientKey(input.clientId)||!label(input.clientName))||
        changePremium&&input.premiumServiceId!==null&&!clientKey(input.premiumServiceId))throw changeError(400,'Проверь клиента и тариф');
      const title=changeClient?personalTitle(input.clientName):event.title;
      const clientId=changeClient?input.clientId:event.clientId;
      const premiumServiceId=changePremium?input.premiumServiceId:event.premiumServiceId??null;
      const replaced=title!==event.title||clientId!==event.clientId;
      const changedBenefit=premiumServiceId!==(event.premiumServiceId??null);
      if(sameSlot(event,body,body.location)&&!replaced&&!changedBenefit)return {event};
      if(changeClient||changePremium){
        if(input.expected?.title!==event.title||(input.expected?.clientId??null)!==(event.clientId??null)||
          (input.expected?.premiumServiceId??null)!==(event.premiumServiceId??null))throw conflict();
        if(replaced&&(Date.parse(event.start)<=now()||Date.parse(body.start.dateTime)<=now()||raw.attendees?.length))
          throw changeError(400,'Клиента можно заменить в предстоящей тренировке без приглашённых участников.');
        if(premiumServiceId&&!clientId)throw changeError(400,'Выбери клиента для занятия Премиум');
        const properties={...raw.extendedProperties?.private,trailClientId:clientId,trailPremiumServiceId:premiumServiceId};
        if(replaced)properties.trailTaskId=null;
        body={...body,summary:title,extendedProperties:{private:properties}};
      }
    }
    if(!['start','end'].every(key=>Date.parse(event[key])===Date.parse(input.expected?.[key]))
        ||event.location!==input.expected?.location)throw conflict();
  }
  const changed=await google(path,{...updates,...(!cancel&&!align&&{fields})},
    {method:cancel?'DELETE':'PATCH',body,etag:raw.etag,write:true});
  if(cancel&&missing(changed))return {status:'cancelled'};
  if(align&&stale(changed))return {status:'skipped'};
  if(stale(changed))throw conflict();
  requireCalendarWrite(changed);
  if(cancel)return {status:'cancelled'};
  if(align)return {status:'changed'};
  const saved=calendarEvent(await changed.json(),calendarId);
  if(!saved)throw conflict();
  return {event:saved};
}

async function bookPersonal({input,calendarId,google,listEvents,now}){
  const {action,clientId,clientName,bookingId,taskId,kind,completed,premiumServiceId}=input;
  const task=action==='book-task';
  const matchesPlace=kind==='gym'?gymPlace:kind==='outside'?outdoorPlace:null;
  if(!clientKey(clientId)||!clientKey(task?taskId:bookingId)||!label(clientName)||!validLocation(input.location)
      ||(!task&&!matchesPlace?.(input.location.trim()))||premiumServiceId!=null&&(task||!clientKey(premiumServiceId)))throw changeError(400,'Проверь клиента и место тренировки.');
  const location=input.location.trim();
  const timing=personalTimes(input,15,180),start=Date.parse(timing.start.dateTime),end=Date.parse(timing.end.dateTime),current=now();
  if(!task){
    if(completed===true&&end>current)throw changeError(400,'Подтвердить проведение можно после окончания тренировки.');
    if(completed!==true&&start<=current)throw changeError(400,end<=current?'Подтверди, что тренировка состоялась.':
      'Добавить состоявшуюся тренировку можно после её окончания.');
  }
  // Match IDs written by the previous calendar service, including its UTC suffix.
  const when=timing.start.dateTime.replace('.000Z','+00:00');
  const id=task?await stableId(clientId+':'+taskId,32):await stableId(`${kind}-booking\n${bookingId}\n${clientId}\n${when}`);
  const body=personalBody(id,clientName,location,timing,{trailClientId:clientId,...(task&&{trailTaskId:taskId}),...(premiumServiceId&&{trailPremiumServiceId:premiumServiceId})});
  const receipt=(event,status)=>{
    const linked=task?event?.clientId===clientId:event&&sameClient(event,clientId,body.summary);
    if(linked&&sameSlot(event,timing,location)&&(event.premiumServiceId??null)===(premiumServiceId??null))return {event,...(!task&&{status})};
    throw changeError(409,task?'Для задачи уже есть тренировка с другим временем. Проверь календарь.':
      'На это время у Сергея уже есть занятие. Выбери другой час или измени существующую встречу.');
  };
  if(!task){
    const occupied=sergeyEvents(await listEvents({timeMin:timing.start.dateTime,timeMax:timing.end.dateTime},true))
      .find(event=>overlaps(event,timing));
    if(occupied)return receipt(occupied,'existing');
  }
  const response=await google('',{...updates,fields},{method:'POST',body,write:true});
  if(response.status===409){
    const existing=await google('/'+id,{fields});
    const raw=existing.ok?await existing.json():null;
    if(!task&&(missing(existing)||raw?.status==='cancelled'))
      throw changeError(409,'Этот слот ранее отменён. Выбери другое время или восстанови встречу в календаре.');
    if(!existing.ok)throw Error('Calendar read failed');
    return receipt(calendarEvent(raw,calendarId),'existing');
  }
  requireCalendarWrite(response);
  return receipt(calendarEvent(await response.json(),calendarId),'created');
}

async function copyPersonalWeek({input,calendarId,list,google,now}){
  const {from,rows,action}=input,preview=action.startsWith('preview-');
  const kind=action.endsWith('-gym-week')?'gym':input.kind;
  const matchesPlace=kind==='gym'?gymPlace:kind==='outside'?outdoorPlace:null;
  if(!matchesPlace)throw changeError(400,'Выбери «Зал» или «Улица».');
  const today=localStamp(now()).slice(0,10);
  const monday=dayShift(today,-((new Date(today).getUTCDay()+6)%7));
  if(from!==monday&&from!==dayShift(monday,7))throw changeError(400,'Выбери эту или следующую неделю.');
  if(!preview){
    if(!Array.isArray(rows)||!rows.length||rows.length>80||rows.some(item=>!eventId(item?.sourceId)||!clientKey(item.clientId)
        ||!label(item.clientName)||!['sourceStart','sourceEnd','sourceLocation','sourceTitle'].every(key=>typeof item[key]==='string')
        ||(item.allowSameDay!==undefined&&typeof item.allowSameDay!=='boolean')))
      throw changeError(400,'Проверь список тренировок и клиентов.');
    if(new Set(rows.map(item=>item.sourceId)).size!==rows.length)throw changeError(400,'Исходная тренировка повторяется.');
  }
  const previous=dayShift(from,-7),next=dayShift(from,7);
  const [previousEvents,targetEvents]=await Promise.all([list(previous,from,false),list(from,next,true)]);
  const source=previousEvents.filter(event=>matchesPlace(event.location)&&localStamp(event.start).slice(0,10)>=previous);
  const target=sergeyEvents(targetEvents);
  if(preview)return {source,target};
  const sources=new Map(source.map(event=>[event.id,event]));
  const last=Date.parse(midnight(next));
  const results=[];
  for(const item of rows){
    const sourceEvent=sources.get(item.sourceId);
    let status='source-changed';
    if(sourceEvent&&(!sourceEvent.clientId||sourceEvent.clientId===item.clientId)&&sourceEvent.title===item.sourceTitle
        &&sameSlot(sourceEvent,{start:{dateTime:item.sourceStart},end:{dateTime:item.sourceEnd}},item.sourceLocation)){
      status=await copyPersonalSlot({item,from,next,last,target,calendarId,google,now,kind,matchesPlace});
    }
    results.push({sourceId:item.sourceId,status});
  }
  return {results};
}

async function copyPersonalSlot({item,from,next,last,target,calendarId,google,now,kind,matchesPlace}){
  let timing;
  try{timing=personalTimes(item);}catch{return 'invalid-slot';}
  const start=Date.parse(timing.start.dateTime);
  if(item.day<from||item.day>=next||start<=now()||Date.parse(timing.end.dateTime)>last||!validLocation(item.location)
      ||!matchesPlace(item.location.trim()))return 'invalid-slot';
  const title=personalTitle(item.clientName);
  const isCopy=event=>event.copySource===item.sourceId&&event.copyWeek===from;
  const clientMeetings=target.filter(event=>sameClient(event,item.clientId,title)&&matchesPlace(event.location));
  if(target.some(isCopy)||clientMeetings.some(event=>Date.parse(event.start)===start))return 'existing';
  if(target.some(event=>overlaps(event,timing)))return 'overlap';
  if(!item.allowSameDay&&clientMeetings.some(event=>localStamp(event.start).slice(0,10)===item.day))return 'same-day';
  const id=await stableId(`${kind}-week\n${calendarId}\n${from}\n${item.sourceId}`);
  const copyFields=kind==='gym'?{trailGymCopySource:item.sourceId,trailGymCopyWeek:from}:
    {trailOutdoorCopySource:item.sourceId,trailOutdoorCopyWeek:from};
  const body=personalBody(id,item.clientName,item.location.trim(),timing,{trailClientId:item.clientId,...copyFields});
  try{
    const response=await google('',{...updates,fields:'id'},{method:'POST',body,write:true});
    if(response.ok){target.push(calendarEvent(body,calendarId));return 'created';}
    if(response.status!==409)return 'failed';
    const existing=await google('/'+id,{fields});
    if(existing.status===410)return 'existing';
    if(!existing.ok)return 'failed';
    const raw=await existing.json(),event=calendarEvent(raw,calendarId);
    if(raw.status==='cancelled')return 'existing';
    if(event&&isCopy(event)){target.push(event);return 'existing';}
    return 'failed';
  }catch{return 'failed';}
}

async function copyGroupWeek({input,calendarId,list,google,now}){
  const {from,coaches=[]}=input;
  try{calendarRange({from,to:dayShift(from,7)});}
  catch{throw changeError(400,'Проверь неделю расписания');}
  if(new Date(from+'T12:00:00Z').getUTCDay()!==1||from<=localStamp(now()).slice(0,10))
    throw changeError(400,'Выбери будущую неделю, начиная с понедельника');
  if(!Array.isArray(coaches)||coaches.length>40||coaches.some(item=>!eventId(item?.id)||!label(item.coachName)
      ||item.status!==undefined&&!['draft','approved'].includes(item.status)))
    throw changeError(400,'Проверь список ответственных тренеров');
  const coachAssignments=new Map(coaches.map(item=>[item.id,item]));
  const [previous,target]=await Promise.all([list(dayShift(from,-7),from,true),list(from,dayShift(from,7),true)]);
  const groups=previous.filter(e=>e.kind==='group'&&localStamp(e.start).slice(0,10)>=dayShift(from,-7));
  if(groups.length>40)throw changeError(400,'В предыдущей неделе больше 40 групповых встреч');
  if(groups.length){
    const access=await google('',{maxResults:'1',fields:'accessRole'},{write:true});
    if(access.status===403||access.ok&&!['writer','owner'].includes((await access.json()).accessRole))
      throw changeError(403,'У календаря клуба пока нет разрешения на изменение событий');
    if(!access.ok)throw Error('Calendar write access check failed');
  }
  const occupied=new Set(target.filter(e=>e.kind==='group').map(slot));
  const result={created:0,skipped:0,failed:0,sourceCount:groups.length};
  const copies=[];
  for(const group of groups){
    try{
      const start=localStamp(group.start),day=dayShift(start.slice(0,10),7);
      const duration=Date.parse(group.end)-Date.parse(group.start);
      if(duration<=0)throw Error('Invalid duration');
      const timing=timedFields(day,start.slice(11),duration);
      const position=slot({start:timing.start.dateTime,location:group.location});
      if(occupied.has(position)){result.skipped++;continue;}
      occupied.add(position);
      const bytes=await crypto.subtle.digest('SHA-256',encoder.encode(calendarId+'\n'+from+'\n'+group.id));
      const id=Array.from(new Uint8Array(bytes).slice(0,20),b=>b.toString(16).padStart(2,'0')).join('');
      const assignment=coachAssignments.get(group.id);
      const coach=assignment?.coachName.trim()||group.coachName;
      const status=assignment?.status||group.assignmentStatus;
      const colorId=colorForCoach(coach)??(coach===group.coachName?group.colorId:undefined);
      copies.push({id,...staffingFields(group.title.split('·')[1].trim(),coach,status),...(colorId&&{colorId}),location:group.location,
        ...timing,extendedProperties:{private:{trailGroupCopy:from,trailRosterCoach:group.rosterCoachName}}});
    }catch{result.failed++;}
  }
  for(let index=0;index<copies.length;index+=4){
    await Promise.all(copies.slice(index,index+4).map(async body=>{
      try{
        const answer=await google('',{sendUpdates:'none',fields:'id'},{method:'POST',body,write:true});
        if(answer.ok){result.created++;return;}
        if(answer.status===409){
          const existing=await google('/'+body.id,{fields:'id,status,extendedProperties'});
          if(existing.status===410){result.skipped++;return;}
          if(existing.ok){
            const raw=await existing.json();
            if(raw.status==='cancelled'||raw.extendedProperties?.private?.trailGroupCopy===from){result.skipped++;return;}
          }
        }
        result.failed++;
      }catch{result.failed++;}
    }));
  }
  return result;
}

async function bookGroup({input,calendarId,listEvents,google,now}){
  const {bookingId,coachName}=input;
  if(!clientKey(bookingId)||!label(coachName)||!label(input.location)||gymPlace(input.location))
    throw changeError(400,'Выбери тренера и место групповой тренировки.');
  const coach=coachName.trim(),location=input.location.trim();
  const timing=personalTimes(input,15,180);
  if(Date.parse(timing.start.dateTime)<=now())throw changeError(400,'Выбери время в будущем.');
  const position=slot({start:timing.start.dateTime,location});
  const receive=(event,status)=>{
    if(event?.kind==='group'&&event.coachName===coach&&sameSlot(event,timing,location))return {event,status};
    throw changeError(409,'Этот групповой слот уже занят. Проверь расписание.');
  };
  const existing=(await listEvents({timeMin:timing.start.dateTime,timeMax:timing.end.dateTime},true))
    .find(event=>event.kind==='group'&&slot(event)===position);
  if(existing)return receive(existing,'existing');
  const id=await stableId('group-booking\n'+calendarId+'\n'+position+'\n'+bookingId);
  const colorId=colorForCoach(coach);
  const body={id,...staffingFields(location,coach,'approved'),location,...timing,...(colorId&&{colorId})};
  const response=await google('',{...updates,fields},{method:'POST',body,write:true});
  if(response.status===409){
    const current=await google('/'+id,{fields});
    if(current.ok)return receive(calendarEvent(await current.json(),calendarId,true),'existing');
    throw changeError(409,'Этот слот ранее изменили или отменили. Проверь расписание.');
  }
  requireCalendarWrite(response);
  return receive(calendarEvent(await response.json(),calendarId,true),'created');
}

async function editGroupEvent({input,calendarId,google,now}){
  const {action,id,expected}=input;
  if(!eventId(id)||!expected)throw changeError(400,'Не найдена групповая тренировка');
  const path='/'+encodeURIComponent(id);
  const response=await google(path,{fields});
  const conflict=()=>changeError(409,'Встреча изменилась в Google Календаре. Обнови расписание.');
  if(action==='cancel-group'&&[404,410].includes(response.status))return {cancelled:true};
  if([404,410].includes(response.status))throw conflict();
  if(!response.ok)throw Error('Calendar request failed');
  const raw=await response.json();
  const current=calendarEvent(raw,calendarId,true);
  if(action==='cancel-group'&&raw.status==='cancelled')return {cancelled:true};
  if(current?.kind!=='group'||!current.canEdit||Date.parse(current.start)<=now())
    throw changeError(409,'Можно изменить только предстоящую групповую встречу');
  const duration=Date.parse(current.end)-Date.parse(current.start);
  let body;
  if(action==='move-group'||action==='edit-group'){
    try{calendarRange({from:input.day,to:dayShift(input.day,1)});}
    catch{throw changeError(400,'Проверь дату тренировки');}
    if(typeof input.time!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/u.test(input.time))
      throw changeError(400,'Проверь время тренировки');
    body=timedFields(input.day,input.time+':00',duration);
    if(Date.parse(body.start.dateTime)<=now())throw changeError(400,'Выбери дату и время в будущем');
    if(action==='move-group'&&Date.parse(body.start.dateTime)===Date.parse(current.start))return {event:current};
  }
  const place=action==='edit-group'?input.location:current.title.split('·')[1].trim();
  if(action==='edit-group'){
    if(!label(place))throw changeError(400,'Укажи место тренировки');
    body.location=place.trim();
    body.summary='Группа · '+body.location+' · '+current.coachName;
  }
  if(action==='assign-group'||action==='edit-group'&&input.coachName!==undefined){
    if(!label(input.coachName)||!['draft','approved'].includes(input.status))
      throw changeError(400,'Проверь тренера и статус назначения');
    const coach=input.coachName.trim();
    body={...body,...staffingFields(place.trim(),coach,input.status,raw.description)};
    const colorId=colorForCoach(coach);
    if(colorId)body.colorId=colorId;
    else if(coach!==current.coachName)body.colorId=null;
    body.extendedProperties={private:{...raw.extendedProperties?.private,trailRosterCoach:current.rosterCoachName}};
    if(action==='assign-group'&&current.coachName===coach&&current.assignmentStatus===input.status&&(!colorId||current.colorId===colorId))
      return {event:current};
  }
  if(['start','end','location'].some(key=>expected[key]!==current[key])
      ||['assign-group','edit-group'].includes(action)&&expected.coachName!==current.coachName)throw conflict();
  const changed=await google(path,{sendUpdates:'none',...(body&&{fields})},{method:body?'PATCH':'DELETE',body,etag:raw.etag,write:true});
  if(action==='cancel-group'&&[404,410].includes(changed.status))return {cancelled:true};
  if([404,410,412].includes(changed.status))throw conflict();
  if(changed.status===403)throw changeError(403,'У календаря клуба пока нет разрешения на изменение событий');
  if(!changed.ok)throw Error('Calendar write failed');
  return body?{event:calendarEvent(await changed.json(),calendarId,true)}:{cancelled:true};
}

export function createGoogleTokenProvider(send,now=Date.now) {
  const tokens=new Map(),renewals=new Map();
  async function googleToken(account,write) {
    const token=tokens.get(write);
    if (token?.expires>now()+60000) return token.value;
    if (renewals.has(write)) return renewals.get(write);
    const renewing = (async()=>{
      const issued = Math.floor(now()/1000);
      const claims = {iss:account.client_email,scope:'https://www.googleapis.com/auth/calendar.events'+(write?'':'.readonly'),
        aud:'https://oauth2.googleapis.com/token',iat:issued,exp:issued+3600};
      const unsigned = encodeJSON({alg:'RS256',typ:'JWT'})+'.'+encodeJSON(claims);
      const pem = account.private_key.replace(/-----[^-]+-----|\s/gu,'');
      const bytes = Uint8Array.from(atob(pem),character=>character.charCodeAt(0));
      const key = await crypto.subtle.importKey('pkcs8',bytes,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);
      const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5',key,encoder.encode(unsigned));
      const response = await send('https://oauth2.googleapis.com/token',{method:'POST',
        body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion:unsigned+'.'+base64url(new Uint8Array(signature))})});
      if (!response.ok) throw Error('Google Календарь временно недоступен');
      const data = await response.json();
      if (!data.access_token || !Number.isFinite(data.expires_in)) throw Error('Не удалось подключиться к Google Календарю');
      tokens.set(write,{value:data.access_token,expires:now()+data.expires_in*1000});
      return data.access_token;
    })().finally(()=>renewals.delete(write));
    renewals.set(write,renewing);
    return renewing;
  }
  return googleToken;
}

export function createCalendarHandler({env,fetch:request=fetch,now=Date.now}) {
  const reply = (status,value) => new Response(JSON.stringify(value),{status,headers:responseHeaders});
  const send = (url,options={}) => request(url,{...options,signal:AbortSignal.timeout(15000)});
  const googleToken=createGoogleTokenProvider(send,now);
  return async request => {
    if (request.method==='OPTIONS') return new Response(null,{status:204,headers:responseHeaders});
    if (request.method!=='POST') return reply(405,{error:'Нужен POST-запрос'});
    const authorization = request.headers.get('Authorization');
    if (!/^Bearer [\w.-]+$/u.test(authorization||'')) return reply(401,{error:'Войди в аккаунт приложения'});
    try {
      // PostgREST verifies the JWT and the RPC checks the same allowlist as client sync.
      const access = await send(env('SUPABASE_URL')+'/rest/v1/rpc/trail_calendar_access',{method:'POST',
        headers:{authorization,apikey:env('SUPABASE_ANON_KEY'),'Content-Type':'application/json'},body:'{}'});
      if (access.status===401) return reply(401,{error:'Войди в аккаунт приложения'});
      if (!access.ok) return reply(access.status===403?403:503,{error:'Не удалось проверить доступ к расписанию'});
      if (await access.json()!==true) return reply(403,{error:'Нет доступа к расписанию The.Trail'});
      let input;
      try {
        if (Number(request.headers.get('Content-Length'))>96000) throw Error();
        const body = await request.text();
        const length=encoder.encode(body).length;
        if (length>96000) throw Error();
        input=JSON.parse(body);
        if(!input||typeof input!=='object'||Array.isArray(input))throw Error();
        if(!['publish-gym-week','publish-personal-week'].includes(input.action)&&length>32000)throw Error();
      } catch { return reply(400,{error:'Не удалось прочитать запрос расписания'}); }
      if(input.action===undefined){
        try{calendarRange(input);}
        catch(error){return reply(400,{error:error.message});}
      }else if(!['copy-group-week','book-group','move-group','edit-group','cancel-group','assign-group',...personalActions].includes(input.action)){
        return reply(400,{error:'Эта операция расписания недоступна'});
      }
      const settings = env('TRAIL_GOOGLE_CALENDAR');
      if (!settings) return reply(503,{error:'Облачное расписание ещё не подключено'});
      const {account,calendarId} = JSON.parse(settings);
      if (!calendarId || !account?.private_key || !account.client_email) throw Error('Облачный календарь не настроен');
      async function google(path,params,{method='GET',body,etag,write=false}={}){
        const response=await send('https://www.googleapis.com/calendar/v3/calendars/'+encodeURIComponent(calendarId)+'/events'+path+'?'+new URLSearchParams(params),
          {method,headers:{Authorization:'Bearer '+await googleToken(account,write),...(etag&&{'If-Match':etag}),
            ...(body&&{'Content-Type':'application/json'})},...(body&&{body:JSON.stringify(body)})});
        if(response.status===401)tokens.delete(write);
        return response;
      }
      async function listEvents(range,includeGroups){
        const events=[];
        let page;
        for(let count=0;count<20;count++){
          const response=await google('',{...range,singleEvents:'true',orderBy:'startTime',maxResults:'250',
            fields:'nextPageToken,items('+fields+')',...(page?{pageToken:page}:{})});
          if(!response.ok)throw Error('Не удалось обновить Google Календарь');
          const data=await response.json();
          events.push(...(data.items||[]).map(raw=>calendarEvent(raw,calendarId,includeGroups)).filter(Boolean));
          page=data.nextPageToken;
          if(!page)return events;
        }
        throw Error('Слишком много событий в выбранном периоде');
      }
      const list=(from,to,includeGroups)=>listEvents(calendarRange({from,to}),includeGroups);
      const context={input,calendarId,list,listEvents,google,now};
      if(input.action==='book-group')return reply(200,await bookGroup(context));
      if(input.action==='copy-group-week')return reply(200,await copyGroupWeek(context));
      if(personalCopyActions.includes(input.action))return reply(200,await copyPersonalWeek(context));
      if(input.action==='book-personal'||input.action==='book-task')return reply(200,await bookPersonal(context));
      if(personalActions.includes(input.action))return reply(200,await changePersonal(context));
      if(input.action)return reply(200,await editGroupEvent(context));
      const events=await list(input.from,input.to,input.includeGroups===true);
      return reply(200,{mode:'live',source:'cloud',asOf:new Date(now()).toISOString(),events});
    } catch(error) {
      if(error.calendarAction)return reply(error.status,{error:error.message});
      // Never return upstream errors, tokens, or account JSON to the phone/logs.
      return reply(503,{error:'Не удалось обновить расписание. Сохранённые тренировки доступны на устройстве.'});
    }
  };
}

if (typeof Deno!=='undefined') Deno.serve(createCalendarHandler({env:name=>Deno.env.get(name)}));
