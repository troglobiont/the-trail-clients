import {addDays,localDate,validDate} from './model-utils.js';
import {createTask,completeTask,saveJournalEntry,event} from './core.js';
import {assignedCoach,coachQuestionRecipients} from './role-preview.js';

export const REPORT_DAYS=['Пн','Вт','Ср','Чт','Пт','Сб','Вс'];
export const REPORT_MODES=[['always','Бессрочно · тест'],...REPORT_DAYS.map((label,index)=>[String(index),label])];
export const reportWeek=day=>addDays(day,-((new Date(day+'T12:00:00Z').getUTCDay()+6)%7));
export function reportMode(state){
  const latest=state.events.filter(entry=>entry.type==='weekly-report-mode').sort((a,b)=>b.at.localeCompare(a.at)||b.id.localeCompare(a.id))[0]?.mode;
  return REPORT_MODES.some(([mode])=>mode===latest)?latest:'always';
}
export function setReportMode(state,mode){
  if(!REPORT_MODES.some(([value])=>value===mode))throw Error('Выбери день отчёта');
  if(reportMode(state)!==mode)event(state,'weekly-report-mode',null,'weekly-report',{mode});
}
export async function weeklyReportId(clientId,week){
  const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(clientId+'\n'+week)));
  return 'athlete-weekly-report-'+[...bytes].map(value=>value.toString(16).padStart(2,'0')).join('');
}
export function reportVisible(state,today){
  const mode=reportMode(state);
  return mode==='always'||Number(mode)===(new Date(today+'T12:00:00Z').getUTCDay()+6)%7;
}
export function weeklyReport(state,clientId,week){
  return Object.values(state.records).find(record=>record.clientId===clientId&&record.kind==='journal'&&record.weeklyReport?.week===week)||null;
}
export function weeklyReportText(report){
  return [
    'Самочувствие · '+({good:'Хорошо',normal:'Нормально',poor:'Плохо'})[report.wellbeing],
    'Общая нагрузка (RPE) · '+report.rpe+'/10',
    'План выполнен · '+(report.completed?'Да':'Нет'),
    report.reason&&'Что помешало · '+report.reason,
    'Особенности следующей недели · '+([report.days.map(index=>REPORT_DAYS[index]).join(', '),report.schedule].filter(Boolean).join(' · ')||'Нет')
  ].filter(Boolean).join('\n');
}
export function saveWeeklyReport(state,clientId,week,values,recordId,today=localDate()){
  const client=state.clients[clientId];
  if(client?.role!=='Клиент'||client.mergedInto||client.status!=='Активный'||!validDate(week)||reportWeek(week)!==week||week>reportWeek(today)||!/^athlete-weekly-report-[a-f0-9]{64}$/u.test(recordId))
    throw Error('Отчёт недоступен для этой недели');
  const {wellbeing,rpe,completed}=values;
  const reason=completed?'':String(values.reason||'').trim(),schedule=String(values.schedule||'').trim();
  const days=[...new Set(values.days||[])].sort((a,b)=>a-b);
  if(!['good','normal','poor'].includes(wellbeing)||!Number.isInteger(rpe)||rpe<0||rpe>10||typeof completed!=='boolean'||
    !completed&&!reason||reason.length>1500||schedule.length>1500||days.some(day=>!Number.isInteger(day)||day<0||day>6))
    throw Error('Проверь ответы отчёта');
  const report={week,wellbeing,rpe,completed,reason,days,schedule};
  const occupied=state.records[recordId];
  if(occupied&&(occupied.clientId!==clientId||occupied.weeklyReport?.week!==week))throw Error('Отчёт уже связан с другой записью');
  const existing=weeklyReport(state,clientId,week);
  if(existing&&JSON.stringify(existing.weeklyReport)===JSON.stringify(report))return existing;
  const record=saveJournalEntry(state,clientId,{day:today,title:'Отчёт за неделю · '+week,text:weeklyReportText(report)},existing?.id||recordId);
  record.weeklyReport=report;
  const coachId=coachQuestionRecipients(state,client)[0]?.[0]||assignedCoach(state,client);
  const task=Object.values(state.tasks).find(task=>task.kind==='athlete-weekly-report'&&task.sourceRecordId===record.id)
    ||createTask(state,clientId,'Отчёт за неделю',{taskId:'task-'+record.id,due:today,sourceRecordId:record.id,category:'coaching'});
  Object.assign(task,{kind:'athlete-weekly-report',coachId,due:today,deletedAt:null});
  if(task.phase==='done')completeTask(state,task.id,false);
  return record;
}
