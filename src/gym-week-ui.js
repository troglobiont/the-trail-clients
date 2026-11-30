import {addDays,localDate,TIMEZONE,validDate} from './model-utils.js';

const clock=new Intl.DateTimeFormat('en-GB',{timeZone:TIMEZONE,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const minutes=value=>Number(value.slice(0,2))*60+Number(value.slice(3,5));
const wallMinute=value=>Date.parse(localDate(new Date(value))+'T00:00Z')/60000+minutes(clock.format(new Date(value)));
const draftStart=({day,time})=>Date.parse(day+'T00:00Z')/60000+minutes(time);
const reason={
  existing:'Уже есть в расписании', overlap:'Пересекается с занятием Сергея',
  'same-day':'У клиента уже есть зал в этот день', 'invalid-slot':'Проверь дату, время, длительность и зал',
  'source-changed':'Исходная встреча изменилась. Открой черновик заново.', failed:'Google Календарь не подтвердил запись',
  inactive:'Клиент на паузе или без действующего тарифа «Зал»',
  past:'Это время уже прошло', 'draft-overlap':'Пересекается с другой отмеченной встречей'
};

export function gymDraftStatus(item, target, from, isGym, now=new Date()){
  if(target.some(event=>event.copyWeek===from&&event.copySource===item.sourceId))return 'existing';
  const {day,time,location,clientId}=item;
  if(!validDate(day)||day<from||day>=addDays(from,7)||!/^([01]\d|2[0-3]):[0-5]\d$/u.test(time)
    ||!Number.isInteger(item.minutes)||item.minutes<1||item.minutes>1440||!isGym(location))return 'invalid-slot';
  const start=draftStart(item);
  if(start<=wallMinute(now))return 'past';
  if(start+item.minutes>Date.parse(addDays(from,7)+'T00:00Z')/60000)return 'invalid-slot';
  const sameClient=event=>event.clientId===clientId&&isGym(event.location);
  if(target.some(event=>sameClient(event)&&wallMinute(event.start)===start))return 'existing';
  if(target.some(event=>start<wallMinute(event.end)&&start+item.minutes>wallMinute(event.start)))return 'overlap';
  if(!item.allowSameDay&&target.some(event=>sameClient(event)&&localDate(new Date(event.start))===day))return 'same-day';
  return null;
}

export function openGymWeekDraft({el,append,text,button,row,field,input,modal,formatDate,load,publish,resolve,eligible,isGym,venuePicker,onPublished}){
  const today=localDate();
  const monday=addDays(today,-((new Date(today+'T12:00Z').getUTCDay()+6)%7));
  let result;
  modal('Зал · как на прошлой неделе',(form,enable)=>{
    const controls=row(),status=text('','muted small'),list=el('div',null,'stack gym-week-list');
    status.setAttribute('role','status');
    let from=monday,current,request=0,busy=false,published=0,existing=0;
    const periods=[['Эта неделя',monday],['Следующая неделя',addDays(monday,7)]].map(([label,start])=>{
      const control=button(label,()=>refresh(start),'subtle');controls.append(control);return [start,control];
    });
    append(form,controls,status,list);
    const range=start=>formatDate(start)+' — '+formatDate(addDays(start,6));
    function location(entry){
      try{return entry.place.read().location;}catch{return '';}
    }
    function payload(entry){
      return {...entry.source,day:entry.day.value,time:entry.time.value,minutes:Number(entry.minutes.value),
        location:location(entry),allowSameDay:entry.sameDay.checked};
    }
    function validate(){
      const selected=current?.entries.filter(entry=>!entry.finished&&entry.check.checked)??[];
      const intervals=selected.map(entry=>{
        const item=payload(entry),start=draftStart(item);
        return {entry,start,end:start+item.minutes,item};
      });
      let blocked=false;
      for(const entry of current?.entries??[]){
        if(entry.finished)continue;
        const item=payload(entry);
        const start=draftStart(item);
        const paired=intervals.some(other=>other.entry!==entry&&other.item.clientId===item.clientId&&other.item.day===item.day);
        const code=gymDraftStatus(item,current.target,from,isGym)||(!eligible(item.clientId,item.day)?'inactive':null)||
          (entry.check.checked&&intervals.some(other=>other.entry!==entry&&start<other.end&&start+item.minutes>other.start)
            ?'draft-overlap':entry.check.checked&&paired&&!item.allowSameDay?'same-day':null);
        entry.issue=code;
        entry.info.textContent=reason[code]||reason[entry.remoteIssue]||'';
        entry.sameDayField.hidden=code!=='same-day'&&!entry.sameDay.checked&&entry.remoteIssue!=='same-day';
        if(entry.check.checked&&code)blocked=true;
      }
      enable(Boolean(selected.length)&&!blocked&&!busy);
      return selected;
    }
    function card(event,client,day){
      const source={sourceId:event.id,sourceStart:event.start,sourceEnd:event.end,sourceLocation:event.location,
        sourceTitle:event.title,clientId:client.id,clientName:client.name};
      const check=input('checkbox'),date=input('date',day),time=input('time',clock.format(new Date(event.start)));
      const length=Math.round((Date.parse(event.end)-Date.parse(event.start))/60000);
      const duration=input('number',String(length)),sameDay=input('checkbox');
      date.min=from;date.max=addDays(from,6);duration.min='1';duration.max='1440';
      const info=text('','warning-text small');
      const title=el('span',client.name),caption=el('summary');
      const sameDayField=append(el('label',null,'checkbox'),sameDay,el('span','Оставить вторую встречу в этот день'));
      const place=venuePicker({initial:event.location,kind:'gym',personal:true,required:true,onChange:()=>{
        entry.remoteIssue=null;
        updateCaption();validate();
      }});
      const edit=append(el('details',null,'fold'),caption,append(el('div',null,'fold-body stack'),
        row(field('Дата',date),field('Время Белграда',time)),field('Длительность, мин',duration),place.element,sameDayField));
      const node=append(el('article',null,'panel stack gym-week-card'),append(el('label',null,'checkbox'),check,title),info,edit);
      const entry={source,node,check,day:date,time,minutes:duration,place,sameDay,sameDayField,info,finished:false};
      const updateCaption=()=>{caption.textContent=[validDate(date.value)&&formatDate(date.value),time.value,location(entry)].filter(Boolean).join(' · ');};
      updateCaption();
      for(const control of [date,time,duration,check,sameDay])control.addEventListener('input',()=>{
        if(control===date)sameDay.checked=false;
        entry.remoteIssue=null;
        updateCaption();validate();
      });
      entry.issue=gymDraftStatus(payload(entry),current.target,from,isGym);
      check.checked=!entry.issue;
      if(entry.issue==='existing'){entry.finished=true;check.disabled=true;edit.hidden=true;info.textContent=reason.existing;}
      return entry;
    }
    async function refresh(start){
      const version=++request;
      from=start;current=null;published=0;existing=0;
      for(const [date,control] of periods){control.setAttribute('aria-pressed',String(date===start));control.disabled=busy;}
      status.textContent='Загружаю '+range(addDays(from,-7))+'…';
      list.replaceChildren();validate();
      try{
        const data=await load(start);
        if(version!==request||!form.isConnected)return;
        current={target:data.target,entries:[]};
        const skipped=[];
        for(const event of data.source){
          const client=resolve(event),day=addDays(localDate(new Date(event.start)),7);
          if(!client){skipped.push([event.title,'Не удалось однозначно определить клиента']);continue;}
          if(!eligible(client.id,day)){skipped.push([client.name,reason.inactive]);continue;}
          current.entries.push(card(event,client,day));
        }
        list.append(...current.entries.map(entry=>entry.node));
        if(skipped.length)list.append(append(el('details',null,'fold'),el('summary','Пропущено · '+skipped.length),
          append(el('div',null,'fold-body stack'),...skipped.map(([name,why])=>text(name+' · '+why)))));
        status.textContent=data.source.length?range(addDays(from,-7))+' → '+range(from)+' · Отметь встречи к добавлению.':
          'На исходной неделе нет персональных тренировок в зале.';
        validate();
      }catch(error){
        if(version===request&&form.isConnected)status.textContent=error.message;
      }
    }
    queueMicrotask(()=>void refresh(monday));
    return async()=>{
      const selected=validate();
      if(!selected.length||selected.some(entry=>entry.issue))throw Error('Проверь отмеченные встречи.');
      if(selected.length>80)throw Error('За одно добавление можно выбрать до 80 встреч.');
      busy=true;
      controls.querySelectorAll('button').forEach(control=>{control.disabled=true;});
      const fields=list.querySelectorAll('input:not(:disabled)');
      fields.forEach(control=>{control.disabled=true;});
      try{
        const rows=await Promise.all(selected.map(async entry=>({...payload(entry),location:await entry.place.confirm()})));
        const response=await publish(from,rows);
        for(const {sourceId,status:code} of response.results){
          const entry=selected.find(item=>item.source.sourceId===sourceId);
          if(!entry)continue;
          if(code==='created'||code==='existing'){
            if(code==='created')published++;else existing++;
            entry.finished=true;entry.check.checked=false;
            entry.info.textContent=code==='created'?'Добавлено':reason.existing;
            entry.node.querySelector('details').hidden=true;
          }else {entry.remoteIssue=code;entry.node.querySelector('details').open=true;}
        }
        result={published,existing};
        if(selected.some(entry=>!entry.finished)){
          status.textContent='Добавлено: '+published+' · Уже в расписании: '+existing;
          onPublished(result,false);
          throw Error('Проверь оставшиеся встречи и повтори добавление.');
        }
      }finally{
        busy=false;
        controls.querySelectorAll('button').forEach(control=>{control.disabled=false;});
        fields.forEach(control=>{control.disabled=false;});
        for(const entry of current.entries)if(entry.finished)entry.check.disabled=true;
        validate();
      }
    };
  },{saveLabel:'Добавить в расписание',onSaved:()=>onPublished(result,true)});
}
