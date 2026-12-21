import {athleteMetric,athleteRunProfile} from './athlete.js';

export const TEST_RESULT_LABELS={estimate:'Полевая оценка LT2',candidate:'Предварительная оценка LT2',observation:'Наблюдение ЧСС',incomplete:'Тест прерван · средняя ЧСС',skipped:'Тест не выполнен',missing:'Запись теста не найдена'};

export function validTestResult(result){
  if(!result||result.type!=='threshold-30m'||result.schemaVersion!==1||!Object.hasOwn(TEST_RESULT_LABELS,result.status))return false;
  const measured=!['skipped','missing'].includes(result.status);
  const pulse=value=>Number.isFinite(value)&&value>=30&&value<=250;
  return (measured?pulse(result.value):result.value==null)&&
    (result.upper==null||measured&&pulse(result.upper)&&result.upper>=result.value)&&
    (result.duration==null||typeof result.duration==='string'&&result.duration.length<=60)&&
    (result.comment==null||typeof result.comment==='string'&&result.comment.length<=500);
}

export function thresholdTestRecords(state,clientId){
  return Object.values(state.records||{}).filter(record=>record.clientId===clientId&&record.kind==='journal'&&validTestResult(record.testResult))
    .sort((a,b)=>b.day.localeCompare(a.day)||b.createdAt.localeCompare(a.createdAt));
}

export function normalizedTestRefs(records,client){
  return new Set(records.flatMap(record=>(record.athleteRefs||[]).filter(ref=>{
    const entry=client.athlete?.entries[ref];
    return entry?.kind==='test'&&entry.day===record.day;
  })));
}

export function currentTestThreshold(client){
  const run=athleteRunProfile(client),decision=athleteMetric(client,'lthr');
  const legacy=client.training;
  const value=run?.value??decision?.value??(!client.athlete&&['working','confirmed'].includes(legacy?.status)?legacy.lthr:null);
  return Number.isFinite(value)?{value,day:decision?.day??legacy?.date,status:decision?.status}:null;
}
