import {addDays,localDate,validDate} from './model-utils.js';
import {hasExerciseGuide} from './exercise-guides.js';

export const ASSIGNMENT_MAX_BYTES = 128 * 1024;
const FORMAT = 'the-trail-athlete-training-week';
const numericId = value => typeof value === 'string' && /^\d{1,24}$/.test(value);
const record = value => value!==null&&typeof value==='object'&&!Array.isArray(value);
const richId = value => typeof value==='string'&&/^(?:note-|event-)?\d{1,24}$/u.test(value);
const textCardKinds = new Set(['external', 'weekly-report']);

export function compareTrainingSessions(left, right){
  return left.day.localeCompare(right.day)
    || Number(left.kind==='weekly-report') - Number(right.kind==='weekly-report');
}

function workoutText(value,max,required=false){
  if(value==null&&!required)return '';
  if(typeof value!=='string'||value.length>max||required&&!value.trim())throw Error('Проверь название и описание тренировки.');
  return value.replace(/\r\n?/g,'\n').trim();
}

// Version 2 preserves the planned values exactly as displayed by TrainingPeaks.
function trainingPeaksDetails(value,id,kind){
  if(!record(value)||!['workout','note','event'].includes(value.cardType)||!['published','hidden'].includes(value.visibility))
    throw Error('Укажи тип и видимость карточки TrainingPeaks.');
  if(value.cardType==='workout'?!numericId(id):!id.startsWith(value.cardType+'-')||kind!=='external')
    throw Error('Проверь постоянный идентификатор карточки TrainingPeaks.');
  const allowed=['cardType','sport','visibility','duration','startTime','preActivityComments','descriptionLinks','commentLinks','planned','builder','details'];
  if(Object.keys(value).some(key=>!allowed.includes(key)))throw Error('Неизвестное поле карточки TrainingPeaks.');
  const string=(v,max)=>{
    if(typeof v!=='string'||v.length>max)throw Error('Некорректные исходные данные TrainingPeaks.');
    return v;
  };
  const nullable=(v,max)=>v===null?null:string(v,max);
  const rows=(items,keys,maxRows,maxLength)=>{
    if(!Array.isArray(items)||items.length>maxRows)throw Error('Некорректный список данных TrainingPeaks.');
    return items.map(item=>{
      if(!record(item)||Object.keys(item).some(key=>!keys.includes(key)))throw Error('Некорректный элемент TrainingPeaks.');
      return Object.fromEntries(keys.map(key=>[key,string(item[key],maxLength)]));
    });
  };
  return {cardType:value.cardType,visibility:value.visibility,sport:nullable(value.sport,100),duration:nullable(value.duration,40),
    startTime:nullable(value.startTime,40),preActivityComments:string(value.preActivityComments,20000),
    descriptionLinks:rows(value.descriptionLinks,['label','url'],100,4096),commentLinks:rows(value.commentLinks,['label','url'],100,4096),
    planned:rows(value.planned,['name','value','unit'],50,500),builder:rows(value.builder,['name','prescription','zone','details'],300,2000),
    details:rows(value.details,['name','value'],100,5000)};
}

export const isHiddenTrainingSession=session=>session.trainingPeaks?.visibility==='hidden';
export function visibleTrainingAssignment(week){
  return week&&{...week,sessions:week.sessions.filter(session=>!isHiddenTrainingSession(session))};
}

