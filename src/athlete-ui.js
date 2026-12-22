import {athleteMetric,athleteRunProfile,athleteZones,saveAthleteLt1,ATHLETE_METRICS,ATHLETE_STATUSES} from './athlete.js';
import {localDate,validDate} from './model-utils.js';
import {latestGarminPulse} from './garmin-data.js';

const number=value=>new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2}).format(value);
const fullDate=day=>day.split('-').reverse().join('.');
const duration=seconds=>Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
const pulseNames={lt1:'LT1 / АэП',lthr:'LT2 / ПАНО',restHr:'RHR',maxHr:'Максимальный пульс'};
const summaryMetrics=[['restHr','RHR'],['lt1','LT1'],['lthr','LT2']];
const pulseHeadings={restHr:'RHR · Пульс покоя',lt1:'LT1 · Аэробный порог',lthr:'LT2 · Беговой порог'};
const athletePulseTitles={restHr:'Пульс покоя (RHR)',lt1:'Аэробный порог (LT1)',lthr:'Анаэробный порог (LT2)'};
const athletePulseDescriptions={
  restHr:'Частота сердечных сокращений в состоянии покоя. Позволяет наблюдать, как организм реагирует на нагрузку и восстановление. Сравнивай значения, полученные в похожих условиях, с собственной обычной частотой.',
  lt1:'Первый лактатный, или аэробный, порог. Примерно на этой интенсивности содержание лактата в крови начинает устойчиво повышаться над исходным уровнем. Это ориентир для спокойной аэробной работы.',
  lthr:'Второй лактатный, или анаэробный, порог. Это ориентир высокой, но ещё длительно поддерживаемой интенсивности. Его используют для расчёта беговых зон и назначения пороговых тренировок.'
};
const athleteZoneDescriptions={Z0:['Восстановление','Очень лёгкая нагрузка.'],Z1:['Выносливость','Спокойный аэробный бег.'],Z2:['Темп','Умеренно интенсивная устойчивая работа.'],Z3:['Порог','Работа около бегового порога.'],Z4:['VO₂max','Интенсивные аэробные интервалы.'],Z5:['Анаэробная','Короткие очень интенсивные усилия.']};
const unavailablePulse={restHr:'Пульс покоя пока не измерен.',lt1:'Аэробный порог пока не определён.',lthr:'Рабочий беговой порог пока не определён.'};
const decisionConfidence={unknown:'уверенность не оценена',low:'низкая уверенность',medium:'средняя уверенность',high:'высокая уверенность'};
const zoneRange=(name,min,max)=>name==='Z0'?'≤'+max:name==='Z5'?'≥'+min:min+'–'+max;
function metricValue(metric,value){
  const unit=ATHLETE_METRICS[metric]?.[1];
  return unit==='pace'?duration(value)+' /км':unit==='seconds'?duration(value):unit==='minutes'?Math.floor(value/60)+' ч '+value%60+' мин':number(value)+(unit?' '+unit:'');
}
const groupFor=e=>e.kind==='decision'?'decisions':e.kind==='test'?'tests':e.kind==='zones'?'zones':e.kind==='device'?'devices':e.kind==='observation'?'recovery':'applications';
const groups=[['decisions','Другие показатели'],['tests','Тесты и результаты'],['zones','Прежние зоны'],['devices','Устройства'],
  ['recovery','Восстановление'],['applications','TrainingPeaks и задания']];
const groupName=entry=>groups.find(([key])=>key===groupFor(entry))?.[1]||'Тренировочные данные';
function titleFor(entry){
  if(entry.kind==='decision')return pulseNames[entry.metric];
  if(entry.kind==='zones')return 'Зоны бега';
  if(entry.kind==='device')return 'Часы и датчик';
  if(entry.kind==='observation')return 'Сон';
  if(entry.kind==='snapshot')return entry.metrics?.maxHr!=null?'Профиль TrainingPeaks':'Порог в TrainingPeaks';
  return entry.title;
}
function shortValue(entry){
  if(entry.kind==='decision')return number(entry.value)+' уд/мин';
  if(entry.kind==='test'&&entry.metrics?.lthr!=null)return number(entry.metrics.lthr)+' уд/мин';
  if(entry.kind==='zones')return entry.rows.length+' зон';
  if(entry.kind==='device')return entry.equipment?.watch||'';
  if(entry.kind==='observation'&&entry.metrics?.sleepMinutes!=null)return metricValue('sleepMinutes',entry.metrics.sleepMinutes);
  if(entry.kind==='snapshot'&&entry.metrics?.lthr!=null)return number(entry.metrics.lthr)+' уд/мин';
  return '';
}
const fromSleep=(c,item)=>item.metric==='restHr'&&item.references.some(ref=>c.athlete.entries[ref]?.kind==='observation'
  &&c.athlete.entries[ref].metrics?.sleepMin!=null);

