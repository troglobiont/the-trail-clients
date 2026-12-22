import {id,localDate,validDate} from './model-utils.js';

export const ATHLETE_METRICS={
  lthr:['LTHR / ПАНО','уд/мин'],lt1:['LT1 / АэП','уд/мин'],restHr:['Пульс покоя','уд/мин'],maxHr:['Настройка Max HR','уд/мин'],
  peakHr:['Пиковая ЧСС','уд/мин'],vo2max:['VO₂max','мл/кг/мин'],paceLT1:['Темп АэП','pace'],paceLT2:['Темп ПАНО','pace'],
  workSeconds:['Длительность работы','seconds'],analysisSeconds:['Участок анализа','seconds'],
  sleepMin:['Минимум ЧСС сна','уд/мин'],sleepMax:['Максимум ЧСС сна','уд/мин'],sleepMinutes:['Сон','minutes'],sleepQuality:['Оценка сна приложением','%'],
  tempoMin:['Нижняя цель карточки','уд/мин'],tempoMax:['Верхняя цель карточки','уд/мин'],percentMin:['Нижний % LTHR','%'],percentMax:['Верхний % LTHR','%']
};
export const ATHLETE_STATUSES={historical:'Исторический ориентир',field_estimate:'Полевая оценка',working:'Рабочий',retained:'Сохранён ориентир',
  temporary:'Временно',snapshot:'Срез настроек',observation:'Наблюдение',coach_confirmed:'Со слов тренера',saved_readback:'Сохранено и перечитано',proposed:'Предложение'};
const kinds=['test','decision','zones','snapshot','device','observation','application'];
const accepted=['historical','working','retained','temporary'];
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
const key=v=>typeof v==='string'&&/^[-a-zA-Z0-9_]{1,180}$/.test(v)&&!['__proto__','constructor','prototype'].includes(v);
const short=(v,max=2000)=>typeof v==='string'&&v.length<=max;
const map=v=>object(v)&&Object.keys(v).length<=2000&&Object.keys(v).every(key);
const metrics=v=>object(v)&&Object.entries(v).every(([k,n])=>Object.hasOwn(ATHLETE_METRICS,k)&&Number.isFinite(n)&&n>=0&&n<=1e5);
const runOrigins={
  lab:'лаборатория',lab_plus_field:'лаборатория + полевая сверка',field_30min:'полевой тест 30′',
  field_30min_plus_10k:'полевой тест 30′ + контроль на 10 км',field_30min_plus_history:'полевой тест 30′ + история',
  field_plus_prior_test:'полевые тесты',empirical_plus_field:'рабочая оценка + полевая сверка',
  provisional_history:'временный расчёт по истории',provisional_field_history:'временный расчёт',
};
const runConfidence={high:'высокая уверенность',medium:'средняя уверенность',low:'низкая уверенность',
  low_medium:'низкая–средняя уверенность',historical_lab:'исторический тест · актуальность требует сверки'};
export const sameAthleteValue=(a,b)=>{
  if(a===b)return true;if(!object(a)||!object(b))return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((x,i)=>sameAthleteValue(x,b[i]));
  return Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>Object.hasOwn(b,k)&&sameAthleteValue(a[k],b[k]));
};
export function athleteMetric(client,metric){
  const athlete=client.athlete,entry=athlete?.entries[athlete.current[metric]];
  return entry?.kind==='decision'&&entry.metric===metric&&accepted.includes(entry.status)?entry:null;
}
export const athleteZones=client=>client.athlete?.entries[client.athlete.current.zones]||null;

export function saveAthleteLt1(client,{value,day,source,status,note='',expected},{today=localDate()}={}){
  if(!client?.athlete||client.mergedInto)throw Error('Спортивная карточка не найдена');
  if(!Number.isInteger(value)||value<30||value>250||!validDate(day)||day>today
    ||typeof source!=='string'||!source.trim()||source.length>300||!['working','historical'].includes(status))
    throw Error('Укажи ЧСС, дату, статус и источник LT1');
  const previous=client.athlete.current.lt1??null;
  if(previous!==expected)throw Error('LT1 уже изменился. Открой карточку заново');
  const reference=id('lt1-source'),decision=id('lt1-decision');
  return mergeAthlete(client,{
    ...client.athlete,
    sources:{...client.athlete.sources,[reference]:{id:reference,label:source.trim(),day}},
    entries:{...client.athlete.entries,[decision]:{id:decision,title:'Аэробный порог',kind:'decision',metric:'lt1',value,day,status,
      sourceId:reference,references:previous?[previous]:[],details:[],note,...(previous&&{previousId:previous})}},
    current:{...client.athlete.current,lt1:decision}
  },{expectedCurrent:{lt1:previous}});
}