function normalizeAssignment(value){
  if(value?.format!==FORMAT||![1,2].includes(value.schemaVersion))throw Error('Выбери файл личной тренировочной недели THE.TRAIL.');
  const {athleteId,weekStart,checkedAt,sessions,schemaVersion}=value;
  const rich=schemaVersion===2;
  if(!numericId(athleteId))throw Error('В пакете отсутствует идентификатор спортсмена.');
  if(!validDate(weekStart)||new Date(weekStart+'T12:00:00Z').getUTCDay()!==1)throw Error('Неделя должна начинаться в понедельник.');
  if(typeof checkedAt!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(checkedAt)
    ||!validDate(checkedAt.slice(0,10))||!Number.isFinite(Date.parse(checkedAt)))throw Error('Проверь время сверки пакета.');
  if(!Array.isArray(sessions)||sessions.length>100)throw Error('Проверь список тренировок недели.');
  const ids=new Set(),end=addDays(weekStart,6);
  let hasWeeklyReport=false;
  const workouts=sessions.map(session=>{
    if(!(rich?richId(session?.id):numericId(session?.id))||ids.has(session.id))throw Error('Проверь идентификаторы тренировок. Каждый должен быть уникальным.');
    if(!validDate(session.day)||session.day<weekStart||session.day>end)throw Error('Дата тренировки выходит за границы недели.');
    const {kind,calendarEventId,exerciseGuides}=session;
    if(kind!==undefined&&!textCardKinds.has(kind))throw Error('Неизвестный тип карточки тренировочной недели.');
    if(kind==='weekly-report'){
      if(hasWeeklyReport||!rich&&session.day!==end)throw Error('В конце недели может быть один недельный отчёт.');
      hasWeeklyReport=true;
    }
    if(calendarEventId!==undefined&&(kind||typeof calendarEventId!=='string'||!/^[A-Za-z0-9_-]{1,300}$/u.test(calendarEventId)))
      throw Error('Проверь идентификатор встречи в календаре.');
    if(exerciseGuides!==undefined&&(kind||!Array.isArray(exerciseGuides)||
      exerciseGuides.some(key=>!hasExerciseGuide(key))||new Set(exerciseGuides).size!==exerciseGuides.length))
      throw Error('Проверь фотокарточки упражнений.');
    ids.add(session.id);
    return {id:session.id,day:session.day,title:workoutText(session.title,180,true),description:workoutText(session.description,rich?30000:10000),
      ...(kind&&{kind}),...(calendarEventId&&{calendarEventId}),...(exerciseGuides?.length&&{exerciseGuides:[...exerciseGuides]}),
      ...(rich&&{trainingPeaks:trainingPeaksDetails(session.trainingPeaks,session.id,kind)})};
  }).sort(compareTrainingSessions);
  return {format:FORMAT,schemaVersion,athleteId,weekStart,checkedAt:new Date(checkedAt).toISOString(),sessions:workouts};
}

export function parseTrainingAssignment(text){
  if(typeof text!=='string'||new TextEncoder().encode(text).length>ASSIGNMENT_MAX_BYTES)throw Error('Размер файла недели превышает 128 КБ.');
  let value;
  try{value=JSON.parse(text.replace(/^\uFEFF/,''));}
  catch{throw Error('Не удалось прочитать файл недели. Нужен JSON.');}
  return normalizeAssignment(value);
}

export function validateTrainingAssignments(records){
  if(!Array.isArray(records))throw Error('Некорректные личные тренировочные недели.');
  const keys=new Set();
  return records.map(record=>{
    const clientId=record?.clientId;
    if(typeof clientId!=='string'||!/^[-a-zA-Z0-9_]{1,180}$/.test(clientId))throw Error('Некорректная привязка тренировочной недели.');
    const week=normalizeAssignment(record);
    const key=clientId+'/'+week.weekStart;
    if(keys.has(key))throw Error('У спортсмена повторяется тренировочная неделя.');
    keys.add(key);
    return {...week,clientId};
  });
}

export function trainingAssignmentFor(state,client,today=localDate()){
  if(client?.role!=='Клиент'||client.mergedInto||!client.athlete?.trainingPeaksId)return null;
  const weeks=(state.settings.trainingAssignments??[])
    .filter(week=>week.clientId===client.id&&week.athleteId===client.athlete.trainingPeaksId);
  if(!weeks.length)return null;
  return weeks.find(week=>today>=week.weekStart&&today<=addDays(week.weekStart,6))
    ??weeks.reduce((latest,week)=>week.weekStart>latest.weekStart?week:latest);
}

export function previewTrainingAssignment(state,clientId,week){
  const client=state.clients[clientId];
  if(client?.role!=='Клиент'||client.mergedInto||client.athlete?.trainingPeaksId!==week.athleteId){
    throw Error('Файл недели относится к другому спортсмену или карточка ещё не сопоставлена с планом.');
  }
  const current=(state.settings.trainingAssignments??[]).find(record=>record.clientId===clientId&&record.weekStart===week.weekStart);
  if(!current)return true;
  if(current.athleteId!==week.athleteId)throw Error('У этой недели уже есть другая привязка к спортсмену.');
  if(current.schemaVersion===2&&week.schemaVersion!==2)throw Error('Нельзя заменить полную тренировочную неделю старым форматом.');
  if(JSON.stringify(current.sessions)===JSON.stringify(week.sessions))return false;
  if(week.checkedAt<=current.checkedAt)throw Error('Новая версия недели должна иметь более позднее время сверки.');
  return true;
}

export function applyTrainingAssignment(state,clientId,value){
  const week=normalizeAssignment(value);
  if(!previewTrainingAssignment(state,clientId,week))return false;
  const records=state.settings.trainingAssignments??[];
  state.settings.trainingAssignments=[...records.filter(record=>record.clientId!==clientId||record.weekStart!==week.weekStart),{...week,clientId}];
  return true;
}