export function athletePulseReading(c,metric,{today=localDate(),snapshot}={}){
  if(metric==='restHr'){
    const history=c.sportLog?.recovery??{};
    const manualDay=Object.keys(history).filter(day=>day<=today&&history[day].restingHeartRate!=null).sort().at(-1);
    const manual=history[manualDay], garmin=latestGarminPulse(snapshot,today);
    if(garmin&&(!manualDay||garmin.day>=manualDay))
      return {value:garmin.value,day:garmin.day,source:'Garmin',recovery:true};
    if(manual?.restingHeartRate!=null)
      return {value:manual.restingHeartRate,day:manualDay,source:manual.source||'Журнал восстановления',recovery:true};
  }
  const entry=athleteMetric(c,metric);
  if(metric==='restHr'&&entry?.status==='temporary'&&fromSleep(c,entry))
    return {value:null,sleepMinimum:entry.value,entry};
  const run=athleteRunProfile(c);
  const legacy=c.athlete&&!run?null:c.training;
  const stored=Number.isFinite(legacy?.[metric])?legacy[metric]:null;
  const candidate=metric==='lthr'&&legacy?.status==='candidate'?stored:null;
  if(entry)return {value:entry.value,entry};
  return {value:metric==='lthr'&&run?run.value:candidate!=null?null:stored,
    day:legacy?.date,source:legacy?.source,candidate};
}

