import { accounting, activeService, monthlyPaymentRegister, nextMonth, outstandingClientDebts, projectScheduledPayments } from './accounting.js';
import { addDays, localDate } from './model-utils.js';
import { scheduleMonday } from './schedule-template.js';

const snapshotType = 'account-weekly-finance';
const sum = (totals, currency, amount) => {
  if (amount) totals[currency] = (totals[currency] ?? 0) + amount;
  return totals;
};
const merge = (totals, source, factor=1) => {
  for (const [currency,amount] of Object.entries(source)) sum(totals,currency,amount*factor);
  return totals;
};
export const financeDifference = (actual,plan) => merge({...actual},plan,-1);
const amountsBy = (items, field, predicate=()=>true) => items.reduce((totals,item)=>
  predicate(item)?sum(totals,item.currency,item[field]):totals,{});
const snapshotWeek = period => scheduleMonday(period.asOf);

function receiptTotals(entries,from,to) {
  return entries.reduce((totals,{kind,date,operation,values})=>{
    if (kind!=='payment'||date<from||date>to) return totals;
    return merge(totals,operation?{[operation.currency]:operation.amount}:values);
  },{});
}

export function weeklyFinanceChanges(items, reference, liveSchedule, asOf) {
  const changes = [];
  const add = (kind, item, amount, previousDate) => changes.push({
    kind,clientId:item.clientId,date:item.date,previousDate,pauseFrom:item.pauseFrom,currency:item.currency,amount
  });
  const old = new Map((reference?.items??[]).map(item=>[item.key,item]));
  const current = new Map(items.map(item=>[item.key,item]));
  for (const item of items) {
    const previous = old.get(item.key);
    if (item.excluded==='pause' && item.excludedAmount) {
      add('pause',item,-Math.min(item.excludedAmount,previous?.excluded?item.excludedAmount:previous?.expected??item.excludedAmount));
    } else if (item.excluded==='cancelled') {
      const lost = previous?.excluded ? 0 : previous?.expected ?? item.excludedAmount;
      if (!previous?.excluded) add('cancelled',item,-lost);
    } else if (previous && previous.date!==item.date) {
      add('moved',item,0,previous.date);
    } else if (previous?.expected && item.overdue) {
      add('overdue',item,-Math.min(previous.expected,item.overdue));
    } else if (previous?.expected && item.unreviewed) {
      add('unreviewed',item,-previous.expected);
    } else if (previous?.excluded && item.expected) {
      add('restored',item,item.expected);
    } else if (reference && !previous && item.expected) {
      add('added',item,item.expected);
    } else if (previous && previous.amount!==item.amount && item.date>=asOf) {
      if (previous.currency===item.currency) add('rate',item,item.expected-previous.expected);
      else {
        add('rate',previous,-previous.expected);
        add('rate',item,item.expected);
      }
    }
  }
  for (const previous of old.values()) {
    if (!current.has(previous.key) && previous.expected && (previous.kind==='subscription'||liveSchedule)) {
      add('removed',previous,-previous.expected);
    }
  }
  return changes.sort((a,b)=>a.date.localeCompare(b.date));
}

