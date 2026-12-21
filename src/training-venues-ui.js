import {inlineSelect} from './inline-select.js';
import {canonicalTrainingLocation,googleMapsLink,saveTrainingVenue,trainingVenues,trainingVenueValues,VENUE_KINDS,venueForLocation,venueLocation} from './training-venues.js';
import {ATTENDANCE_TIMES,saveAttendancePreferences} from './coach-accounting.js';

export function mapsAnchor(el,url,label='Открыть в Google Maps') {
  const href=googleMapsLink(url);
  if(!href)return null;
  const link=el('a',label,'calendar-link');
  link.href=href;
  link.target='_blank';
  link.rel='noopener noreferrer';
  return link;
}

export function createTrainingVenuesUI({state,el,append,button,row,field,input,text,modal,commit,message,canManage}) {
  const sorted=()=>trainingVenues(state()).sort((a,b)=>a.name.localeCompare(b.name,'ru'));
  const save=(values,venueId,redraw=true)=>commit(s=>{
    if(!canManage())throw Error('Список мест меняет суперадмин.');
    return saveTrainingVenue(s,values,venueId);
  },redraw);
  function fields(doc,initial={},fixedKind) {
    const name=input('text',initial.name||'');
    name.maxLength=120;
    const kind=inlineSelect(doc,Object.entries(VENUE_KINDS),fixedKind||initial.kind,'Тип места');
    const map=input('url',initial.mapUrl||'','https://maps.app.goo.gl/…');
    map.maxLength=2048;
    return {element:append(el('div',null,'stack'),field('Название места',name),!fixedKind&&kind.field,field('Ссылка на Google Maps',map)),
      values:()=>trainingVenueValues({name:name.value,kind:kind.value,mapUrl:map.value})};
  }
  function edit(venue) {
    modal(venue?'Изменить место':'Добавить место',form=>{
      const controls=fields(form.ownerDocument,venue,venue?.kind);
      append(form,controls.element);
      return ()=>save(controls.values(),venue?.id);
    },{onSaved:()=>message(venue?'Место обновлено':'Место добавлено')});
  }
  function panel() {
    const venues=sorted();
    return append(el('div',null,'stack'),
      ...venues.map(venue=>append(el('div',null,'panel stack'),
        append(el('div',null,'row between'),el('strong',venue.name),text(VENUE_KINDS[venue.kind])),
        row(mapsAnchor(el,venue.mapUrl),canManage()&&button('Изменить',()=>edit(venue),'subtle')))),
      !venues.length&&text('Места тренировок пока не добавлены.'));
  }
  function attendancePanel(client) {
    const venues=sorted(),names=new Map(venues.map(venue=>[venue.id,venue.name]));
    const current=client.attendancePreferences??[];
    const currentSaturday=Boolean(client.attendanceSaturday);
    const label=({venueId,time})=>names.get(venueId)+' · '+ATTENDANCE_TIMES[time].toLowerCase();
    return append(el('div',null,'stack'),...current.map(item=>text(label(item))),
      currentSaturday&&text('Суббота · любое место'),
      !current.length&&!currentSaturday&&text('Используется история посещений.'),
      canManage()&&button('Изменить места и время',()=>modal('Обычно тренируется',(form,enable)=>{
        const choices=new Map(current.map(item=>[item.venueId+'/'+item.time,item]));
        const location=inlineSelect(form.ownerDocument,[['','Выбери место'],...names],'','Место');
        const time=inlineSelect(form.ownerDocument,[['','Выбери время'],...Object.entries(ATTENDANCE_TIMES)],'','Время');
        const saturday=input('checkbox');
        saturday.checked=currentSaturday;
        const entries=el('div',null,'row');
        const pendingKey=()=>location.value&&time.value&&location.value+'/'+time.value;
        const add=el('button','Добавить','subtle');
        add.type='button';
        add.addEventListener('click',()=>{
          if(!pendingKey())return;
          choices.set(pendingKey(),{venueId:location.value,time:time.value});
          time.set('');draw();
        });
        function draw(){
          add.disabled=!pendingKey()||choices.has(pendingKey());
          entries.replaceChildren(...Array.from(choices,([key,item])=>{
            const remove=button(label(item)+' ×',()=>{choices.delete(key);draw();},'subtle');
            remove.setAttribute('aria-label','Убрать '+label(item));
            return remove;
          }));
          enable(!pendingKey()||choices.has(pendingKey()));
        }
        location.element.addEventListener('change',draw);
        time.element.addEventListener('change',draw);
        append(form,text(client.name),entries,venues.length&&location.field,venues.length&&time.field,venues.length&&add,
          append(el('label',null,'checkbox'),saturday,el('span','По субботам · любое место')));
        draw();
        return ()=>commit(s=>{
          if(!canManage())throw Error('Подсказки меняет суперадмин.');
          saveAttendancePreferences(s,client.id,[...choices.values()],current,{saturday:saturday.checked,expectedSaturday:currentSaturday});
        });
      }),'subtle'));
  }
  function picker({initial='',kind,personal=false,required=false,onChange}={}) {
    const element=el('div',null,'stack');
    const match=venueForLocation(state(),initial);
    const venues=sorted().filter(venue=>!kind||venue.kind===kind);
    const original=venues.find(venue=>venue.id===match?.id);
    const options=[['',required?'Выбери место':'Без конкретного места'],
      ...(initial&&!original?[['previous','Текущее · '+initial]]:[]),
      ...venues.map(venue=>[venue.id,venue.name]),
      ...(canManage()?[['new','+ Новое место']]:[])];
    const select=inlineSelect(element.ownerDocument,options,original?.id||(initial?'previous':''),'Место тренировки');
    const added=fields(element.ownerDocument,{},kind);
    const link=el('div');
    const update=()=>{
      const selected=venues.find(venue=>venue.id===select.value);
      added.element.hidden=select.value!=='new';
      link.replaceChildren(...[mapsAnchor(el,selected?.mapUrl)].filter(Boolean));
      onChange?.();
    };
    const read=()=>{
      if(select.value==='new'){
        const venue=added.values();
        return {location:venueLocation(venue,personal),venue};
      }
      if(select.value==='previous'||original&&select.value===original.id)return {location:canonicalTrainingLocation(initial)};
      const venue=venues.find(entry=>entry.id===select.value);
      if(!venue&&required)throw Error('Выбери место тренировки.');
      return {location:venue?venueLocation(venue,personal):''};
    };
    select.element.addEventListener('change',update);
    added.element.addEventListener('input',()=>onChange?.());
    added.element.addEventListener('change',()=>onChange?.());
    append(element,select.field,added.element,link);
    added.element.hidden=true;
    if(original)append(link,mapsAnchor(el,original.mapUrl));
    return {element,read,async confirm(){
      const {location,venue}=read();
      if(venue)await save(venue,undefined,false);
      return location;
    }};
  }
  return {panel,picker,attendancePanel,add:()=>edit(),link:location=>mapsAnchor(el,venueForLocation(state(),location)?.mapUrl),
    mapUrl:location=>venueForLocation(state(),location)?.mapUrl};
}
