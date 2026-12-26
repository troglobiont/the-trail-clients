import {activeService, CURRENCIES, clientAccountHistory, clientAdvanceSummary, clientServices,
  currentPaymentStatuses, paidServicePeriodEnd, tariffLabel} from '../src/accounting.js';
import {athleteScheduleEntries, calendarPlace} from '../src/calendar-ui.js';
import {athleteWeekStart, combineAthleteWeek} from '../src/training-calendar-ui.js';
import {athleteQuestions} from '../src/core.js';
import {addDays, localDate, validDate} from '../src/model-utils.js';
import {coachContact, coachQuestionRecipients} from '../src/role-preview.js';
import {parseTrainingAssignment, visibleTrainingAssignment} from '../src/training-assignment.js';

export {athleteWeekStart, localDate, validDate};
export const guideKey = /^[a-z-]{1,40}$/;
export const workoutKey = /^(\d{4}-\d\d-\d\d)\.(\d{1,24})$/;
const matchingSports={run:[1,22,53],bike:[2],swim:[21],walk:[0],hike:[11]};
const currencyTotals = totals => Object.fromEntries(CURRENCIES
  .filter(currency => Number.isSafeInteger(totals?.[currency]) && totals[currency] > 0)
  .map(currency => [currency, totals[currency]]));

export function clientsState(source) {
  const d = source.data;
  return {clients:d.clients || {}, tasks:d.tasks || {}, records:d.records || {}, events:Object.values(d.events || {}),
    settings:{waitDays:2}, ledger:d.ledger?.import,
    accounting:{services:d.services || {},operations:d.operations || {},reminders:d.reminders || {}}};
}

function paymentSummary(state, id, today) {
  const statuses = currentPaymentStatuses(state,today,id);
  const tariffs = clientServices(state,id).flatMap(service => {
    const status = statuses.get(service.id);
    if (!status) return [];
    const common = {title:tariffLabel(service), currency:service.currency, rate:service.rate};
    if (service.kind === 'personal') {
      return [{...common, perVisit:true, balance:status.balance,
        visits:status.balance>0 ? Math.floor(status.balance/service.rate) : 0}];
    }
    return [{...common, status:status.type, period:status.month,
      paidThrough:paidServicePeriodEnd(state,service,today,today), adjusted:Boolean(status.adjusted),
      due:status.nextDue || status.due, amount:status.type==='pending'||status.type==='overdue'?status.remaining:service.rate,
      arrears:status.previous?.remaining}];
  });
  const receipts = clientAccountHistory(state,id,today).flatMap(item => {
    if (item.type === 'operation' && item.operation.kind === 'payment' && !item.operation.voided) {
      const payment = item.operation;
      return [{day:payment.date, periods:[...new Set((payment.allocations||[]).map(item=>item.month).filter(Boolean))],
        amounts:currencyTotals({[payment.currency]:payment.portalShare??payment.amount})}];
    }
    if (item.type === 'ledger' && item.row.kind === 'payment' && item.row.owners.length===1) {
      return [{day:item.row.date, periods:item.row.month?[item.row.month]:[], amounts:currencyTotals(item.row.values)}];
    }
    return [];
  }).filter(item=>Object.keys(item.amounts).length);
  return {tariffs, receipts, advance:currencyTotals(clientAdvanceSummary(state,id,today).totals)};
}

function visibleMeetings(state, source, week, today, clubOnly) {
  const calendar = source.calendar;
  const available = Boolean(calendar && calendar.from <= week && calendar.through >= addDays(week,6)
    && Number.isFinite(Date.parse(calendar.checkedAt)));
  if (!available || state.clients[source.clientId].status !== 'Активный') return {available, sessions:[]};
  const until = addDays(week,13);
  const events = calendar.events.filter(event => {
    const start = new Date(event.start);
    if (!Number.isFinite(+start)) return false;
    const date = localDate(start);
    return date>=week && date<=until && date<=calendar.through;
  });
  const entries=clubOnly ? events.filter(event=>event.kind==='group').map(event=>({event,day:localDate(new Date(event.start))}))
    : athleteScheduleEntries(state,source.clientId,events);
  return {available, sessions:entries.map(({event,day})=>{
    const group = event.kind === 'group';
    return {id:'meeting.'+event.id, calendarEventId:event.id, kind:group?'group':'meeting', day,
      title:group?'Групповая тренировка':'Персональная тренировка',
      start:event.start, end:event.end, location:event.location, place:calendarPlace(event.location),
      coach:event.coachName || (group ? 'THE.TRAIL' : undefined),
      booking:group && event.bookingRequired===true ? 'coach' : 'open',
      cancelled:event.cancelled===true && day>=today};
  })};
}

