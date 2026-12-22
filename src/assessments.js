import {validDate,id,localDate} from './model-utils.js';

export const ASSESSMENT_STATUSES={assigned:'Назначен',review:'На проверке',confirmed:'Подтверждён',incomplete:'Не завершён',skipped:'Не выполнен',missing:'Нет результата'};
const knownIds=new Set([...Array.from({length:9},(_,i)=>`test-4-${i+1}`),...Array.from({length:5},(_,i)=>`test-5-${i+1}`),...Array.from({length:8},(_,i)=>`test-6-${i+1}`)]);
const short=(value,max)=>typeof value==='string'&&value.length<=max;
export function validAssessment(value){
  return value?.schemaVersion===1&&knownIds.has(value.testId)&&Object.hasOwn(ASSESSMENT_STATUSES,value.status)&&
    short(value.title,140)&&value.title.trim()!==''&&short(value.label,100)&&short(value.value,100)&&short(value.unit,40)&&short(value.note,1000)&&
    (value.workingValue==null||short(value.workingValue,100))&&
    (value.status==='confirmed'?value.value.trim()!==''&&value.label.trim()!==''&&value.confirmedBy==='owner-coach'&&Number.isFinite(Date.parse(value.confirmedAt)):
      value.confirmedBy==null&&value.confirmedAt==null);
}
function records(state,testId,clientId){
  return Object.values(state.records||{}).filter(record=>record.kind==='journal'&&validAssessment(record.assessment)&&
    (!testId||record.assessment.testId===testId)&&(!clientId||record.clientId===clientId))
    .sort((a,b)=>b.day.localeCompare(a.day)||b.createdAt.localeCompare(a.createdAt)||a.id.localeCompare(b.id));
}
export const assessmentAttempts=(state,testId,clientId)=>records(state,testId,clientId);
export const confirmedAssessments=(state,clientId)=>records(state,null,clientId).filter(record=>record.assessment.status==='confirmed');
export const formatAssessmentValue=value=>typeof value==='string'&&/^[-+]?\d+\.\d+$/u.test(value)?value.replace('.',','):value;
export const assessmentText=assessment=>[formatAssessmentValue(assessment.value),assessment.unit].filter(Boolean).join(' ');
export function assessmentRoster(state,testId,{includeHistory=false}={}){
  const attempts=records(state,testId),byClient=new Map();
  for(const attempt of attempts){const list=byClient.get(attempt.clientId)||[];list.push(attempt);byClient.set(attempt.clientId,list);}
  const result=Object.values(state.clients||{}).filter(client=>client.role==='Клиент'&&!client.mergedInto&&(client.status==='Активный'||includeHistory&&byClient.has(client.id)))
    .sort((a,b)=>a.name.localeCompare(b.name,'ru')).map(client=>{
      const history=byClient.get(client.id)||[],latest=history[0];
      const state=latest?.assessment.status||'none';
      return {client,history,latest,group:state==='confirmed'||state==='review'||state==='incomplete'||state==='assigned'?state:'none'};
    });
  return result;
}
export function assessmentCounts(roster){
  return {total:roster.length,confirmed:roster.filter(item=>item.group==='confirmed').length,review:roster.filter(item=>item.group==='review').length,
    incomplete:roster.filter(item=>item.group==='incomplete').length,assigned:roster.filter(item=>item.group==='assigned').length,none:roster.filter(item=>item.group==='none').length};
}
export function saveAssessment(state,{recordId,clientId,testId,title,day,status,label='',value='',unit='',note='',workingValue=null},journalWriter){
  const existing=recordId?state.records[recordId]:null;
  if(!knownIds.has(testId)||!validDate(day)||state.clients[clientId]?.role!=='Клиент'||state.clients[clientId]?.mergedInto||
     recordId&&(!existing||existing.clientId!==clientId||existing.assessment?.testId!==testId))throw Error('Проверь тест, дату и спортсмена');
  const assessment={schemaVersion:1,testId,title:String(title).trim(),status,label:String(label).trim(),value:String(value).trim(),unit:String(unit).trim(),note:String(note).trim(),
    ...(workingValue!=null&&workingValue!==''&&{workingValue:String(workingValue).trim()}),
    ...(status==='confirmed'&&{confirmedBy:'owner-coach',confirmedAt:existing?.assessment?.status==='confirmed'&&existing.assessment.confirmedAt?existing.assessment.confirmedAt:new Date().toISOString()})};
  if(!validAssessment(assessment))throw Error(status==='confirmed'?'Укажи показатель и подтверждённый результат':'Проверь данные теста');
  if(status==='confirmed'&&day>localDate())throw Error('Нельзя подтвердить тест, назначенный на будущую дату');
  if(status==='confirmed'&&testId==='test-4-4'){
    const number=Number(assessment.value.replace(',','.'));
    const working=assessment.workingValue==null?null:Number(assessment.workingValue.replace(',','.'));
    if(!Number.isFinite(number)||number<30||number>250||working!==null&&(!Number.isFinite(working)||working<30||working>250))throw Error('Укажи корректную ЧСС и, при наличии, рабочий LT2');
  }
  // Preserve the original TrainingPeaks journal entry and its raw measurement when adding an assessment.
  const record=existing?journalWriter(state,clientId,{title:existing.title,text:existing.text,day,journalStatus:existing.journalStatus},existing.id):
    journalWriter(state,clientId,{title:assessment.title,text:assessment.note||ASSESSMENT_STATUSES[status],day,journalStatus:null},id('record'));
  record.assessment=assessment;
  return record;
}
export function assignAssessments(state,{clientIds,testId,title,day},journalWriter,taskWriter){
  if(!validDate(day)||!knownIds.has(testId))throw Error('Проверь дату и тест');
  let created=0;
  for(const clientId of new Set(clientIds)){
    const client=state.clients[clientId];if(client?.role!=='Клиент'||client.mergedInto||client.status!=='Активный')continue;
    if(records(state,testId,clientId).some(record=>record.day===day))continue;
    const entry=saveAssessment(state,{clientId,testId,title,day,status:'assigned'},journalWriter);
    const task=taskWriter(state,clientId,`Пройти тест: ${title}`,{due:day,sourceRecordId:entry.id,category:'coaching'});
    task.kind='assessment-assignment';task.coachId='owner-coach';task.sharedWithAthlete=true;
    created++;
  }
  return created;
}