export function weeklyFinance(state,{month,entries,schedule=null,now=new Date()}) {
  const today = localDate(now), from = month+'-01', end = addDays(nextMonth(month)+'-01',-1);
  const asOf = today>end?end:today;
  const active = today<=end, future = today<from;
  const anchor = future?from:asOf, monday = scheduleMonday(anchor);
  const weekFrom = monday<from?from:monday;
  const sunday = addDays(monday,6), weekTo = sunday>end?end:sunday;
  const weekThrough = asOf<weekTo?asOf:weekTo;
  const receipts = receiptTotals(entries,from,asOf);
  const weekReceived = receiptTotals(entries,weekFrom,weekThrough);
  const {services}=accounting(state),byClient=new Map();
  for (const service of Object.values(services)) {
    if (service.kind!=='personal'||service.oneOff) continue;
    if (!byClient.has(service.clientId)) byClient.set(service.clientId,[]);
    byClient.get(service.clientId).push(service);
  }
  const sessions = [], items = [];
  let unpriced=0, unreviewed=0;
  for (const event of schedule?.sessions??[]) {
    if(event.premiumServiceId&&!event.recorded)continue;
    const choices=(byClient.get(event.clientId)??[]).filter(service=>activeService(service,event.date)
      &&(!event.place||service.place===event.place));
    const service=event.recorded?services[event.recorded.serviceId]:choices.length===1?choices[0]:null;
    if (!service) {
      if (!event.cancelled&&!event.recorded) unpriced++;
      continue;
    }
    const needsReview=!event.cancelled&&!event.recorded&&event.ended;
    if (!event.cancelled && !event.recorded) {
      if (active && !event.ended) sessions.push({...event,service});
      else if (needsReview) unreviewed++;
    }
    const amount=event.recorded?.amount??service.rate;
    items.push({key:event.key,kind:'personal',clientId:service.clientId,date:event.date,currency:service.currency,amount,
      excluded:event.cancelled?'cancelled':null,excludedAmount:0,expected:0,...(needsReview&&{unreviewed:true})});
  }
  const projection=active?projectScheduledPayments(state,asOf,end,sessions):null;
  const personalByKey=new Map(sessions.map(event=>[event.key,event]));
  const personalPayments=[];
  for (const item of items) {
    const session=personalByKey.get(item.key);
    if (!session) continue;
    item.expected=projection.personal(session.service,item.key);
    if (item.expected) personalPayments.push({clientId:item.clientId,date:item.date,start:session.start,place:session.service.place,
      currency:item.currency,amount:item.amount,expected:item.expected});
  }
  personalPayments.sort((a,b)=>a.date.localeCompare(b.date)||Date.parse(a.start??a.date)-Date.parse(b.start??b.date));
  for (const {client,charges} of monthlyPaymentRegister(state,month,asOf).clients) {
    for (const {service,charge} of charges) {
      const paused=active && client.status==='Активный' && client.plannedPause?.from<=charge.due;
      items.push({key:service.id,kind:'subscription',clientId:client.id,date:charge.due,currency:service.currency,
        amount:service.rate,excluded:paused?'pause':null,excludedAmount:paused?charge.remaining:0,
        ...(paused&&{pauseFrom:client.plannedPause.from}),...(charge.due<asOf&&charge.remaining&&{overdue:charge.remaining}),
        expected:active && !paused && charge.due>=asOf?projection.subscription(service,month):0});
    }
  }

  const subscriptions=amountsBy(items,'expected',item=>item.kind==='subscription');
  const personal=amountsBy(items,'expected',item=>item.kind==='personal');
  const forecast=merge(merge({...receipts},subscriptions),personal);
  const snapshots=state.events.filter(entry=>entry.type===snapshotType&&entry.month===month&&entry.asOf<=asOf)
    .sort((a,b)=>a.at.localeCompare(b.at));
  const baseline=snapshots[0];
  const reference=snapshots.filter(entry=>snapshotWeek(entry)<monday).pop()??baseline;
  const weekItems=(baseline?.items??items).filter(item=>item.date>=weekFrom&&item.date<=weekTo);
  const throughItems=weekItems.filter(item=>item.date<=weekThrough);
  const planDates=[...new Set(weekItems.map(item=>item.date))].sort().map(date=>{
    const daily=weekItems.filter(item=>item.date===date);
    return {date,total:amountsBy(daily,'amount'),subscriptions:amountsBy(daily,'amount',item=>item.kind==='subscription'),
      personal:amountsBy(daily,'amount',item=>item.kind==='personal')};
  });
  const changes=weeklyFinanceChanges(items,reference,schedule?.live,asOf);
  const {totals:debts,people:debtors}=active&&!future?outstandingClientDebts(state,asOf):{totals:{},people:[]};
  return {
    month,asOf,active,future,weekFrom,weekTo,weekThrough,receipts,weekReceived,subscriptions,personal,forecast,baseline,reference,
    weekSubscriptions:amountsBy(weekItems,'amount',item=>item.kind==='subscription'),
    weekPersonal:amountsBy(weekItems,'amount',item=>item.kind==='personal'),
    planDates,weekPlan:amountsBy(weekItems,'amount'),weekPlanThrough:amountsBy(throughItems,'amount'),
    weekPlanComplete:Boolean(baseline||schedule?.live&&!unpriced),
    personalPayments,debts,debtors,
    changes,unpriced,unreviewed,
    checkpoint:active&&!future&&schedule?.live&&!unpriced&&!snapshots.some(entry=>snapshotWeek(entry)===monday)
      ? {id:snapshotType+'-'+month+'-'+monday,type:snapshotType,month,asOf,at:now.toISOString(),items,forecast}
      : null
  };
}

export function saveWeeklyFinanceCheckpoint(state,checkpoint) {
  if (!state.events.some(event=>event.id===checkpoint.id)) state.events.push(checkpoint);
}