function plans(source, client) {
  if (client.status!=='Активный') return [];
  return source.weeks.flatMap(week => {
    const plan = visibleTrainingAssignment(parseTrainingAssignment(JSON.stringify(week)));
    if (plan.athleteId !== client.athlete?.trainingPeaksId) return [];
    return plan.sessions.map(session => {
      const result = source.results.find(row=>row.weekStart===plan.weekStart && row.workoutId===session.id);
      return {...session, id:plan.weekStart+'.'+session.id, ...(result&&{result:{
        status:result.status,comment:result.comment,updatedAt:result.updatedAt}})};
    });
  });
}

export function suuntoActivities(rows,week){
  const sports={0:'Ходьба',1:'Бег',2:'Велосипед',11:'Поход',21:'Плавание',22:'Трейл',24:'Скандинавская ходьба',53:'Беговая дорожка'};
  if(!Array.isArray(rows))return [];
  return rows.flatMap(row=>{
    const start=new Date(row.start);
    if(!Number.isFinite(+start)||!Number.isFinite(row.seconds)||row.seconds<=0)return [];
    const day=localDate(start);
    if(day<week||day>addDays(week,6))return [];
    return [{day,start:start.toISOString(),title:sports[row.activity]||'Тренировка',
      id:typeof row.id==='string' && /^[a-f0-9]{64}$/.test(row.id)?row.id:undefined, activity:row.activity,
      seconds:Math.round(row.seconds),meters:row.meters,bpm:row.bpm}];
  });
}

// Require a single workout on each side. A short device test must not complete a long run.
export function matchSuunto(calendar,week,links){
  const {sessions,activities}=calendar;
  const plans=sessions.filter(item=>item.resultId?.startsWith(week+'.'));
  const suggestions=[];
  for(const fact of activities){
    const saved=links.find(link=>link.activity===fact.id);
    if(saved){
      if(plans.some(item=>item.resultId===saved.plan)){
        fact.plan=saved.plan;
        fact.auto=saved.auto;
      }
      continue;
    }
    if(!fact.id||activities.filter(item=>item.day===fact.day).length!==1)continue;
    const day=plans.filter(item=>item.day===fact.day);
    const plan=day[0];
    if(day.length!==1||plan.result||links.some(link=>link.plan===plan.resultId))continue;
    if(!matchingSports[plan.sport?.toLowerCase()]?.includes(fact.activity))continue;
    const time=/^(\d+):([0-5]\d):([0-5]\d)$/.exec(plan.duration);
    if(!time)continue;
    const seconds=Number(time[1])*3600+Number(time[2])*60+Number(time[3]);
    if(!seconds||Math.abs(fact.seconds-seconds)>seconds*0.3)continue;
    const km=Number(String(plan.distance).replace(',','.'));
    if(km>0&&fact.meters!=null&&Math.abs(fact.meters-km*1000)>km*300)continue;
    suggestions.push({activity:fact.id,plan:plan.resultId});
  }
  return suggestions;
}

export function portalView(source,{identity,week,today=localDate()}){
  const state = clientsState(source);
  const client = state.clients[source.clientId];
  const coaches = coachQuestionRecipients(state,client,today);
  const available = visibleMeetings(state,source,week,today,identity.clubOnly);
  const assigned = plans(source,client);
  const combined = combineAthleteWeek(assigned,available.sessions).map(item => {
    const sameEvent = !workoutKey.test(item.id) && item.calendarEventId
      ? assigned.filter(plan=>plan.calendarEventId===item.calendarEventId) : [];
    const attached = sameEvent.length===1 && sameEvent[0].day===item.day && sameEvent[0].title===item.title
      ? sameEvent[0] : null;
    // Only the unique plan matched by the shared calendar merge can accept a result.
    const report = workoutKey.test(item.id) ? item : attached;
    const linked = report && workoutKey.test(report.id);
    const plan=item.trainingPeaks;
    return {id:item.id,day:item.day,title:item.title,description:item.description,kind:item.kind,
      sport:plan?.sport, duration:plan?.duration, distance:plan?.planned.find(row=>row.name==='Distance')?.value, builder:plan?.builder,
      start:item.start,end:item.end,location:item.location,coach:item.coach,booking:item.booking,cancelled:item.cancelled,
      guides:item.exerciseGuides || [], guideId:linked?report.id:undefined, result:report?.result,
      resultId:linked && !(report.kind==='external'||report.kind==='weekly-report') && !item.cancelled && item.day<=today ? report.id : undefined};
  });
  const questions = athleteQuestions(state,source.clientId).filter(({task})=>!task.deletedAt).map(({task,record})=>({
    id:task.id, text:record.text, createdAt:record.createdAt,
    coach:coachContact(state,task.coachId)?.name || coaches.find(([id])=>id===task.coachId)?.[1] || 'Тренер',
    answer:task.coachAnswer && {text:task.coachAnswer.text,at:task.coachAnswer.at},
  }));
  return {today,week,profile:{name:client.name,email:identity.email,paused:client.status==='На паузе'},
    coaches:coaches.map(([id,name])=>({id,name})), calendar:{available:available.available,
      checkedAt:source.calendar?.checkedAt, sessions:combined},
    billing:paymentSummary(state,source.clientId,today),questions};
}
