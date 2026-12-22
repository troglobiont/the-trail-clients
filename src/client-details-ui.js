import * as C from './core.js';
import {inlineSelect} from './inline-select.js';
import {bodyMass} from './body-mass.js';
import {currentDevices,DEVICE_TYPES} from './athlete.js';
import {previewAthlete} from './role-preview.js';
import {TEST_RESULT_LABELS,thresholdTestRecords,currentTestThreshold,validTestResult} from './test-results.js';
import {WELLBEING_OPTIONS} from './athlete-today.js';
import {SPORT_SERVICES,SPORT_PROFILE_TYPES,removeSportProfile,saveSportProfile,sportProfileUrl} from './sport-profiles.js';
import { GOAL_TYPES, RACE_STAGES, REQUIRED_PROFILE_FIELDS, goalType, instagramProfileLink, normalizeClientCity, profileContactValues, profileTelegramUsername, raceById, raceCatalog, raceCategory, raceParticipants, telegramLink, telegramPeer } from './client-details.js';

export function createClientDetailsUI({state,ui,el,append,button,row,field,input,select,text,section,modal,commit,render,formatDate,openClient,message,focusCard,openAthleteEntry,canManageSportProfiles}) {
  const trainingFields = [
    ['height','Рост, см',30,300,.1],['weight','Вес, кг',10,500,.1],['maxHr','Максимальный пульс',30,250,1],
    ['restHr','Пульс в покое',20,160,1],['lthr','Рабочий LTHR',30,250,1]
  ];
  const trainingStatuses = [['','Не указан'],['candidate','Результат теста, проверить'],['working','Рабочий'],['confirmed','Подтверждён']];
  const profileFields = [
    ['phone','Основной местный телефон','tel',''],['secondPhone','Дополнительный телефон','tel',''],
    ['email','Email','email',''],['telegram','Telegram','text','@…'],['instagram','Instagram','text','@…'],
    ['city','Основной город','text',''],['profession','Профессия','text','']
  ];
  function link(label,href,className='inline-link') {
    const a=el('a',label,className);a.href=href;return a;
  }
  function socialLink(label,href,name) {
    const a=link(label,href);
    a.setAttribute('aria-label','Открыть '+name+' · '+label);
    if(!window.TrailNative?.native){a.target='_blank';a.rel='noopener noreferrer';}
    return a;
  }
  function profileEditor(data = {}) {
    const element=el('div',null,'stack');
    const controls={};
    for(const [key,label,type,placeholder] of profileFields){
      const control=input(type,key==='city'?normalizeClientCity(data[key]):data[key]||'',placeholder);
      controls[key]=control;
      if(type==='tel'){
        const withPrefix=()=>{
          const value='+'+control.value.trimStart().replace(/\+/g,'');
          if(control.value!==value)control.value=value;
        };
        control.addEventListener('focus',withPrefix);
        control.addEventListener('input',withPrefix);
        control.addEventListener('blur',()=>{
          if(control.value.trim()==='+')control.value='';
        });
      }
      element.append(field(label,control));
    }
    const stored=data.birthday||'';
    const day=input('number',stored.slice(-2)),month=input('number',stored.slice(-5,-3)),year=input('number',stored.length===10?stored.slice(0,4):'');
    day.min=1;day.max=31;month.min=1;month.max=12;year.min=1900;year.max=Number(C.localDate().slice(0,4));
    const dateFields=append(el('div',null,'profile-birthday'),field('День',day),field('Месяц',month),field('Год',year));
    append(element,el('h3','День рождения'),dateFields);
    return {
      element,
      requireFields(required){
        for(const key of REQUIRED_PROFILE_FIELDS)controls[key].required=required;
        day.required=month.required=required;
      },
      values(){
        const hasDate=day.value||month.value||year.value;
        if(hasDate&&(!day.value||!month.value))throw Error('Укажи день и месяц рождения');
        if([day,month,year].some(control=>control.validity.badInput||control.validity.rangeOverflow
          ||control.validity.rangeUnderflow||control.validity.stepMismatch))throw Error('Проверь дату рождения');
        const birthday=hasDate?[year.value,month.value.padStart(2,'0'),day.value.padStart(2,'0')].filter(Boolean).join('-'):'';
        return {...Object.fromEntries(Object.entries(controls).map(([key,control])=>[key,control.value])),birthday};
      }
    };
  }
  function editProfile(c,{athlete=false}={}) {
    modal(athlete?'О себе':'О клиенте',form=>{
      const editor=profileEditor(profileContactValues(c));
      const required=c.role==='Клиент';
      editor.requireFields(required);
      form.append(editor.element);
      return ()=>{
        const values=editor.values();
        return commit(s=>C.saveProfile(s,c.id,values,{required}));
      };
    });
  }
  function sportProfileEditor(client,entry){
    modal(entry?'Спортивный профиль':'+ Спортивный профиль',form=>{
      const service=select([['','Выбери сервис'],...Object.entries(SPORT_SERVICES)],entry?.service??'');
      const type=select(Object.entries(SPORT_PROFILE_TYPES),entry?.type??'profile');
      const value=input('text',entry?.url??entry?.username??'');value.maxLength=400;
      const checked=input('date',entry?.checkedOn??C.localDate());checked.max=C.localDate();
      const source=input('text',entry?.source??'','Например, ссылка от спортсмена');source.maxLength=200;
      const title=el('span'),valueField=append(el('label'),title,value);
      const update=()=>{
        title.textContent=type.value==='username'?'Имя пользователя':'Прямая ссылка';
        value.placeholder=type.value==='username'?'Имя пользователя':'https://…';
        value.inputMode=type.value==='username'?'text':'url';
      };
      type.addEventListener('change',update);update();
      append(form,field('Сервис',service),field('Тип',type),valueField,field('Источник',source),field('Дата проверки',checked));
      if(entry)form.append(row(button('Убрать из карточки',()=>modal('Убрать спортивный профиль?',confirm=>{
        confirm.append(text(SPORT_SERVICES[entry.service]+' · '+(entry.url??entry.username)));
        return ()=>commit(s=>{
          if(!canManageSportProfiles(s,s.clients[client.id]))throw Error('Недостаточно прав для изменения');
          return removeSportProfile(s,client.id,entry.id);
        });
      },{saveLabel:'Убрать'}),'subtle')));
      return ()=>commit(s=>{
        if(!canManageSportProfiles(s,s.clients[client.id]))throw Error('Недостаточно прав для изменения');
        return saveSportProfile(s,client.id,{service:service.value,type:type.value,
          ...(type.value==='username'?{username:value.value}:{url:value.value}),source:source.value,checkedOn:checked.value},entry?.id);
      });
    });
  }
  function manageSportProfiles(client){
    const current=state().clients[client.id];
    if(!canManageSportProfiles(state(),current))return;
    modal('Спортивные профили',form=>{
      for(const entry of current.sportProfiles??[]){
        const label=SPORT_SERVICES[entry.service]+' · '+(entry.username??SPORT_PROFILE_TYPES[entry.type]);
        const item=append(button('',()=>sportProfileEditor(current,entry),'team-entry'),el('strong',label),
          text([entry.source,entry.checkedOn.split('-').reverse().join('.')].join(' · ')));
        form.append(item);
      }
      form.append(row(button('+ Добавить профиль',()=>sportProfileEditor(current),'subtle')));
    },{saveLabel:null});
  }
  function contactLinks(c,items){
    const canManage=canManageSportProfiles(state(),c);
    const profiles=canManage?(c.sportProfiles??[]).map(entry=>{
      const label=SPORT_SERVICES[entry.service];
      const url=sportProfileUrl(entry.service,entry.type,entry.url);
      const value=url?socialLink(entry.type==='coach'?'Открыть карточку':'Открыть профиль',url,label):el('span',entry.username);
      if(!url&&!entry.username)return null;
      return append(el('div',null,'detail-line'),text(label),value);
    }):[];
    if(!items.length&&!profiles.length&&!canManage)return null;
    return append(el('div',null,'stack'),(items.length||profiles.length)&&el('h3','Ссылки'),...items,...profiles,
      canManage&&row(button('Спортивные профили',()=>manageSportProfiles(c),'subtle')));
  }
  function profile(c,{coach=false,hideEdit=false}={}) {
    const data=c.profile||{};
    const links=[];
    const items=profileFields.filter(([key])=>!coach||['phone','telegram'].includes(key)).map(([key,label])=>{
      const contactItem=item=>{
        if(key==='telegram'||key==='instagram'){links.push(item);return null;}
        return item;
      };
      if(key==='telegram'){
        const username=profileTelegramUsername(c);
        const href=telegramLink({username});
        const bound=telegramPeer(c.telegram?.peerId);
        if(!href&&bound) return contactItem(append(el('div',null,'detail-line'),text(label),button('Открыть переписку',()=>openTelegram(c),'subtle')));
        if(href){
          const account=socialLink('@'+username,href,'Telegram');
          if(bound&&window.TrailNative?.openTelegram)account.addEventListener('click',event=>{
            if(event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
            event.preventDefault();
            openTelegram(c,href).catch(()=>window.location.assign(href));
          });
          return contactItem(append(el('div',null,'detail-line'),text(label),account));
        }
      }
      const value=key==='city'?normalizeClientCity(data.city)
        :data[key]||(key==='telegram'?c.telegramHint:null);
      if(!value)return null;
      const href=key==='phone'||key==='secondPhone'?'tel:'+value.replace(/[^+\d]/g,'')
        :key==='email'?'mailto:'+value:key==='instagram'?instagramProfileLink(value):null;
      const account=href && key==='instagram' ? socialLink('@'+href.split('/').at(-2),href,'Instagram')
        : href ? link(value,href) : el('div',value);
      return contactItem(append(el('div',null,'detail-line'),text(label),account));
    }).filter(Boolean);
    if(data.birthday)items.push(append(el('div',null,'detail-line'),text('День рождения'),el('div',formatDate('2000-'+data.birthday.slice(-5))+(!coach&&data.birthday.length===10?' '+data.birthday.slice(0,4):''))));
    return [...(items.length||links.length?items:[text('Контактные данные пока не внесены')]),contactLinks(c,links),!coach&&!hideEdit&&button('Изменить данные',()=>editProfile(c),'subtle')].filter(Boolean);
  }
  function personalCard(title,action,children,{label='Изменить',className=''}={}){
    const header=append(el('header',null,'personal-card-header'),el('h2',title),button(label,action,'subtle'));
    return append(el('section',null,'panel stack personal-card '+className),header,...children);
  }
  function personalProfile(c){
    return personalCard('О себе',()=>editProfile(c,{athlete:true}),profile(c,{hideEdit:true}));
  }
  function editDevices(c){
    const expected=currentDevices(c);
    modal('Устройства',form=>{
      const list=el('div',null,'stack');
      const controls=[];
      function add(item={kind:'watch',name:''}){
        const kind=select(Object.entries(DEVICE_TYPES),item.kind);
        const name=input('text',item.name,'Модель устройства');name.maxLength=300;
        const entry={kind,name};
        const remove=button('×',()=>{controls.splice(controls.indexOf(entry),1);entry.element.remove();},'subtle device-remove');
        remove.setAttribute('aria-label','Удалить устройство');
        entry.element=append(el('div',null,'device-editor-row'),field('Тип',kind),field('Модель',name),remove);
        controls.push(entry);list.append(entry.element);
      }
      expected.forEach(add);
      if(!expected.length)add();
      append(form,list,button('+ Добавить устройство',()=>add(),'subtle'));
      return ()=>commit(s=>{
        if(ui.role!=='athlete'||previewAthlete(s,ui.previewAthleteId)?.id!==c.id)throw Error('Открой свою карточку спортсмена');
        const devices=controls.map(({kind,name})=>({kind:kind.value,name:name.value.trim()}));
        C.saveDevices(s,c.id,devices,{expected});
      });
    });
  }
  function devices(c){
    const entries=currentDevices(c);
    const rows=entries.map(({kind,name})=>append(el('div',null,'detail-line'),text(DEVICE_TYPES[kind]),el('strong',name)));
    return personalCard('Устройства',()=>editDevices(c),rows.length?rows:[text('Устройства пока не указаны.')],{label:rows.length?'Изменить':'Добавить'});
  }
  function editTraining(c,{bodyOnly=false}={}) {
    modal(bodyOnly?'Рост и вес':'Тренировочные данные',form=>{
      const data=c.training||{}, values={};
      for(const [key,label,min,max,step] of trainingFields.filter(([key])=>bodyOnly?['height','weight'].includes(key):!c.athlete&&!['height','weight'].includes(key))){
        const control=input('number',data[key]??'');control.min=min;control.max=max;control.step=step;
        form.append(field(label,control));values[key]=control;
      }
      const date=input('date',data.date||''),status=select(trainingStatuses,data.status||''),source=input('text',data.source||'','Например, тест 30 минут');source.maxLength=180;
      if(!bodyOnly&&!c.athlete)append(form,field('Дата измерения',date),field('Статус LTHR',status),field('Источник',source));
      return ()=>commit(s=>C.saveTraining(s,c.id,{...Object.fromEntries(Object.entries(values).map(([k,v])=>[k,v.value])),
        ...(!bodyOnly&&!c.athlete&&{date:date.value,status:status.value,source:source.value})}));
    });
  }
  function bodyMeasurements(c,{athlete=false}={}) {
    const data=c.training||{};
    const bmi=bodyMass(c,C.localDate());
    const body=[...trainingFields.filter(([key])=>['height','weight'].includes(key)).map(([key,label])=>
      append(el('div',null,'detail-line'),text(label),el('strong',data[key]!=null?String(data[key]):'Не указан'))),
      !athlete&&append(el('div',null,'detail-line'),text('ИМТ'),el('strong',bmi?bmi.value.toLocaleString('ru-RU',{maximumFractionDigits:1})+' кг/м²':'—')),
      bmi&&text(bmi.label,'bmi-status '+bmi.tone),
      text(bmi?.adult?'ИМТ (индекс массы тела) не учитывает соотношение мышц и жира. Обычный диапазон для взрослых — 18,5–24,9.':'ИМТ (индекс массы тела) рассчитывается по росту и весу.'),
      !athlete&&button('Изменить рост и вес',()=>editTraining(c,{bodyOnly:true}),'subtle')];
    if(athlete){
      const value=bmi?bmi.value.toLocaleString('ru-RU',{maximumFractionDigits:1}):'—';
      return personalCard('ИМТ · '+value,()=>editTraining(c,{bodyOnly:true}),body,{className:'bmi-panel'});
    }
    return section('Антропометрия'+(bmi?' · ИМТ '+bmi.value.toLocaleString('ru-RU',{maximumFractionDigits:1}):''),c.id+'-bmi',body);
  }
  function training(c,{showZones=true}={}) {
    const out=[],data=c.training||{};
    if(c.athlete){
      return out;
    }
    for(const [key,label] of trainingFields.filter(([key])=>!['height','weight'].includes(key))) if(data[key]!=null)out.push(append(el('div',null,'detail-line'),text(label),el('div',String(data[key]))));
    const metadata=[trainingStatuses.find(([k])=>k===data.status)?.[1],data.date&&formatDate(data.date),data.source].filter(Boolean);
    if(metadata.length)out.push(text(metadata.join(' · ')));
    out.push(button('Изменить данные',()=>editTraining(c),'subtle'));
    if(!showZones)return out;
    out.push(el('h3','Зоны бега'));
    if(c.zones){
      if(c.zones.status)out.push(text(c.zones.status));
      if(c.zones.lthr)out.push(text('LTHR для сохранённых зон: '+c.zones.lthr+' уд/мин'));
      if(c.zones.rows?.length){
        const grid=el('div',null,'zones');
        for(const [name,min,max] of c.zones.rows)grid.append(append(el('div'),text(name),el('div',min+'–'+max)));
        out.push(grid);
      }
      if(c.zones.source)out.push(text(c.zones.source));
    }else out.push(text('Зоны пока не внесены.'));
    if(data.lthr)out.push(text('Записанный LTHR не меняет сохранённые зоны.'));
    return out;
  }
  function editJournal(c,entry) {
    modal(entry?'Изменить запись':'Запись в журнале',form=>{
      const day=input('date',entry?.day||C.localDate());
      const title=input('text',entry?.title||'');
      const note=el('textarea');
      const status=select([['','Без статуса'],...Object.entries(C.JOURNAL_STATUSES)],entry?.journalStatus||'');
      title.maxLength=140;note.maxLength=4000;note.rows=4;note.value=entry?.text||'';
      append(form,field('Дата',day),field('Тема',title),field('Статус',status),field('Запись',note));
      return ()=>commit(s=>C.saveJournalEntry(s,c.id,{title:title.value,text:note.value,day:day.value,journalStatus:status.value},entry?.id));
    });
  }
  function addJournalTask(c,entry) {
    modal('Задача по записи',form=>{
      const action=input('text'),due=input('date');
      const reply=input('checkbox');
      action.maxLength=1000;
      append(form,field('Что сделать',action),field('Срок',due),
        append(el('label',null,'checkbox'),reply,el('span','Нужен ответ клиента')));
      return async()=>{
        const task=await commit(s=>C.createTask(s,c.id,action.value,{due:due.value,needsReply:reply.checked,sourceRecordId:entry.id}));
        focusCard('task',task.id);
      };
    });
  }
  function testCard(c,entry,{readOnly=false,showSource=false,inJournal=false}={}) {
    const result=entry.testResult,threshold=currentTestThreshold(c);
    const number=value=>value.toLocaleString('ru-RU',{maximumFractionDigits:1});
    const value=result.value==null?TEST_RESULT_LABELS[result.status]:number(result.value)+(result.upper!=null?'–'+number(result.upper):'')+' уд/мин';
    const fieldLine=(label,content)=>append(el('div',null,'detail-line'),text(label),el('strong',content));
    const detail=section('Подробности',entry.id+(inJournal?'-journal-test-details':'-test-details'),[
      text('Целевой протокол · 30 минут'),result.duration&&text('Фактическая работа · '+result.duration),result.comment&&text(result.comment),
      text('Источник · TrainingPeaks и разбор тренера'),
      threshold?.day&&text('Дата рабочего порога · '+formatDate(threshold.day)),
      !readOnly&&showSource&&append(el('div',null,'stack'),text('Исходная запись тренера'),text(entry.text,'feature-copy'))
    ]);
    return append(el('article',null,'panel stack test-result-card'),
      append(el('div',null,'stack'),el('h3','Пороговый тест 30 мин'),text(formatDate(entry.day)+' '+entry.day.slice(0,4))),
      fieldLine('Цель теста','Определить беговой LT2'),
      fieldLine('Результат',value),result.value!=null&&text(TEST_RESULT_LABELS[result.status]),
      fieldLine('Текущий рабочий LT2',threshold?number(threshold.value)+' уд/мин':'Не определён'),detail);
  }
  function tests(c,{readOnly=false,otherTests=[]}={}) {
    const records=thresholdTestRecords(state(),c.id).filter(entry=>!entry.assessment);
    if(!records.length&&!otherTests.length)return null;
    return section('Тесты и результаты · '+(records.length+otherTests.length),c.id+'-test-results',[
      ...records.map(entry=>testCard(c,entry,{readOnly,showSource:!readOnly})),...otherTests
    ]);
  }
  function wellbeingHistory(c){
    const entries=Object.values(state().records).filter(r=>r.clientId===c.id&&r.kind==='journal'&&Object.hasOwn(WELLBEING_OPTIONS,r.athleteWellbeing))
      .sort((a,b)=>b.day.localeCompare(a.day));
    if(!entries.length)return null;
    return section('История самочувствия',c.id+'-wellbeing-history',entries.map(entry=>append(el('div',null,'detail-line'),text(formatDate(entry.day)+' '+entry.day.slice(0,4)),el('strong',WELLBEING_OPTIONS[entry.athleteWellbeing].label))));
  }
  function journal(c,{readOnly=false,allowTask=()=>true}={}) {
    const entries=Object.values(state().records).filter(r=>r.clientId===c.id&&r.kind==='journal')
      .sort((a,b)=>b.day.localeCompare(a.day)||b.createdAt.localeCompare(a.createdAt));
    const tasks=Object.values(state().tasks).filter(t=>t.clientId===c.id&&t.sourceRecordId&&allowTask(t));
    const items=entries.map(entry=>{
      const status=C.JOURNAL_STATUSES[entry.journalStatus];
      const linked=tasks.filter(t=>t.sourceRecordId===entry.id).map(t=>t.phase==='done'
        ? text('Выполнено · '+t.title)
        : button(t.title,()=>focusCard('task',t.id),'subtle journal-task'));
      return append(el('article',null,'journal-entry stack'),validTestResult(entry.testResult)?testCard(c,entry,{readOnly,showSource:true,inJournal:true}):append(el('div',null,'stack'),row(text(formatDate(entry.day)+' '+entry.day.slice(0,4)),status&&el('span',status,'chip')),
        el('h3',entry.title),el('div',entry.text,'feature-copy')),
        ...(entry.athleteRefs||[]).map(id=>button(state().clients[c.id].athlete.entries[id].title,()=>openAthleteEntry(c,id),'subtle athlete-journal-link')),
        linked.length&&append(el('div',null,'stack'),text('Задачи'),...linked),
        !readOnly&&row(button('Изменить',()=>editJournal(c,entry),'subtle'),button('+ Задача',()=>addJournalTask(c,entry),'subtle')));
    });
    return section('Журнал',c.id+'-journal',[!readOnly&&button('+ Запись',()=>editJournal(c),'subtle'),
      ...(items.length?items:[text('Записей пока нет')])]);
  }
  async function openTelegram(c,href=telegramLink({username:profileTelegramUsername(c)}),{recordOpen=true}={}) {
    const binding=c.telegram;
    const linked=telegramPeer(binding?.peerId);
    if(!linked&&!href)throw Error('Сначала привяжи переписку');
    let result;
    try{
      if(linked&&(recordOpen||!href))result=await window.TrailNative?.openTelegram?.(recordOpen?binding:{...binding,accountPeerId:null});
    }catch(error){if(!href)throw error;}
    if(result?.opened){
      if(recordOpen){
        await commit(s=>C.noteTelegramOpen(s,c.id,binding.peerId),false);
        render();
      }
    }else if(href){
      if(window.TrailNative?.native) window.location.assign(href);
      else window.open(href,'_blank','noopener');
    }else throw Error('Для открытия переписки по ID установи новый Android APK.');
  }
  function telegramOptions(c) {
    const saved=c.telegramCheck;
    return [
      button('Открыть переписку',()=>openTelegram(c),'primary'),
      c.telegramOpenedAt&&text('Открывал из приложения · '+formatDate(c.telegramOpenedAt,true)),
      button(saved?'Проверять через '+saved.days+' дн.':'Напоминать о переписке',()=>modal('Напоминание о Telegram',form=>{
        const active=input('checkbox');active.checked=!!saved;
        const days=input('number',saved?.days||30);days.min=1;days.max=365;
        append(form,append(el('label',null,'checkbox'),active,el('span','Показывать в ToDo')),field('Дней без открытия из приложения',days));
        return ()=>commit(s=>C.setTelegramCheck(s,c.id,active.checked?Number(days.value):null));
      }),'subtle')
    ];
  }
  function editGoal(goal,onSave,onSaved) {
    modal(onSave?'Новая цель':'Редактировать цель',form=>{
      const title=input('text',goal.title),status=inlineSelect(document,C.GOAL_STATUSES.map(value=>[value,value]),goal.status,'Статус цели');
      title.maxLength=500;
      const type=inlineSelect(document,[['','Без типа'],...Object.entries(GOAL_TYPES)],goalType(goal.type)||'','Тип цели');
      const stage=select(Object.entries(RACE_STAGES),goal.raceStage||'choosing');
      const race=select([['','Не выбран'],...raceCatalog(state(),{includeRecommended:true}).map(r=>[r.id,r.name+' · '+r.date])],raceById(state(),goal.raceId)?.id||'');
      const distance=input('text',goal.distance||'','Например, 10 км');distance.maxLength=45;
      const name=input('text','','Название старта'),date=input('date'),place=input('text');name.maxLength=120;place.maxLength=160;
      const newRace=section('Добавить новый старт',goal.id+'-new-race',[field('Название',name),field('Дата старта',date),field('Место',place)]);
      const raceFields=append(el('div',null,'stack'),field('Этап',stage),field('Старт',race),field('Дистанция',distance),newRace);
      const raceDate=text('');raceFields.append(raceDate);
      function showDate(){const selected=raceById(state(),race.value);raceDate.textContent=selected?'Дата: '+formatDate(selected.date)+' · '+(selected.place||''):'';}
      race.addEventListener('change',showDate);showDate();
      function refresh(){raceFields.hidden=type.value!=='race';}
      type.element.addEventListener('change',refresh);refresh();
      append(form,goal.notice&&text(goal.notice),field('Цель',title),status.field,type.field,raceFields);
      return ()=>commit(s=>{
        const raceId=type.value==='race'&&(name.value.trim()||date.value)?C.defineRace(s,{name:name.value,date:date.value,place:place.value}).id:race.value;
        const values={goalTitle:title.value,goalStatus:status.value,goalType:type.value,raceStage:stage.value,raceId,distance:distance.value};
        if(onSave)onSave(s,values);
        else C.editGoal(s,goal.id,title.value,status.value,{type:type.value,raceStage:stage.value,raceId,distance:distance.value});
      });
    },{onSaved});
  }
  const athleteGoalType=type=>['race','community'].includes(goalType(type))?goalType(type):'fitness';
  const athleteGoalTypes={race:'Старт',fitness:'Форма',community:'Клуб'};
  function editAthleteGoal(c,goal=null){
    modal(goal?'Изменить цель':'Добавить цель',form=>{
      const title=input('text',goal?.title||'','Например, пробежать полумарафон');title.maxLength=500;
      const type=select(Object.entries(athleteGoalTypes),athleteGoalType(goal?.type));
      const race=select([['','Не выбран'],...raceCatalog(state(),{includeRecommended:true}).map(r=>[r.id,r.name+' · '+formatDate(r.date)])],raceById(state(),goal?.raceId)?.id||'');
      const stage=select(Object.entries(RACE_STAGES),goal?.raceStage||'choosing');
      const distance=input('text',goal?.distance||'','Например, 10 км');distance.maxLength=45;
      const raceFields=append(el('div',null,'stack'),field('Старт',race),field('Этап',stage),field('Дистанция',distance));
      function refresh(){raceFields.hidden=type.value!=='race';if(!race.value)stage.value='choosing';}
      type.addEventListener('change',refresh);race.addEventListener('change',refresh);refresh();
      append(form,field('Цель',title),field('Тип цели',type),raceFields,
        goal&&goal.status!=='Желание клиента'&&text('Если изменить содержание согласованной цели, она станет пожеланием для повторного согласования с тренером.'));
      const own=s=>{if(ui.role!=='athlete'||previewAthlete(s,ui.previewAthleteId)?.id!==c.id)throw Error('Открой свою карточку спортсмена');};
      if(goal)form.append(button('Удалить цель',()=>modal('Удалить цель?',confirm=>{
        confirm.append(text(goal.title));
        return ()=>commit(s=>{own(s);C.removeAthleteGoal(s,c.id,goal.id,goal.updatedAt);});
      },{saveLabel:'Удалить',saveClass:'danger'}),'subtle danger'));
      return ()=>commit(s=>{
        own(s);if(!goal&&!type.value)throw Error('Выбери тип цели');
        C.saveAthleteGoal(s,c.id,{title:title.value,type:goal&&type.value===athleteGoalType(goal.type)?goalType(goal.type)||null:type.value,raceId:race.value,raceStage:stage.value,distance:distance.value},
          {goalId:goal?.id,expectedUpdatedAt:goal?.updatedAt});
      });
    });
  }
  function athleteGoalCards(c){
    const current=Object.values(state().goals).filter(goal=>goal.clientId===c.id&&!goal.deletedAt);
    if(c.athlete?.goalId)current.sort((a,b)=>Number(b.id===c.athlete.goalId)-Number(a.id===c.athlete.goalId));
    return append(el('div',null,'stack'),...(current.length?current.map(goal=>{
      const race=goal.raceId&&raceById(state(),goal.raceId);
      const type=athleteGoalTypes[athleteGoalType(goal.type)];
      const status=goal.status==='Желание клиента'?'На согласовании':goal.status;
      const raceDetails=[race?.date?formatDate(race.date):goal.sourceEventDate&&formatDate(goal.sourceEventDate),goal.distance,RACE_STAGES[goal.raceStage]].filter(Boolean).join(' · ');
      const card=append(el('article',null,'panel stack athlete-goal-card'),
        append(el('div',null,'personal-card-header'),el('h2',goal.title),button('Изменить',()=>editAthleteGoal(c,goal),'subtle')),
        row(el('span',type,'chip'),el('span',status,'chip'+(goal.status==='Желание клиента'?' goal-pending':''))),
        goal.type==='race'&&raceDetails&&text(raceDetails));
      card.id='goal-'+goal.id;card.tabIndex=-1;return card;
    }):[text('Целей пока нет.') ]));
  }
  function restrictions(c){
    const items=C.currentAthleteRestrictions(c);
    return append(el('div',null,'stack'),...(items.length?items.map(item=>append(el('article',null,'panel stack'),el('strong',item.text,'feature-copy'),text(item.kind))):[text('Не зафиксированы.')]));
  }
  function editRestrictions(c){
    const expected=C.currentAthleteRestrictions(c);
    modal('Ограничения',form=>{
      const list=el('div',null,'stack');const controls=[];
      function add(item={id:null,text:'',kind:'Сейчас'}){
        const note=el('textarea');note.rows=3;note.value=item.text;
        const kinds=['Сейчас','Постоянно учитывать','На этой неделе'];if(!kinds.includes(item.kind))kinds.push(item.kind);
        const kind=select(kinds,item.kind);
        const entry={id:item.id,note,kind};
        const remove=button('Удалить',()=>{controls.splice(controls.indexOf(entry),1);entry.element.remove();},'subtle danger');
        entry.element=append(el('div',null,'panel stack restriction-editor-row'),field('Описание',note),field('Когда учитывать',kind),row(remove));
        controls.push(entry);list.append(entry.element);
      }
      expected.forEach(add);if(!expected.length)add();
      append(form,list,button('+ Добавить ограничение',()=>add(),'subtle'));
      return ()=>commit(s=>{
        if(ui.role!=='athlete'||previewAthlete(s,ui.previewAthleteId)?.id!==c.id)throw Error('Открой свою карточку спортсмена');
        C.saveAthleteRestrictions(s,c.id,controls.map(({id,note,kind})=>({id,text:note.value,kind:kind.value})),{expected});
      });
    });
  }
  function goalRow(g,{compact=false,readOnly=false}={}) {
    const race=g.raceId&&raceById(state(),g.raceId);
    const wrap=append(el('div',null,'goal'),!compact&&el('div',g.title),row(...[GOAL_TYPES[goalType(g.type)],g.status,RACE_STAGES[g.raceStage]].filter(Boolean).map(label=>el('span',label,'chip'))));
    wrap.id='goal-'+g.id;wrap.tabIndex=-1;
    if(race||g.distance||g.sourceEventDate)wrap.append(text([race?.name,g.sourceEventDate||race?.date,g.distance,g.source==='TrainingPeaks'?'TrainingPeaks':null].filter(Boolean).join(' · ')));
    if(g.source==='TrainingPeaks'&&g.sourceEventDescription)wrap.append(text(g.sourceEventDescription,'feature-copy'));
    const controls=el('div',null,'goal-controls');
    if(g.deletedAt)controls.append(button('Восстановить',()=>commit(s=>C.deleteGoal(s,g.id,false))));
    else controls.append(button('Изменить',()=>editGoal(g),'subtle'),button('Удалить',async()=>{
      await commit(s=>C.deleteGoal(s,g.id,true));message('Цель перенесена в удалённые. Её можно восстановить.');
    },'subtle danger'));
    if(!readOnly)wrap.append(controls);
    if(!compact)return wrap;
    const detail=section(g.title,g.id+'-athlete-goal',[wrap]);detail.classList.add('athlete-goal-entry');return detail;
  }
  function goals(c, addGoal,{compact=false,readOnly=false}={}) {
    const all=Object.values(state().goals).filter(g=>g.clientId===c.id);
    const current=all.filter(g=>!g.deletedAt),removed=all.filter(g=>g.deletedAt);
    if(compact&&c.athlete?.goalId)current.sort((a,b)=>Number(b.id===c.athlete.goalId)-Number(a.id===c.athlete.goalId));
    const results=el('div',null,'stack'),filter=el('div',null,'row catalog-quick');
    const keys=[['','Все'],...Object.entries(GOAL_TYPES).filter(([key])=>key==='race'||current.some(g=>goalType(g.type)===key))];
    let choice=ui.goalFilters?.[c.id]||'';
    if(!keys.some(([key])=>key===choice))choice='';
    function update(){
      for(const control of filter.children)control.setAttribute('aria-pressed',String(control.dataset.filter===choice));
      const selected=current.filter(g=>!choice||goalType(g.type)===choice);
      results.replaceChildren(...(selected.length?selected.map(goal=>goalRow(goal,{compact,readOnly})):[text('Целей пока нет')]));
    }
    for(const [key,label] of keys){
      const control=button(label,()=>{choice=key;(ui.goalFilters??={})[c.id]=key;update();});
      control.dataset.filter=key;filter.append(control);
    }
    update();
    const fold=section((compact?'Цели':'Цели клиента')+' · '+current.length,c.id+'-goals',[
      row(!readOnly&&button('Добавить цель',addGoal,'subtle'),current.length&&filter),results,
      !readOnly&&removed.length&&section('Удалённые цели · '+removed.length,c.id+'-deleted-goals',removed.map(goal=>goalRow(goal)))
    ]);
    if(compact)fold.classList.add('athlete-goals-fold');
    return fold;
  }
  function races({participantId,visibleClient=()=>true,heading}={}) {
    const page=el('div',null,'race-page stack'),current=state();
    const catalog=raceCatalog(current,{includeRecommended:true}).map(race=>{
      const shortName=race.shortName || (/mitja marat[oó].*barcelona|barcelona.*half marathon/i.test(race.name)
        ? 'Барселона · полумарафон' : race.name);
      return {
        race,shortName,...raceCategory(race),people:raceParticipants(current,race)
          .filter(goal=>(participantId===undefined||goal.clientId===participantId)&&visibleClient(current.clients[goal.clientId])),
        search:[race.name,race.place,shortName].map(C.normalizeSearch).join(' ')
      };
    });
    const years=[...new Set(['2026','2027',...catalog.map(({race})=>race.date.slice(0,4))])].sort().reverse();
    const yearMenu=el('details',null,'race-year');
    const yearLabel=el('summary');
    const yearOptions=el('div',null,'race-year-options');
    let year=ui.raceYear??'2027';
    for(const [value,label] of [...years.map(value=>[value,value]),['','Все сезоны']]){
      const option=button(label,()=>{
        year=value;ui.raceYear=value;yearMenu.open=false;yearLabel.focus();refresh();
      });
      option.dataset.year=value;yearOptions.append(option);
    }
    yearMenu.addEventListener('keydown',e=>{
      if(e.key==='Escape'&&yearMenu.open){yearMenu.open=false;yearLabel.focus();}
    });
    append(yearMenu,yearLabel,yearOptions);
    const query=input('search',ui.raceQuery||'','Поиск старта или участника');
    const quick=el('div',null,'row catalog-quick race-quick');
    quick.setAttribute('role','group');quick.setAttribute('aria-label','Фильтры стартов');
    const secondary=el('div',null,'row catalog-quick');
    const controls=[];
    for(const [container,key,value,label] of [
      [quick,'raceRegion','serbia','Сербия'],
      [quick,'raceDiscipline','Трейл','Трейл'],
      [quick,'raceDiscipline','Шоссе','Шоссе'],
      [quick,'raceRegion','abroad','Не Сербия']
    ]){
      const control=button(label,()=>{ui[key]=ui[key]===value?null:value;refresh();});
      controls.push([control,key,value]);container.append(control);
    }
    const teamMode=()=>ui.raceTeam??false;
    let teamTap=null;
    const team=button('Мы бежим',()=>{
      const now=performance.now();
      if(teamMode()&&teamTap!==null&&now-teamTap<=450){
        ui.raceTeam=false;
        ui.raceRegion=ui.raceDiscipline=null;
        ui.raceDetailed=false;
        query.value='';year=ui.raceYear='2027';history.open=false;yearMenu.open=false;
        teamTap=null;
        setView();
      }else{
        teamTap=teamMode()?now:null;
        ui.raceTeam=true;
      }
      refresh();
    });
    const allRaces=button('Все старты',()=>{teamTap=null;ui.raceTeam=false;refresh();});
    secondary.prepend(team,allRaces);
    const list=el('div',null,'race-months');
    const pastList=el('div',null,'race-months');
    pastList.id='race-past-calendar';
    const history=section('Прошедшие','race-history',[pastList]);
    history.classList.add('race-history');
    const view=button('Подробнее',()=>{
      ui.raceDetailed=!ui.raceDetailed;
      setView();
    },'race-view-toggle');
    list.id='race-calendar';
    view.setAttribute('aria-controls',list.id+' '+pastList.id);
    function setView(){
      view.textContent=ui.raceDetailed?'Кратко':'Подробнее';
      view.setAttribute('aria-pressed',String(!!ui.raceDetailed));
      for(const target of [list,pastList])target.classList.toggle('race-view-compact',!ui.raceDetailed);
    }
    const monthFormat=new Intl.DateTimeFormat('ru-RU',{month:'long',year:'numeric',timeZone:'UTC'});
    const dateLabel=race=>{
      if(race.date.length===7)return 'Дата уточняется';
      if(!race.endDate||race.date===race.endDate)return formatDate(race.date);
      return race.date.slice(0,7)===race.endDate.slice(0,7)
        ? race.date.slice(-2).replace(/^0/,'')+'–'+formatDate(race.endDate)
        : formatDate(race.date)+' – '+formatDate(race.endDate);
    };
    function compactDate(race){
      if(race.date.length===7)return '—';
      const first=Number(race.date.slice(-2));
      if(!race.endDate||race.date===race.endDate)return String(first);
      const last=Number(race.endDate.slice(-2));
      return race.date.slice(0,7)===race.endDate.slice(0,7)
        ? first+'–'+last : first+'/'+Number(race.date.slice(5,7))+'–'+last+'/'+Number(race.endDate.slice(5,7));
    }
    function card({race,shortName,region,discipline,significant,people}){
      const details=section('',race.id,[]);
      details.classList.add('race-card');
      details.dataset.category=region==='serbia'?'serbia':significant?'significant':region==='abroad'?'abroad':'';
      if(race.featured)details.classList.add('race-featured');
      const summary=details.querySelector('summary'),body=details.querySelector('.fold-body');
      const meta=[dateLabel(race),race.place].filter(Boolean).join(' · ');
      function overview(className){
        const tags=el('span',null,'row race-tags');
        if(discipline)tags.append(el('span',discipline,'chip'));
        if(significant)tags.append(el('span','Знаковый','chip race-significant'));
        if(people.length)tags.append(el('span','Участники · '+people.length,'chip emphasis'));
        return append(el('span',null,'race-overview '+className),
          el('span',race.name,'race-name'),el('span',meta,'race-meta'),tags.childElementCount&&tags);
      }
      const day=el('span',compactDate(race),'race-compact-date');
      day.setAttribute('aria-hidden','true');
      const short=el('span',shortName,'race-name race-short-name');
      short.title=race.name;
      append(summary,append(el('span',null,'race-compact-summary'),day,short,el('span',dateLabel(race),'visually-hidden')),
        overview('race-detail-summary'));
      body.append(overview('race-compact-overview'));
      if(race.distances?.length){
        body.append(append(el('div',null,'race-detail'),el('h3',race.distanceYear?'Дистанции '+race.distanceYear:'Дистанции'),
          append(el('div',null,'row race-distances'),...race.distances.map(distance=>el('span',distance,'chip')))));
      }
      const entrants=append(el('div',null,'race-detail'),el('h3','Участники'));
      for(const goal of people){
        const label=goal.raceStage==='registered'?'Есть регистрация':'Планирует';
        const person=button('',()=>openClient(goal.clientId,'goal',goal.id),'race-person');
        append(person,el('span',current.clients[goal.clientId].name),text([goal.distance,label].filter(Boolean).join(' · ')));
        entrants.append(person);
      }
      if(!people.length)entrants.append(text('Пока без участников'));
      body.append(entrants);
      if(race.url&&/^https?:\/\//i.test(race.url)){
        const source=link('Источник · сайт старта ↗',race.url,'inline-link race-source');
        source.target='_blank';source.rel='noopener noreferrer';body.append(source);
      }
      if(race.note)body.append(text(race.note,'race-note'));
      return details;
    }
    function refresh(){
      ui.raceQuery=query.value;
      yearLabel.textContent=year||'Все сезоны';
      yearLabel.setAttribute('aria-label','Сезон · '+yearLabel.textContent);
      for(const option of yearOptions.children)option.setAttribute('aria-pressed',String(option.dataset.year===year));
      for(const [control,key,value] of controls)control.setAttribute('aria-pressed',String(ui[key]===value));
      const byPerson=teamMode(),today=C.localDate();
      team.setAttribute('aria-pressed',String(byPerson));
      allRaces.setAttribute('aria-pressed',String(!byPerson));
      view.hidden=byPerson;
      const keywords=query.value.split(/\s+/).map(C.normalizeSearch).filter(Boolean);
      drawList(list,false,{byPerson,today,keywords});
      if(history.open)drawList(pastList,true,{byPerson,today,keywords});
    }
    function drawList(target,past,{byPerson,today,keywords}){
      const months=new Map();
      for(const entry of past?[...catalog].reverse():catalog){
        const {race,search}=entry;
        const ending=race.endDate||race.date;
        if((ending<today.slice(0,ending.length))!==past
          ||(year&&!race.date.startsWith(year))||(ui.raceRegion&&entry.region!==ui.raceRegion)
          ||(ui.raceDiscipline&&entry.discipline!==ui.raceDiscipline))continue;
        const people=entry.people.filter(({clientId})=>past||current.clients[clientId]?.status==='Активный');
        const key=race.date.slice(0,7);
        if(byPerson){
          for(const goal of people){
            const name=current.clients[goal.clientId].name;
            if(!keywords.every(word=>(search+' '+C.normalizeSearch(name)).includes(word)))continue;
            if(!months.has(key))months.set(key,new Map());
            const dayKey=race.date.length===7?race.date+'-32':race.date;
            const dates=months.get(key);
            if(!dates.has(dayKey))dates.set(dayKey,[]);
            const person=button('',()=>openClient(goal.clientId,'goal',goal.id),'race-person race-participant');
            append(person,el('strong',name),text([entry.shortName,goal.distance,race.endDate&&dateLabel(race)].filter(Boolean).join(' · ')));
            dates.get(dayKey).push(person);
          }
        }else if(keywords.every(word=>search.includes(word))){
          if(!months.has(key))months.set(key,[]);
          months.get(key).push(card({...entry,people}));
        }
      }
      target.replaceChildren(...[...months].map(([month,rows])=>{
        const label=monthFormat.format(new Date(month+'-01T12:00:00Z')).replace(/ г\.$/,'');
        const content=byPerson?[...rows].map(([day,people])=>append(el('div',null,'race-participant-day'),
          el('h3',day.endsWith('-32')?'Дата уточняется':formatDate(day)),...people)):rows;
        return append(el('section',null,'race-month'),el('h2',label,'race-month-title'),...content);
      }));
      if(!months.size)target.append(text(past?'Прошедших стартов не найдено':'Предстоящих стартов не найдено'));
    }
    query.addEventListener('input',refresh);
    history.addEventListener('toggle',()=>{if(history.open)refresh();});
    const create=button('Добавить старт',()=>modal('Новый старт',form=>{
      const name=input('text'),date=input('date'),place=input('text');name.maxLength=120;place.maxLength=160;
      const region=select([['','Не указано'],['serbia','Сербия'],['abroad','За рубежом']],'');
      const discipline=select([['','Не указано'],'Трейл','Шоссе'],'');
      append(form,field('Название',name),field('Дата',date),field('Место',place),field('Страна',region),field('Тип',discipline));
      return ()=>commit(s=>C.defineRace(s,{name:name.value,date:date.value,place:place.value,region:region.value,discipline:discipline.value}));
    }),'subtle');
    query.setAttribute('aria-label','Поиск старта или участника');
    append(page,heading?heading(create):append(el('div',null,'page-title'),el('h1','Старты'),create),query,
      append(el('div',null,'race-filter-box'),quick,append(el('div',null,'race-filter-head'),secondary,yearMenu)),
      append(el('div',null,'race-list-tools'),view,history),list);
    setView();refresh();return page;
  }
  return {profile,personalProfile,devices,profileEditor,training,bodyMeasurements,athleteGoalCards,editAthleteGoal,restrictions,editRestrictions,tests,wellbeingHistory,journal,telegramOptions,openTelegram,goals,races,reviewGoal:(c,proposal,onSave,onSaved)=>editGoal({...proposal,clientId:c.id,id:'new-'+c.id},onSave,onSaved)};
}