export function athleteRunProfile(client){
  const profile=client.athlete?.runProfile;
  if(!profile)return null;
  const decision=athleteMetric(client,'lthr');
  const context=profile.decisionId===(decision?.id??null);
  const legacy=client.training;
  const legacyValue=legacy?.status==='working'&&Number.isFinite(legacy.lthr)?legacy.lthr:null;
  return {profile,decision,value:decision?.value??legacyValue,
    origin:context?runOrigins[profile.origin]:null,confidence:context?runConfidence[profile.confidence]:null,
    note:context?profile.note:null,measurementDay:context?profile.measuredOn:null,
    taskId:context?profile.followupTaskId:null};
}
export function validateAthlete(athlete){
  if(!object(athlete)||athlete.schemaVersion!==1||!/^\d{1,16}$/.test(athlete.trainingPeaksId)||!map(athlete.sources)||!map(athlete.entries)||!object(athlete.current)
    ||athlete.goalId!=null&&!key(athlete.goalId)||!short(athlete.raceStatus||'',300)
    ||!object(athlete.restrictions)||!['unknown','reported'].includes(athlete.restrictions.status)
    ||athlete.restrictions.text!==null&&!short(athlete.restrictions.text)||athlete.restrictions.day!==null&&!validDate(athlete.restrictions.day))
    throw Error('Проверь структуру спортивной карточки');
  for(const [id,s] of Object.entries(athlete.sources))if(!object(s)||s.id!==id||!short(s.label,300)||!s.label.trim()
    ||!validDate(s.day)||!short(s.note||''))throw Error('Проверь источник спортивных данных');
  for(const [id,e] of Object.entries(athlete.entries)){
    if(!object(e)||e.id!==id||!kinds.includes(e.kind)||!short(e.title,180)||!e.title.trim()||!validDate(e.day)
      ||!Object.hasOwn(athlete.sources,e.sourceId)||!Object.hasOwn(ATHLETE_STATUSES,e.status)||!short(e.note||'')
      ||!Array.isArray(e.references)||e.references.length>40||e.references.some(ref=>!key(ref)||ref===id||!Object.hasOwn(athlete.entries,ref))
      ||!Array.isArray(e.details)||e.details.length>30||e.details.some(t=>!short(t,1000))
      ||e.metrics!==undefined&&!metrics(e.metrics))throw Error('Проверь запись спортивных данных');
    if(e.kind==='decision'&&(!['lthr','lt1','restHr','maxHr'].includes(e.metric)||!Number.isFinite(e.value)||e.value<20||e.value>255
      ||e.previousId!=null&&(!e.references.includes(e.previousId)||athlete.entries[e.previousId]?.kind!=='decision')))
      throw Error('Проверь решение по спортивному показателю');
    if(e.kind==='zones'){
      if(!Array.isArray(e.rows)||e.rows.length!==6||e.rows.some((r,i)=>!Array.isArray(r)||r.length!==3||r[0]!=='Z'+i
        ||!Number.isInteger(r[1])||!Number.isInteger(r[2])||r[1]<0||r[2]>255||r[1]>r[2]||i>0&&r[1]!==e.rows[i-1][2]+1))
        throw Error('Проверь шесть пульсовых зон');
      if(e.lthrRef&&(athlete.entries[e.lthrRef]?.kind!=='decision'||athlete.entries[e.lthrRef]?.metric!=='lthr'
        ||e.rows[3][1]!==athlete.entries[e.lthrRef].value||!e.references.includes(e.lthrRef)))throw Error('Зоны не согласуются с указанным решением LTHR');
    }
    if(e.confidence!=null&&!['unknown','low','medium','high'].includes(e.confidence))throw Error('Проверь статус достоверности');
    if(e.equipment!==undefined&&(!object(e.equipment)||Object.values(e.equipment).some(value=>!short(value,300))))throw Error('Проверь сведения об устройствах');
    if(e.workoutId!=null&&!/^\d{1,20}$/.test(e.workoutId))throw Error('Проверь ID тренировки');
  }
  for(const [metric,ref] of Object.entries(athlete.current)){
    if(!['lthr','lt1','restHr','maxHr','zones'].includes(metric)||!key(ref))throw Error('Проверь рабочие ссылки');
    const e=athlete.entries[ref];
    if(!e||metric==='zones'&&e.kind!=='zones'||metric!=='zones'&&(e.kind!=='decision'||e.metric!==metric||!accepted.includes(e.status)))
      throw Error('Рабочий показатель должен ссылаться на принятое решение');
  }
  const run=athlete.runProfile;
  if(run!==undefined&&(!object(run)||!['individual','default_only'].includes(run.trainingPeaks)||!validDate(run.checkedOn)
    ||run.decisionId!==null&&(!key(run.decisionId)||athlete.entries[run.decisionId]?.kind!=='decision'
      ||athlete.entries[run.decisionId]?.metric!=='lthr')
    ||run.origin!=null&&!Object.hasOwn(runOrigins,run.origin)
    ||run.confidence!=null&&!Object.hasOwn(runConfidence,run.confidence)
    ||run.measuredOn!=null&&!validDate(run.measuredOn)||run.note!=null&&!short(run.note,600)
    ||run.followupTaskId!=null&&!key(run.followupTaskId)))throw Error('Проверь сведения о беговом профиле');
  return athlete;
}
export const DEVICE_TYPES={watch:'Часы',sensor:'Датчик',other:'Другое'};