export function createAthleteUI({ui,el,append,button,text,section,navigate,renderRestrictions,logUI,garminData,zoneTask,modal,input,select,field,commit}){
  let trail=[],origin=null;
  const clientRoute=c=>'#client/'+c.id;
  const summaryRoute=c=>ui.role==='athlete'?'#profile/physiology':clientRoute(c);
  const route=(c,id)=>'#client/'+c.id+'/training/'+id;
  const metricRoute=(c,metric)=>clientRoute(c)+'/metric/'+metric;
  function openEntry(c,id,source=null){
    if(!c.athlete?.entries[id])return;
    if(ui.role==='athlete'&&c.athlete.entries[id].kind==='test'){navigate('#progress');return;}
    const current=location.hash.split('/');
    if(current[1]!==c.id||current[2]!=='training'||!current[3]){
      trail=[];origin=source;
    }else if(trail.at(-1)!==current[3])trail=[current[3]];
    const existing=trail.indexOf(id);trail=existing<0?[...trail,id]:trail.slice(0,existing+1);
    navigate(route(c,id));
  }
  function back(c,entry){
    trail.pop();
    if(trail.length){navigate(route(c,trail.at(-1)));return;}
    if(summaryMetrics.some(([metric])=>metric===origin)){navigate(metricRoute(c,origin));return;}
    if(entry.kind==='observation'||origin==='recovery'){
      ui.open.add(c.id+'-athlete-recovery');
      navigate(clientRoute(c)+'/recovery');return;
    }
    if(origin==='summary'||Object.values(c.athlete.current).includes(entry.id)&&entry.metric!=='maxHr'){
      navigate(summaryRoute(c));return;
    }
    if(ui.role==='athlete'){navigate(entry.kind==='device'?'#profile/details':'#profile/physiology');return;}
    ui.open.add(c.id+'-zones');ui.open.add(groupFor(entry)==='tests'?c.id+'-test-results':c.id+'-athlete-'+groupFor(entry));
    ui.athleteReturnEntry=entry.id;navigate('#client/'+c.id+'/training');
  }
  function storedZones(c){
    return athleteZones(c)||(!c.athlete||c.athlete.runProfile?c.zones:null);
  }
  function pulseReadings(c){
    const context={today:localDate(),snapshot:garminData(c)};
    return summaryMetrics.map(([metric,label])=>{
      const {value,sleepMinimum}=athletePulseReading(c,metric,context);
      const reading=value!=null?number(value):sleepMinimum!=null?'≈ '+number(sleepMinimum):'—';
      return {metric,label,value,sleepMinimum,reading};
    });
  }
  const pulseSummary=c=>pulseReadings(c).map(({label,reading})=>label+' '+reading).join(' · ');
  function pulseSections(c,{overview=false}={}){
    const run=athleteRunProfile(c);
    const metrics=el('div',null,'athlete-metrics');
    const preview=el('span',null,'athlete-pulse-preview');
    for(const {metric,label,value,sleepMinimum,reading} of pulseReadings(c)){
      const labelAndValue=label+' · '+(value!=null?metricValue(metric,value):sleepMinimum!=null?'ночной минимум '+metricValue(metric,sleepMinimum):'нет данных');
      const item=append(overview?el('div',null,'athlete-metric athlete-metric-static'):button('',()=>navigate(metricRoute(c,metric)),'athlete-metric'),text(label),el('strong',reading));
      item.setAttribute('aria-label',labelAndValue);
      metrics.append(item);
      preview.append(append(el('span'),el('span',label),el('strong',reading)));
    }
    const pulsePanel=append(el('section',null,'athlete-pulse-summary'),
      overview?el('strong','Пульс'):append(button('',()=>navigate(metricRoute(c,'pulse')),'athlete-readout'),el('strong','Пульс')),metrics);
    const zones=storedZones(c);
    const showZones=()=>!run&&zones&&c.athlete?openEntry(c,zones.id,'summary'):navigate(clientRoute(c)+'/metric/zones');
    const zonePanel=append(overview?el('div',null,'stack athlete-zones-summary'):button('',showZones,'athlete-zones-summary athlete-readout'),el('strong','Пульсовые зоны'));
    if(zones?.rows?.length)zonePanel.append(append(el('span',null,'athlete-zone-scale'),
      ...zones.rows.map(([name,min,max])=>append(el('span',null,'athlete-zone'),el('strong',name),el('span',zoneRange(name,min,max))))));
    else zonePanel.append(text(run?.profile.trainingPeaks==='default_only'?'Индивидуальные зоны не настроены':'Границы зон пока не внесены.'));
    return {panels:[pulsePanel,zonePanel],preview};
  }
  function physiology(c){return append(el('div',null,'stack'),...pulseSections(c,{overview:true}).panels);}
  function physiologyLinks(c,shortcut){
    return append(el('div',null,'stack'),...summaryMetrics.map(([metric])=>shortcut(athletePulseTitles[metric],null,metricRoute(c,metric))),
      shortcut('Пульсовые зоны','Что означает каждая зона',metricRoute(c,'zones')));
  }
  function summary(c,goals,trainingPlan){
    const {panels,preview}=pulseSections(c);
    const out=append(el('div',null,'stack'),trainingPlan,...panels,...logUI.summary(c));
    if(renderRestrictions)out.append(renderRestrictions(c));
    if(goals)out.append(goals);
    const progress=ui.role==='athlete';
    const key=c.id+(progress?'-athlete-progress-summary':'-athlete-summary');
    if(progress){
      ui.athleteSummarySeen??=new Set();
      if(!ui.athleteSummarySeen.has(c.id)){ui.athleteSummarySeen.add(c.id);ui.open.add(key);}
    }
    const fold=section('Спортсмен',key,[out]);
    fold.classList.add('panel','athlete-summary');
    fold.firstElementChild.append(preview);
    return fold;
  }
  function entryRow(c,entry,source){
    const item=append(button('',()=>openEntry(c,entry.id,source),'account-line account-link athlete-row'),
      append(el('span',null,'account-label'),el('span',titleFor(entry)),el('small',fullDate(entry.day))),
      el('span',shortValue(entry),'account-value'));
    item.id='athlete-row-'+entry.id;return item;
  }
  function testEntries(c,excluded=new Set()){
    return Object.values(c.athlete?.entries||{}).filter(entry=>entry.kind==='test'&&!excluded.has(entry.id))
      .sort((a,b)=>b.day.localeCompare(a.day)||a.id.localeCompare(b.id)).map(entry=>entryRow(c,entry));
  }
  function details(c,{includeTests=true}={}){
    const out=el('div',null,'stack athlete-data');out.id='athlete-details-'+c.id;
    const entries=Object.values(c.athlete.entries).sort((a,b)=>b.day.localeCompare(a.day)||a.id.localeCompare(b.id));
    const current=new Set(Object.values(c.athlete.current));
    for(const [group,title] of groups){
      if(group==='recovery'||group==='tests'&&!includeTests)continue;
      const selected=entries.filter(e=>groupFor(e)===group&&(!current.has(e.id)||e.metric==='maxHr'));
      if(selected.length)out.append(section(title,c.id+'-athlete-'+group,selected.map(e=>entryRow(c,e))));
    }
    return out;
  }
  function logPage(c,kind){
    const observations=kind==='recovery'?Object.values(c.athlete?.entries||{})
      .filter(entry=>entry.kind==='observation').sort((a,b)=>b.day.localeCompare(a.day))
      .map(entry=>entryRow(c,entry,'recovery')):[];
    return logUI.page(c,kind,observations,{back:ui.role==='athlete'?(kind==='load'?'#progress':'#profile/physiology'):clientRoute(c)});
  }
  function editLt1(c){
    const previous=athleteMetric(c,'lt1');
    modal('Аэробный порог LT1',form=>{
      const pulse=input('number',previous?.value??'');
      pulse.min=30;pulse.max=250;pulse.step=1;
      const day=input('date');day.max=localDate();
      const status=select([['historical','Подтверждённый замер'],['working','Рабочая оценка']],'historical');
      const source=input('text','','Например, ступенчатый тест');source.maxLength=300;
      const note=el('textarea');note.rows=2;note.maxLength=600;
      append(form,text(c.name),field('LT1, уд/мин',pulse),field('Дата замера или оценки',day),field('Статус',status),
        field('Источник',source),field('Комментарий',note));
      return ()=>commit(s=>saveAthleteLt1(s.clients[c.id],{value:pulse.valueAsNumber,day:day.value,source:source.value,
        status:status.value,note:note.value.trim(),expected:previous?.id??null}));
    });
  }
  function pulseDetails(c,metric,context){
    const {value,day,source,entry,sleepMinimum,recovery,candidate}=athletePulseReading(c,metric,context);
    const run=metric==='lthr'?athleteRunProfile(c):null;
    const evidence=entry&&c.athlete.sources[entry.sourceId];
    const next=run?.taskId&&zoneTask?.(c.id,run.taskId);
    const status=[run?.origin||ATHLETE_STATUSES[entry?.status],run?.confidence||decisionConfidence[entry?.confidence]]
      .filter(Boolean).join(' · ');
    const measured=run?.measurementDay;
    const sourceDay=evidence?.day||day;
    const sourceLabel=evidence?.label||source;
    const sourceDate=validDate(sourceDay)&&sourceDay!==measured&&sourceDay!==run?.profile.checkedOn;
    const sourceLine=[sourceLabel,sourceDate&&fullDate(sourceDay)].filter(Boolean).join(' · ');
    const captions=[...new Set([run?.note,entry?.note,evidence?.note].filter(Boolean))];
    const settings=metric==='restHr'&&Object.values(c.athlete?.entries??{})
      .filter(item=>item.kind==='snapshot'&&item.metrics?.restHr!=null).sort((a,b)=>b.day.localeCompare(a.day))[0];
    const body=append(el('section',null,'panel stack'),el('h2',pulseHeadings[metric]),
      value!=null?el('strong',metricValue(metric,value),'athlete-detail-value'):text(unavailablePulse[metric]),
      status&&text(status),
      validDate(measured)&&text('Дата исходного замера · '+fullDate(measured)),
      sourceLine&&(value!=null||candidate!=null||entry)&&text('Источник · '+sourceLine),
      run&&text('Сверка TrainingPeaks · '+fullDate(run.profile.checkedOn)),
      run?.profile.trainingPeaks==='default_only'&&text('В TrainingPeaks указан только общий профиль Default HR.'),
      sleepMinimum!=null&&text('Минимум ЧСС во сне · '+metricValue(metric,sleepMinimum)+'. Отдельного замера пульса покоя нет.'),
      settings&&text('Пульс покоя в настройках TrainingPeaks · '+metricValue('restHr',settings.metrics.restHr)+' · '+fullDate(settings.day)),
      candidate!=null&&text('Предварительная оценка · '+metricValue(metric,candidate)+'. Требует проверки.'),
      ...captions.map(note=>text(note)),
      entry&&button('Открыть запись показателя',()=>openEntry(c,entry.id,metric),'subtle'),
      metric==='lt1'&&ui.role==='superadmin'&&c.athlete&&button('Внести LT1',()=>editLt1(c),'subtle'),
      ui.role!=='athlete'&&(metric==='restHr'||recovery)&&button('К журналу восстановления',()=>navigate(clientRoute(c)+'/recovery'),'subtle'),
      metric==='lthr'&&button('Пульсовые зоны',()=>navigate(metricRoute(c,'zones')),'subtle'),
      next&&button('К задаче · '+next.title,()=>navigate(clientRoute(c)+'/task/'+next.id),'subtle'));
    return body;
  }
  function simpleMetricPage(c,metric){
    const back=button('‹',()=>navigate(summaryRoute(c)),'subpage-back');back.setAttribute('aria-label','К пульсу и зонам');
    const title=metric==='zones'?'Пульсовые зоны':athletePulseTitles[metric];
    const page=append(el('div',null,'stack-lg'),append(el('header',null,'subpage-heading'),
      append(el('div',null,'subpage-title'),back,el('h1',title))));
    if(metric==='zones'){
      const zones=storedZones(c),run=athleteRunProfile(c);
      if(!zones?.rows?.length)page.append(text('Индивидуальные границы зон пока не внесены.'));
      const rows=new Map(zones?.rows?.map(([name,min,max])=>[name,zoneRange(name,min,max)+' уд/мин'])||[]);
      const threshold=run?.value??zones?.lthr;
      return append(page,threshold!=null&&append(el('div',null,'panel stack'),text('Рабочий беговой порог'),el('strong',metricValue('lthr',threshold),'athlete-detail-value')),
        text('Пульсовые зоны помогают выбирать интенсивность по задаче тренировки. Следуй границам своего плана.'),
        ...Object.entries(athleteZoneDescriptions).map(([zone,[name,description]])=>append(el('article',null,'panel stack athlete-zone-description'),
          append(el('div',null,'row between'),el('strong',zone+' · '+name),rows.has(zone)&&el('strong',rows.get(zone))),text(description))));
    }
    const {value,day,entry,sleepMinimum,candidate}=athletePulseReading(c,metric,{today:localDate(),snapshot:garminData(c)});
    const measured=metric==='lthr'?athleteRunProfile(c)?.measurementDay:null;
    const recorded=measured||day||entry?.day;
    const result=value!=null?metricValue(metric,value):sleepMinimum!=null?'≈ '+metricValue(metric,sleepMinimum):'—';
    return append(page,append(el('section',null,'panel stack'),el('strong',result,'athlete-detail-value'),
      validDate(recorded)&&text('Данные от '+fullDate(recorded)),
      sleepMinimum!=null?text('Минимум ЧСС во сне. Отдельного замера пульса покоя пока нет.'):value==null?text(unavailablePulse[metric]):entry?.status==='temporary'&&text('Приблизительная оценка'),
      candidate!=null&&text('Предварительная оценка · '+metricValue(metric,candidate)+'. Ожидает проверки тренером.')),
      append(el('section',null,'panel stack'),el('h2','Что это значит'),el('p',athletePulseDescriptions[metric],'feature-copy')));
  }
  function metricPage(c,metric){
    if(ui.role==='athlete'&&metric!=='pulse')return simpleMetricPage(c,metric);
    const run=athleteRunProfile(c);
    const title=metric==='zones'?'Пульсовые зоны':'Пульсовые показатели';
    const page=append(el('div',null,'stack-lg athlete-entry-page'),
      button(ui.role==='athlete'?'← К пульсу и зонам':'← К спортсмену',()=>navigate(summaryRoute(c)),'back subtle'),text(c.name),el('h1',title));
    if(metric==='zones'){
      const zones=storedZones(c);
      let next;
      if(run){
        const {profile,decision}=run;
        const source=decision&&c.athlete.sources[decision.sourceId];
        next=run.taskId&&zoneTask?.(c.id,run.taskId);
        append(page,run.value!=null&&el('strong','Беговой порог: '+number(run.value)+' уд/мин','athlete-detail-value'),
          (run.origin||run.confidence)&&text([run.origin,run.confidence].filter(Boolean).join(' · ')),
          run.measurementDay&&text('Дата исходного замера · '+fullDate(run.measurementDay)),
          !run.measurementDay&&source&&source.day!==profile.checkedOn&&text(source.label+' · '+fullDate(source.day)),
          text('Сверка TrainingPeaks · '+fullDate(profile.checkedOn)),
          profile.trainingPeaks==='default_only'&&text(run.value==null?'Индивидуальные зоны не настроены':'В TrainingPeaks указан только общий профиль Default HR.'),
          run.note&&text(run.note),
          !zones&&profile.trainingPeaks==='individual'&&text('Подтверждённые границы зон ещё не внесены.'));
      }
      if(zones?.rows?.length)page.append(append(el('div',null,'athlete-zone-table'),
        ...zones.rows.map(([name,min,max])=>append(el('div',null,'detail-line'),text(name),el('strong',zoneRange(name,min,max)+' уд/мин')))),
        ...(!run?[zones.lthr&&'LTHR для сохранённых зон · '+zones.lthr+' уд/мин',zones.status,zones.source].filter(Boolean).map(value=>text(value)):[]));
      else if(!run)page.append(text('Зоны пока не внесены'));
      if(next)page.append(button('К задаче · '+next.title,()=>navigate(clientRoute(c)+'/task/'+next.id),'subtle'));
    }else{
      const metrics=summaryMetrics.map(([key])=>key);
      const order=metric==='pulse'?metrics:[metric,...metrics.filter(key=>key!==metric)];
      const context={today:localDate(),snapshot:garminData(c)};
      page.append(...order.map(key=>pulseDetails(c,key,context)));
    }
    return append(page,button('Тренировочные данные',()=>navigate(clientRoute(c)+'/training'),'subtle'));
  }
  function entry(c,id){
    const item=c?.athlete?.entries[id];
    if(!item)return append(el('div',null,'stack'),button('← Тренировочные данные',()=>navigate('#client/'+c.id+'/training'),'back subtle'),text('Запись не найдена'));
    const index=trail.indexOf(id);
    if(index<0){trail=[id];origin=null;}else trail=trail.slice(0,index+1);
    const source=c.athlete.sources[item.sourceId];
    const page=append(el('div',null,'stack-lg athlete-entry-page'),
      button('← '+(trail.length>1?'Назад':Object.hasOwn(pulseHeadings,origin)?'К пульсовым показателям':
        item.kind==='observation'?'Восстановление':
        origin==='summary'||Object.values(c.athlete.current).includes(item.id)&&item.metric!=='maxHr'?(ui.role==='athlete'?'К пульсу и зонам':'К спортсмену'):groupName(item)),()=>back(c,item),'back subtle'),
      text(c.name),el('h1',titleFor(item)),text(fullDate(item.day)));
    if(item.kind==='decision'){
      page.append(el('strong',metricValue(item.metric,item.value),'athlete-detail-value'));
      if(fromSleep(c,item))page.append(text('Минимальная ЧСС во сне. Отдельного замера пульса покоя нет.'));
      else if(item.status==='historical')page.append(text('По лабораторному тесту.'));
      else page.append(text('Рабочий показатель.'));
    }
    const metrics=el('div',null,'stack');
    const values=item.metrics||{};
    const line=(label,value)=>append(el('div',null,'detail-line'),text(label),el('strong',value));
    if(item.kind==='application'&&values.percentMin!=null&&values.percentMax!=null&&values.tempoMin!=null&&values.tempoMax!=null){
      metrics.append(line('Интенсивность',number(values.percentMin)+'–'+number(values.percentMax)+'% LTHR'),line('Пульс',number(values.tempoMin)+'–'+number(values.tempoMax)+' уд/мин'));
    }else for(const [metric,value] of Object.entries(values))metrics.append(line(pulseNames[metric]||ATHLETE_METRICS[metric][0],metricValue(metric,value)));
    if(metrics.children.length)page.append(metrics);
    if(item.rows){
      const rows=el('div',null,'athlete-zone-table');
      for(const [name,min,max] of item.rows)rows.append(line(name,(name==='Z0'?'≤'+max:name==='Z5'?'≥'+min:min+'–'+max)+' уд/мин'));
      page.append(rows);
    }
    for(const [key,label] of [['watch','Часы'],['sensor','Датчик'],['position','Расположение']])if(item.equipment?.[key])page.append(line(label,item.equipment[key]));
    const related=item.references.map(ref=>c.athlete.entries[ref]);
    if(related.length)page.append(append(el('section',null,'stack athlete-related'),el('h2','Посмотреть также'),...related.filter(ref=>ui.role!=='athlete'||ref.kind!=='test').map(ref=>entryRow(c,ref))));
    const full=append(el('div',null,'stack'),el('strong',item.title),text(ATHLETE_STATUSES[item.status]),item.note&&text(item.note),
      ...item.details.map(detail=>text(detail)),item.equipment?.basis&&text(item.equipment.basis),
      item.confidence&&text(decisionConfidence[item.confidence]),
      item.workoutId&&text('Тренировка TrainingPeaks · '+item.workoutId),el('strong','Источник'),text(source.label+' · '+fullDate(source.day)),source.note&&text(source.note));
    page.append(section('Подробности',c.id+'-athlete-evidence-'+item.id,[full]));
    return page;
  }
  return {summary,physiology,physiologyLinks,pulseSummary,details,testEntries,openEntry,entry,logPage,metricPage};
}