// Imported equipment is evidence of past use. An explicit list records current devices,
// including an empty list when the athlete has removed all equipment.
export function currentDevices(client){
  if(client.devices!==undefined)return client.devices.map(item=>({...item}));
  const entries=Object.values(client.athlete?.entries||{}).filter(entry=>entry.kind==='device').sort((a,b)=>b.day.localeCompare(a.day));
  return ['watch','sensor'].flatMap(kind=>{
    const name=entries.find(entry=>entry.equipment?.[kind]?.trim())?.equipment[kind].trim();
    return name?[{kind,name}]:[];
  });
}
function validateDevices(devices){
  if(!Array.isArray(devices)||devices.length>30||devices.some(item=>!object(item)||!Object.hasOwn(DEVICE_TYPES,item.kind)||
    typeof item.name!=='string'||!item.name.trim()||item.name.length>300))throw Error('Проверь список устройств');
  const names=devices.map(item=>item.kind+'\0'+item.name.trim().toLowerCase());
  if(new Set(names).size!==names.length)throw Error('Устройство уже есть в списке');
}
export function setDevices(client,devices,{expected}={}){
  if(client?.role!=='Клиент'||client.mergedInto)throw Error('Карточка спортсмена не найдена');
  if(expected!==undefined&&!sameAthleteValue(expected,currentDevices(client)))throw Error('Список устройств уже изменился. Открой карточку заново.');
  validateDevices(devices);
  const next=devices.map(({kind,name})=>({kind,name:name.trim()}));
  if(sameAthleteValue(client.devices,next))return false;
  client.devices=next;
  return true;
}
export function validateAthletes(state){
  for(const client of Object.values(state.clients))if(client.devices!==undefined)validateDevices(client.devices);
  for(const client of Object.values(state.clients))if(client.athlete){
    validateAthlete(client.athlete);
    const goal=client.athlete.goalId&&state.goals[client.athlete.goalId];
    if(client.athlete.goalId&&(!goal||goal.clientId!==client.id))throw Error('Проверь связь спортивной карточки с целью');
  }
  for(const record of Object.values(state.records))if(record.athleteRefs!==undefined&&(!Array.isArray(record.athleteRefs)
    ||record.athleteRefs.some(ref=>!state.clients[record.clientId]?.athlete?.entries[ref])))throw Error('Проверь спортивные ссылки журнала');
}
// Immutable evidence IDs make a repeated controlled import a no-op. Changes need a new version.
export function mergeAthlete(client,incoming,{expectedCurrent}={}){
  validateAthlete(incoming);
  const old=client.athlete;
  if(old&&old.trainingPeaksId!==incoming.trainingPeaksId)throw Error('ID спортсмена не совпадает');
  const next={...incoming,...old,sources:{...old?.sources},entries:{...old?.entries},current:{...old?.current}};
  for(const bucket of ['sources','entries'])for(const [id,record] of Object.entries(incoming[bucket])){
    if(Object.hasOwn(next[bucket],id)&&!sameAthleteValue(next[bucket][id],record))throw Error('Конфликт версии спортивной записи: '+id);
    next[bucket][id]=JSON.parse(JSON.stringify(record));
  }
  for(const [metric,ref] of Object.entries(incoming.current)){
    if(old?.current[metric]&&old.current[metric]!==ref&&expectedCurrent?.[metric]!==old.current[metric])throw Error('Рабочий показатель уже изменён: '+metric);
    next.current[metric]=ref;
  }
  validateAthlete(next);
  if(sameAthleteValue(old,next))return false;
  client.athlete=next;return true;
}
