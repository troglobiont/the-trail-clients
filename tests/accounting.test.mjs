import test from 'node:test';
import assert from 'node:assert/strict';
import * as A from '../src/accounting.js';
import { cancelScheduledPause, confirmScheduledPause, createClient, createTask, editClient, emptyState, exportState, keepClientActive,
  mergeState, parseImport, pauseActiveClient, pauseCandidates, pausesToConfirm, scheduleClientPause } from '../src/core.js';
import { createStore } from '../src/store.js';
import { beginCloudSync, cloudData, receiveCloudData } from '../src/cloud-state.js';

function enrollment(state, client, overrides = {}) {
  return A.saveService(state, {
    clientId: client.id, kind: 'belgrade', block: 'belgrade', startsOn: '2024-10-01', endsOn: null,
    day: 24, rate: 800000, currency: 'RSD', reminder: true, place: null, ...overrides
  });
}

function payment(state, date, currency, amount, allocations) {
  return A.saveOperation(state, { kind: 'payment', date, currency, amount, allocations, payer: '', note: '' });
}

const credit = (service, month, part, credited = part) => ({ serviceId: service.id, month, part, credit: credited });

test('pause review is manual and leaves prior debts outstanding without billing the paused period',()=>{
  const state=emptyState(),client=createClient(state,{name:'Тестовый клиент'},'2026-11-01');
  const tariff=enrollment(state,client,{startsOn:'2026-11-01'});
  assert.equal(pauseCandidates(state,'2026-11-30').size,0);
  const charges=pauseCandidates(state,'2026-12-01').get(client.id);
  assert.equal(charges.length,1);
  assert.equal(client.status,'Активный');
  keepClientActive(state,client.id,charges.map(entry=>entry.key),'2026-12-01');
  assert.equal(pauseCandidates(state,'2026-12-02').size,0);
  assert.deepEqual(pauseCandidates(state,'2026-12-31').get(client.id).map(entry=>entry.month),['2026-12']);
  pauseActiveClient(state,client.id,'2026-12-04',{kind:'open'},'2026-12-04');
  assert.equal(client.status,'На паузе');
  assert.equal(client.pause.tariffStarts[tariff.id],'2026-12-04');
  assert.equal(A.monthlyCharge(state,A.accounting(state).services[tariff.id],'2026-12','2026-12-25'),null);
  assert.deepEqual(A.outstandingClientDebts(state,'2026-12-25').totals,{RSD:800000});
});

test('a planned pause affects the forecast first and requires confirmation before pausing the client or tariff',()=>{
  const state=emptyState(),client=createClient(state,{name:'Тестовый клиент'},'2026-10-01');
  const tariff=enrollment(state,client,{startsOn:'2026-10-01',day:20});
  const today='2026-11-13', mustConfirm='2026-11-20';
  const scope={from:mustConfirm,contactOn:'2026-12-20',reason:'Перерыв на месяц'};
  assert.deepEqual(A.monthlySubscriptionForecast(state,'2026-11',today).expected,{RSD:800000});
  scheduleClientPause(state,client.id,scope,undefined,today);
  const first=client.plannedPause.id;
  assert.deepEqual(A.monthlySubscriptionForecast(state,'2026-11',today).expected,{});
  assert.deepEqual(A.monthlySubscriptionForecast(state,'2026-11',today).excluded,{RSD:800000});
  assert.equal(A.monthlySubscriptionForecast(state,'2026-11',today).paused[0].charge.remaining,800000);
  assert.equal(A.monthlyCharge(state,tariff,'2026-11',today).remaining,800000);
  assert.equal(client.status,'Активный');
  assert.equal(A.activeService(tariff,mustConfirm),true);
  assert.deepEqual(pausesToConfirm(state,today),[]);
  assert.throws(()=>confirmScheduledPause(state,client.id,first,today),/можно с/);
  cancelScheduledPause(state,client.id,first);
  assert.deepEqual(A.monthlySubscriptionForecast(state,'2026-11',today).expected,{RSD:800000});
  assert.deepEqual(A.monthlySubscriptionForecast(state,'2026-11',today).excluded,{});
  scheduleClientPause(state,client.id,scope,undefined,today);
  assert.throws(()=>confirmScheduledPause(state,client.id,first,mustConfirm),/изменился/);
  assert.deepEqual(pausesToConfirm(state,mustConfirm),[client]);
  confirmScheduledPause(state,client.id,client.plannedPause.id,'2026-11-21');
  assert.equal(client.status,'На паузе');
  assert.equal(client.plannedPause,undefined);
  assert.equal(client.pause.contactOn,scope.contactOn);
  assert.equal(A.activeService(A.accounting(state).services[tariff.id],mustConfirm),false);
  assert.deepEqual(A.outstandingClientDebts(state,'2026-11-21').totals,{RSD:800000});
  assert.deepEqual(pausesToConfirm(state,'2026-11-21'),[]);
});

test('the pause total adds unpaid balances separately by currency for the selected month',()=>{
  const state=emptyState(), a=createClient(state,{name:'Первый спортсмен'},'2026-11-01');
  const b=createClient(state,{name:'Второй спортсмен'},'2026-11-01');
  const first=enrollment(state,a,{startsOn:'2026-11-01',day:20});
  enrollment(state,b,{startsOn:'2026-11-01',day:20});
  enrollment(state,b,{startsOn:'2026-11-01',day:20,kind:'online',block:'online',currency:'EUR',rate:8000});
  payment(state,'2026-12-12','RSD',200000,[credit(first,'2026-12',200000)]);
  for(const client of [a,b])scheduleClientPause(state,client.id,{from:'2026-12-20'},undefined,'2026-12-13');
  const forecast=A.monthlySubscriptionForecast(state,'2026-12','2026-12-13');
  assert.deepEqual(forecast.excluded,{RSD:1400000,EUR:8000});
  assert.equal(forecast.paused.length,3);
  assert.deepEqual(A.monthlySubscriptionForecast(state,'2026-11','2026-12-13').excluded,{});
});

test('the debt balance excludes an invoice due today and counts a separate currency independently',()=>{
  const state=emptyState(),client=createClient(state,{name:'Тестовый клиент'},'2026-11-01');
  const tariff=enrollment(state,client,{startsOn:'2026-11-01',day:4});
  enrollment(state,client,{startsOn:'2026-11-01',day:4,kind:'online',block:'online',currency:'EUR',rate:8000});
  payment(state,'2026-11-30','RSD',400000,[credit(tariff,'2026-11',400000)]);
  const debts=A.outstandingClientDebts(state,'2026-12-04');
  assert.deepEqual(debts.totals,{RSD:400000,EUR:8000});
  assert.equal(debts.people.length,1);
  assert.equal(debts.people[0].monthly.length,2);
});

test('including the confirmed first billing month exposes a prior debt alongside a future charge',()=>{
  const state=emptyState(),client=createClient(state,{name:'Тестовый клиент'},'2026-10-01');
  const today='2026-12-05';
  const tariff=enrollment(state,client,{startsOn:'2026-11-12',billingFrom:'2026-12'});
  assert.equal(A.outstandingClientDebts(state,today).people.length,0);
  A.saveService(state,{...tariff,billingFrom:'2026-11'},tariff.id);
  const register=A.openMonthlyPayments(state,'2026-12',today)[0];
  assert.deepEqual(register.prior.map(row=>row.charge.due),['2026-11-24']);
  assert.deepEqual(register.charges.map(row=>row.charge.due),['2026-12-24']);
  assert.deepEqual(A.outstandingClientDebts(state,today).totals,{RSD:800000});
  assert.deepEqual(pauseCandidates(state,today).get(client.id).map(row=>row.month),['2026-11']);
});

test('one reimbursement covers several expenses and leaves a partial balance in its own currency',()=>{
  const state=emptyState(),client=createClient(state,{name:'Тестовый клиент'},'2026-11-01');
  const date='2026-12-03';
  for(const [amount,note,currency] of [[50000,'Вход','RSD'],[10000,'Вода','RSD'],[500,'Ключ','EUR']])
    A.saveReimbursement(state,{clientId:client.id,date,currency,amount,note},date);
  const receipt=A.saveReimbursementReceipt(state,{clientId:client.id,date,currency:'RSD',amount:50000,expected:60000},date);
  assert.deepEqual(A.reimbursementsByClient(state,client.id,date).outstanding,{RSD:10000,EUR:500});
  assert.throws(()=>A.saveReimbursementReceipt(state,{clientId:client.id,date,currency:'RSD',amount:50000,expected:60000},date),/изменились/u);
  assert.deepEqual(A.combinedSummary(state,'2026-12').receipts,{});
  assert.equal(parseImport(exportState(state)).events.find(event=>event.id===receipt.id).amount,50000);
  A.voidReimbursementReceipt(state,receipt.id);
  assert.deepEqual(A.reimbursementsByClient(state,client.id,date).outstanding,{RSD:60000,EUR:500});
});

test('correcting an expense keeps the received transfer and recalculates the client balance',()=>{
  const state=emptyState(),client=createClient(state,{name:'Тестовый клиент'},'2026-11-01'),date='2026-12-03';
  const expense=A.saveReimbursement(state,{clientId:client.id,date,currency:'RSD',amount:15000,note:'Вода'},date);
  const receipt=A.saveReimbursementReceipt(state,{clientId:client.id,date,currency:'RSD',amount:5000},date);
  const values={date:'2026-12-02',currency:'RSD',amount:10000,note:'Вода в зале'};
  const corrected=A.correctReimbursement(state,expense,values,date);
  assert.equal(corrected.id,expense.id);
  assert.equal(corrected.at,expense.at);
  assert.deepEqual(A.reimbursementsByClient(state,client.id,date).outstanding,{RSD:5000});
  assert.deepEqual(state.events.find(item=>item.id===receipt.id),receipt);
  assert.throws(()=>A.correctReimbursement(state,expense,values,date),/изменился/u);
  A.correctReimbursement(state,corrected,{...values,amount:4000},date);
  const person=A.reimbursementsByClient(state,client.id,date).people.get(client.id);
  assert.deepEqual(person.outstanding,{});
  assert.deepEqual(person.unallocated,{RSD:1000});
  assert.equal(person.open[0].settledOn,date);
});

test('open monthly payments bring October and November debt forward alongside the December bill',()=>{
  const state=emptyState(),client=createClient(state,{name:'Тестовый клиент'},'2026-10-01');
  const service=enrollment(state,client,{startsOn:'2026-10-01',day:20});
  const data=A.openMonthlyPayments(state,'2026-12','2026-12-03');
  assert.deepEqual(data[0].prior.map(({month,charge})=>[month,charge.remaining]),[['2026-10',800000],['2026-11',800000]]);
  assert.deepEqual(data[0].charges.map(({month,status})=>[month,status]),[['2026-12','upcoming']]);
  payment(state,'2026-12-03','RSD',800000,[credit(service,'2026-12',800000)]);
  assert.equal(A.openMonthlyPayments(state,'2026-12','2026-12-03')[0].prior.length,2);
  assert.equal(A.openMonthlyPayments(state,'2026-12','2026-12-03')[0].charges.length,0);
});

test('monthly offsets and write-offs close only the chosen amount and keep receipts and the new due day independent',()=>{
  const state=emptyState(),client=createClient(state,{name:'Тестовый клиент'},'2026-11-01');
  const service=enrollment(state,client,{startsOn:'2026-11-01',day:13});
  const date='2026-12-03';
  payment(state,'2026-12-01','RSD',800000,[credit(service,'2026-12',800000)]);
  const offset=A.saveDebtAdjustment(state,{serviceId:service.id,month:'2026-11',method:'offset',amount:750000,note:'Покупки для клуба'},date);
  assert.equal(A.monthlyCharge(state,service,'2026-11',date).remaining,50000);
  assert.throws(()=>A.saveDebtAdjustment(state,{serviceId:service.id,month:'2026-11',method:'waive',amount:50000,
    note:'Остаток',expectedRemaining:800000},date),/изменился/u);
  A.saveDebtAdjustment(state,{serviceId:service.id,month:'2026-11',method:'waive',amount:50000,note:'Остаток'},date);
  A.movePaymentDay(state,service.id,'2026-12',1,'from');
  const adjustedService=A.accounting(state).services[service.id];
  assert.equal(A.monthlyCharge(state,adjustedService,'2026-11',date).adjusted,800000);
  assert.equal(A.monthlyCharge(state,adjustedService,'2026-11','2026-11-30').remaining,800000);
  const current=A.currentPaymentStatuses(state,date,client.id).get(service.id);
  assert.equal(current.previous,undefined);
  assert.equal(current.nextDue,'2027-01-01');
  assert.deepEqual(A.combinedSummary(state,'2026-11').receipts,{});
  assert.deepEqual(A.combinedSummary(state,'2026-12').receipts,{RSD:800000});
  assert.equal(A.clientHistoryByTariff(state,A.clientAccountHistory(state,client.id,date),client.id)
    .get('belgrade').filter(item=>item.type==='debt-adjustment').length,2);
  A.voidDebtAdjustment(state,offset.id);
  assert.equal(A.monthlyCharge(state,adjustedService,'2026-11',date).remaining,750000);
});

test('a November write-off keeps an older unpaid month and a December payment intact',()=>{
  const state=emptyState(),client=createClient(state,{name:'Тестовый клиент'},'2026-10-01');
  const service=enrollment(state,client,{startsOn:'2026-10-01',day:7});
  const date='2026-12-10',receipt=payment(state,'2026-12-08','RSD',800000,[credit(service,'2026-12',800000)]);
  const debtAt=date=>A.openMonthlyPayments(state,'2026-12',date).find(entry=>entry.client.id===client.id);
  const open=debtAt(date);
  assert.deepEqual(open.prior.map(({month})=>month),['2026-10','2026-11']);
  assert.deepEqual(open.charges,[]);
  const november=open.prior[1];
  const adjustment=A.saveDebtAdjustment(state,{serviceId:service.id,month:november.month,method:'waive',
    amount:november.charge.remaining,expectedRemaining:november.charge.remaining,note:'Пропустила месяц'},date);
  assert.equal(adjustment.month,'2026-11');
  assert.equal(adjustment.date,date);
  assert.deepEqual(debtAt(date).prior.map(({month})=>month),['2026-10']);
  assert.deepEqual(A.accounting(state).operations[receipt.id],receipt);
  assert.equal(A.monthlyCharge(state,service,'2026-12',date).lastPaidOn,'2026-12-08');
});

test('legacy cutover shows an unbilled November for review even after December is paid',()=>{
  const state=emptyState(),client=createClient(state,{name:'Тестовый клиент'},'2026-10-01');
  const service=enrollment(state,client,{startsOn:'2026-11-12',billingFrom:'2026-12',day:1});
  const date='2026-12-10',receipt=payment(state,date,'RSD',800000,[credit(service,'2026-12',800000)]);
  state.ledger={rows:[{kind:'payment',owners:[client.id],block:'belgrade',date:'2026-10-17',month:'2026-10',values:{RSD:800000}}]};
  const pending=()=>A.monthlyBillingGaps(state,date,client.id);
  const open=()=>A.overdueMonthlyPayments(state,date).map(({month})=>month);
  const review=(decision)=>A.reviewMonthlyBillingGap(state,{serviceId:service.id,month:'2026-11',decision,
    note:'Проверен месяц',expectedDue:'2026-11-12',expectedRemaining:800000},date);
  assert.deepEqual(pending().map(({month,charge})=>[month,charge.remaining]),[['2026-11',800000]]);
  assert.deepEqual(open(),[]);
  const skipped=review('skip');
  assert.deepEqual(open(),[]);
  assert.deepEqual(pending(),[]);
  assert.ok(A.clientHistoryByTariff(state,A.clientAccountHistory(state,client.id,date),client.id)
    .get('belgrade').some(item=>item.type==='billing-review' && item.month==='2026-11' && item.review.decision==='skip'));
  assert.throws(()=>review('charge'),/изменились/);
  A.undoMonthlyBillingReview(state,service.id,'2026-11',skipped,date);
  review('charge');
  assert.deepEqual(open(),['2026-11']);
  assert.equal(A.monthlyPaymentRegister(state,'2026-11',date).remaining.RSD,800000);
  A.saveDebtAdjustment(state,{serviceId:service.id,month:'2026-11',method:'waive',amount:800000,note:'Закрыть'},date);
  assert.deepEqual(open(),[]);
  assert.deepEqual(A.accounting(state).operations[receipt.id],receipt);
  assert.equal(A.monthlyCharge(state,A.accounting(state).services[service.id],'2026-12',date).lastPaidOn,date);
});

test('a review excludes months already paid, covered, or paused and charges only the confirmed month',()=>{
  const state=emptyState(),client=createClient(state,{name:'Другой клиент'},'2026-07-01');
  const service=enrollment(state,client,{startsOn:'2026-07-01',billingFrom:'2026-12',day:17,
    coveredThrough:'2026-07',pauses:[{from:'2026-08-01',until:'2026-09-01'}]});
  payment(state,'2026-09-17','RSD',800000,[credit(service,'2026-09',800000)]);
  const date='2026-12-10';
  assert.deepEqual(A.monthlyBillingGaps(state,date).map(({month})=>month),['2026-11','2026-10']);
  assert.throws(()=>A.reviewMonthlyBillingGap(state,{serviceId:service.id,month:'2026-10',decision:'charge',note:'Сверка',
    expectedDue:'2026-10-17',expectedRemaining:700000},date),/изменились/);
  A.reviewMonthlyBillingGap(state,{serviceId:service.id,month:'2026-10',decision:'charge',note:'Сверка',
    expectedDue:'2026-10-17',expectedRemaining:800000},date);
  assert.deepEqual(A.overdueMonthlyPayments(state,date).map(({month})=>month),['2026-10']);
  assert.deepEqual(A.monthlyBillingGaps(state,date).map(({month})=>month),['2026-11']);
});

test('personal write-off is bound to the selected unpaid visit and retains real payments',()=>{
  const state=emptyState(),client=createClient(state,{name:'Тестовый клиент'},'2026-11-01');
  const service=enrollment(state,client,{...A.tariffTerms('personal-gym'),startsOn:'2026-11-01',
    day:null,reminder:false,rate:400000});
  const visit = date=>A.saveOperation(state,{kind:'session',serviceId:service.id,date,currency:'RSD',
    amount:400000,place:'Зал',note:''});
  const first=visit('2026-11-26'),second=visit('2026-11-27');
  payment(state,'2026-11-26','RSD',150000,[credit(service,null,150000)]);
  A.saveDebtAdjustment(state,{serviceId:service.id,sessionId:first.id,method:'waive',amount:250000,note:'По договорённости'},'2026-11-28');
  assert.deepEqual(A.personalReceivables(state,'2026-11-28',client.id)[0].unpaid,[{session:second,remaining:400000}]);
  assert.deepEqual(A.combinedSummary(state,'2026-11').receipts,{RSD:150000});
  assert.equal(A.combinedSummary(state,'2026-11').count,2);
});

test('reimbursements survive backup and cloud sync, retain currencies and stay out of club accounts',()=>{
  const state=emptyState(),client=createClient(state,{name:'Тестовый клиент'},'2026-11-01');
  const date='2026-12-02';
  const add=(currency,amount,note)=>A.saveReimbursement(state,{clientId:client.id,date,currency,amount,note},date);
  const water=add('RSD',10000,'Вода');
  add('EUR',500,'Разовый вход');
  A.setReimbursementStatus(state,water.id,'billed','open',date);
  assert.deepEqual(A.reimbursementsByClient(state).outstanding,{RSD:10000,EUR:500});
  A.setReimbursementStatus(state,water.id,'paid','billed',date);
  assert.throws(()=>A.setReimbursementStatus(state,water.id,'void','open',date),/изменилась/u);
  assert.deepEqual(A.reimbursementsByClient(state).outstanding,{EUR:500});
  assert.deepEqual(A.accountingMonth(state,'2026-12'),A.accountingMonth(emptyState(),'2026-12'));
  const restored=parseImport(exportState(state));
  assert.deepEqual(restored.events,state.events);
  const remote=emptyState();
  beginCloudSync(remote,'7f7e2233-4444-4333-9ccc-eeeeee666666');
  assert.deepEqual(receiveCloudData(remote,{revision:1,data:cloudData(restored)}),[]);
  assert.deepEqual(A.reimbursementsByClient(remote,client.id).outstanding,{EUR:500});
});

test('gym and outdoor appointments are distinct tariffs and cannot overlap an equivalent assignment',()=>{
  const state=emptyState(),client=createClient(state,{name:'Тестовый клиент'},'2026-11-01');
  const terms=(key,overrides={})=>({...A.tariffTerms(key),clientId:client.id,startsOn:'2026-11-30',
    endsOn:'2026-12-08',rate:400000,day:null,reminder:false,...overrides});
  const gym=A.assignTariff(state,terms('personal-gym')),street=A.assignTariff(state,terms('personal-outside'));
  assert.equal(A.tariffKey(gym),'personal-gym');
  assert.equal(A.tariffKey(street),'personal-outside');
  assert.equal(A.tariffTerms('gym').kind,'coaching');
  assert.equal(A.tariffTerms('gym').place,null);
  assert.throws(()=>A.assignTariff(state,terms('personal-gym',{startsOn:'2026-12-08',endsOn:null})),/уже назначен/u);
  A.assignTariff(state,terms('personal-gym',{startsOn:'2026-12-09',endsOn:null}));
  A.assignTariff(state,terms('personal-gym',{currency:'EUR',rate:4000}));
  A.saveOperation(state,{kind:'session',serviceId:gym.id,date:gym.startsOn,currency:'RSD',amount:gym.rate,place:'Зал',note:''});
  assert.throws(()=>A.saveService(state,{...gym,place:'Улица'},gym.id),/есть операции/u);
  assert.equal(A.clientServices(state,client.id).length,4);
});

test('monthly journal uses receipt dates and the same per-currency reconciliation as the summary', () => {
  const state=emptyState(),client=createClient(state,{name:'Тестовый клиент'},'2026-09-01');
  const service=enrollment(state,client,{startsOn:'2026-09-01'});
  const native=payment(state,'2026-11-04','RSD',800000,[credit(service,'2026-10',800000)]);
  const cancelled=payment(state,'2026-11-07','RSD',800000,[credit(service,'2026-11',800000)]);
  A.setVoided(state,cancelled.id,true);
  state.ledger={rows:[
    {id:'same-receipt',kind:'payment',month:'2026-10',date:native.date,block:'belgrade',
      owners:[client.id],values:{RSD:800000,EUR:8000}},
    {id:'undated-receipt',kind:'payment',month:'2026-11',date:'',block:'belgrade',
      owners:[client.id],values:{RSD:800000}}
  ]};
  const {entries,review,summary}=A.accountingMonth(state,'2026-11');
  assert.deepEqual(entries.map(entry=>entry.operation?.id??entry.row.id),[native.id,'same-receipt']);
  assert.deepEqual(entries[1].values,{EUR:8000});
  assert.deepEqual(summary.receipts,{RSD:800000,EUR:8000});
  assert.deepEqual(review.map(entry=>entry.operation?.id??entry.row.id),[cancelled.id,'undated-receipt']);
  assert.deepEqual(A.accountingMonth(state,'2026-10').entries,[]);
});

test('the monthly register uses applied payments, excludes pauses and keeps earlier dues separate', () => {
  const state=emptyState();
  const paid=createClient(state,{name:'Андреев Тест'},'2026-09-01');
  const partial=createClient(state,{name:'Буров Тест'},'2026-09-01');
  const paused=createClient(state,{name:'Ветров Тест'},'2026-09-01');
  const upcoming=createClient(state,{name:'Горин Тест'},'2026-09-01');
  const group=enrollment(state,paid,{startsOn:'2026-09-01',day:20});
  const online=enrollment(state,partial,{startsOn:'2026-09-01',kind:'online',block:'online',currency:'EUR',rate:8000,day:10});
  enrollment(state,paused,{startsOn:'2026-09-01',pauses:[{from:'2026-11-01',until:null}]});
  enrollment(state,upcoming,{startsOn:'2026-09-01',day:28});
  payment(state,'2026-10-27','RSD',800000,[credit(group,'2026-11',800000)]);
  payment(state,'2026-11-19','EUR',3000,[credit(online,'2026-11',3000)]);
  const register=A.monthlyPaymentRegister(state,'2026-11','2026-11-27');
  assert.deepEqual(register.clients.map(({client,status})=>[client.id,status]),[[paid.id,'paid'],[partial.id,'overdue'],[upcoming.id,'upcoming']]);
  assert.equal(register.paid,1);
  assert.deepEqual(register.expected,{RSD:1600000,EUR:8000});
  assert.deepEqual(register.covered,{RSD:800000,EUR:3000});
  assert.deepEqual(register.remaining,{RSD:800000,EUR:5000});
  const groupOnly=A.monthlyPaymentRegister(state,'2026-11','2026-11-27','belgrade');
  assert.deepEqual(groupOnly.clients.map(({client})=>client.id),[paid.id,upcoming.id]);
  assert.deepEqual(groupOnly.remaining,{RSD:800000});
  assert.equal(A.monthlyPaymentRegister(state,'2026-11','2026-11-27').clients[0].charges[0].charge.lastPaidOn,'2026-10-27');
});

test('personal history distinguishes advance usage, unpaid sessions, and cash receipts', () => {
  const s=emptyState(), client=createClient(s,{name:'Тестовый клиент'},'2026-09-15');
  const tariff=enrollment(s,client,{kind:'personal',block:'personal',place:'Улица',day:null,rate:400000,reminder:false,startsOn:'2026-09-15'});
  const values={serviceId:tariff.id,amount:400000,currency:'RSD',place:'Улица',note:''};
  A.savePaidSession(s,{...values,date:'2026-09-15'},400000);
  const unpaid = ['2026-09-22','2026-09-24'].map(date=>A.saveOperation(s,{...values,date,kind:'session'}));
  const receipt=payment(s,'2026-09-25','RSD',4000000,[credit(tariff,null,4000000)]);
  const paidFromAdvance = A.saveOperation(s,{...values,date:'2026-09-29',kind:'session'});
  const details = A.personalOperationHistory(s,client.id);
  for (const visit of unpaid) assert.deepEqual(details.get(visit.id),{fromAdvance:0,due:400000,currency:'RSD'});
  assert.deepEqual(details.get(receipt.id),{covered:800000,advance:3200000,currency:'RSD'});
  assert.deepEqual(details.get(paidFromAdvance.id),{fromAdvance:400000,due:0,currency:'RSD'});
});

test('a reconciled imported session appears once in history and in monthly counts after reimport', () => {
  const state = emptyState(), client = createClient(state,{name:'Клиент'},'2026-11-06');
  const tariff = enrollment(state,client,{kind:'personal',block:'personal',rate:400000,day:null,place:'Зал',reminder:false,startsOn:'2026-11-06'});
  const row = {id:'ledger-gym',kind:'session',month:'2026-11',date:'',owners:[client.id],block:'personal',
    detail:'1 зан. × 4000 RSD · ноя: 6',values:{RSD:400000}};
  state.ledger = {rows:[row]};
  const visit = {place:'Зал',currency:'RSD',amount:400000,serviceId:tariff.id,note:''};
  const [reconciled] = A.savePaidSession(state,{...visit,date:'2026-11-06',sourceLedgerRowId:row.id},400000);
  A.savePaidSession(state,{...visit,date:'2026-11-13'},400000);
  A.saveOperation(state,{...visit,kind:'session',date:reconciled.date,note:'Уточнено'},reconciled.id);
  assert.equal(A.accounting(state).operations[reconciled.id].sourceLedgerRowId,row.id);
  const history = A.filterClientAccountHistory(state,A.clientAccountHistory(state,client.id),client.id,'personal-gym');
  assert.equal(history.length,4);
  assert.ok(history.every(item=>item.type === 'operation'));
  const summary = A.combinedSummary(state,'2026-11');
  assert.equal(summary.count,2);
  assert.deepEqual(summary.sessions,{RSD:800000});
  assert.deepEqual(summary.receipts,{RSD:800000});
  assert.equal(A.serviceBalance(state,tariff.id).balance,0);
  row.detail = '2 зан. × 2000 RSD';
  assert.equal(A.combinedSummary(state,'2026-11').count,4);
});

test('recording payment from an imported visit uses the later matching tariff without changing its start', () => {
  const state=emptyState(),client=createClient(state,{name:'Тестовый клиент'},'2026-11-06');
  const tariff=enrollment(state,client,{kind:'personal',block:'personal',rate:400000,day:null,place:'Зал',reminder:false,startsOn:'2026-11-12'});
  const source={id:'ledger-visit-6',kind:'session',month:'2026-11',date:'2026-11-06',owners:[client.id],block:'personal',
    place:'Зал',detail:'1 зан. × 4000 RSD',values:{RSD:400000}};
  state.ledger={rows:[source]};
  const visit={...A.importedPersonalVisit(source),sourceId:source.id};
  const entry={date:source.date,amount:400000,currency:'RSD'};
  assert.throws(()=>A.saveSessionPayment(state,visit,{...entry,date:''}),/Проверь дату/);
  assert.equal(A.operations(state).length,0);
  const {payment}=A.saveSessionPayment(state,visit,entry);
  assert.equal(payment.date,'2026-11-06');
  assert.equal(payment.sessionId,source.id);
  assert.deepEqual(payment.allocations,[credit(tariff,null,400000)]);
  assert.equal(A.clientServices(state,client.id).length,1);
  assert.equal(A.accounting(state).services[tariff.id].startsOn,'2026-11-12');
  assert.equal(A.currentPaymentStatuses(state,'2026-11-18',client.id).get(tariff.id).type,'paid');
  assert.equal(A.combinedSummary(state,'2026-11').count,1);
  assert.deepEqual(A.combinedSummary(state,'2026-11').receipts,{RSD:400000});
  assert.equal(A.clientAccountHistory(state,client.id).filter(item=>item.type==='ledger').length,0);
  assert.deepEqual(A.saveSessionPayment(state,visit,entry),{alreadyReceived:true});
  assert.equal(A.operations(state).length,2);
});

test('a receipt entered for an existing unpaid visit is linked to that visit and uses its actual payment date', () => {
  const state=emptyState(),client=createClient(state,{name:'Тестовый клиент'},'2024-10-01');
  const service=enrollment(state,client,{kind:'personal',block:'personal',day:null,rate:400000,place:'Улица',reminder:false});
  const values={kind:'session',place:'Улица',currency:'RSD',amount:400000,serviceId:service.id,note:''};
  const older=A.saveOperation(state,{...values,date:'2024-10-03'});
  const session=A.saveOperation(state,{...values,date:'2024-10-30'});
  const visit={...session,clientId:client.id};
  const first={date:'2024-11-02',amount:200000,currency:'RSD',expectedRemaining:400000};
  A.saveSessionPayment(state,visit,first);
  assert.throws(()=>A.saveSessionPayment(state,visit,first),/Остаток к оплате изменился/);
  const {payment}=A.saveSessionPayment(state,visit,{date:'2024-11-03',amount:1800,currency:'EUR',credit:200000,expectedRemaining:200000});
  assert.equal(payment.sessionId,session.id);
  assert.equal(A.operations(state).filter(o=>o.kind==='session').length,2);
  const settlements=A.personalVisitSettlements(state,client.id,'2024-11-04');
  assert.equal(settlements.get(older.id).remaining,400000);
  assert.equal(settlements.get(session.id).remaining,0);
  assert.equal(settlements.get(session.id).paidOn,'2024-11-03');
  assert.deepEqual(A.combinedSummary(state,'2024-11').receipts,{EUR:1800,RSD:200000});
});

test('recording a historical visit without a tariff keeps one visit and reconciles an already imported receipt', () => {
  const state=emptyState(),client=createClient(state,{name:'Тестовый клиент'},'2024-10-01');
  const entry={month:'2026-10',date:'2026-10-05',owners:[client.id],block:'personal',values:{RSD:400000}};
  const visit={...entry,id:'imported-visit',kind:'session',place:'Зал',detail:'1 зан. × 4000 RSD'};
  state.ledger={rows:[visit,{...entry,id:'imported-receipt',kind:'payment'}]};
  const {payment}=A.saveSessionPayment(state,{...A.importedPersonalVisit(visit),sourceId:visit.id},
    {date:entry.date,amount:400000,currency:'RSD'});
  assert.equal(payment.sourceReceipt.rowId,'imported-receipt');
  assert.equal(A.clientServices(state,client.id)[0].oneOff,true);
  assert.equal(A.combinedSummary(state,'2026-10').count,1);
  assert.deepEqual(A.combinedSummary(state,'2026-10').receipts,{RSD:400000});
  assert.equal(A.clientAccountHistory(state,client.id).filter(item=>item.type==='ledger').length,0);
});

test('a one-off visit leaves a payable balance without creating a recurring tariff', () => {
  const state=emptyState(), client=createClient(state,{name:'Тестовый клиент'},'2024-10-01');
  const [session]=A.savePersonalVisit(state,{clientId:client.id,oneOff:true,place:'Зал',currency:'RSD',rate:400000,date:'2024-10-10'});
  const [service]=A.clientServices(state,client.id);
  assert.equal(service.oneOff,true);
  assert.equal(service.endsOn,session.date);
  assert.equal(A.serviceBalance(state,service.id).balance,-400000);
  assert.deepEqual([...A.matchingTariffClients(state,{packageFilter:'personal',tariffCurrency:'all',paymentCurrency:'all'},session.date)],[]);
  payment(state,'2024-10-11','RSD',400000,[credit(service,null,400000)]);
  assert.equal(A.serviceBalance(state,service.id).balance,0);
  assert.doesNotThrow(()=>parseImport(exportState(state)));
});

test('a gym calendar visit consumes available outdoor advance without adding a receipt', () => {
  const state=emptyState(),client=createClient(state,{name:'Тестовый клиент'},'2024-10-01');
  const terms={kind:'personal',block:'personal',day:null,rate:400000,reminder:false};
  const outdoor=enrollment(state,client,{...terms,place:'Улица'});
  const gym=enrollment(state,client,{...terms,place:'Зал'});
  const receipt=payment(state,'2024-10-01','RSD',1600000,[credit(outdoor,null,1600000)]);
  const details={clientId:client.id,serviceId:gym.id,date:'2024-10-05',currency:'RSD',amount:400000,place:'Зал',
    sessionId:'test-calendar-session',paymentId:'test-calendar-payment'};
  assert.equal(A.availablePersonalAdvance(state,gym,details.date),1600000);
  A.recordCalendarSession(state,details);
  const settlement=A.personalVisitSettlements(state,client.id,details.date).get(details.sessionId);
  assert.equal(settlement.fromOtherAdvance,400000);
  assert.deepEqual([...settlement.receiptIds],[receipt.id]);
  assert.equal(A.serviceBalance(state,outdoor.id,details.date).balance,1200000);
  assert.equal(A.serviceBalance(state,gym.id,details.date).balance,0);
  assert.equal(A.currentPaymentStatuses(state,details.date,client.id).get(gym.id).type,'paid');
  assert.deepEqual(A.personalReceivables(state,details.date,client.id),[]);
  assert.deepEqual(A.personalBalances(state,details.date),{advance:{RSD:1200000},debt:{}});
  assert.deepEqual(A.summarize(state,'2024-10').receipts,{RSD:1600000});
  A.setVoided(state,details.sessionId,true);
  assert.equal(A.serviceBalance(state,outdoor.id,details.date).balance,1600000);
});

test('a visit only draws same-currency advance from the same client and keeps any unpaid difference', () => {
  const state=emptyState(),client=createClient(state,{name:'Тестовый клиент'},'2024-10-01');
  const other=createClient(state,{name:'Другой клиент'},'2024-10-01');
  const terms={kind:'personal',block:'personal',day:null,rate:400000,reminder:false};
  const outdoor=enrollment(state,client,{...terms,place:'Улица',openingCredit:{date:'2024-10-01',amount:250000}});
  enrollment(state,client,{...terms,place:'Улица',rate:4000,currency:'EUR',openingCredit:{date:'2024-10-01',amount:4000}});
  enrollment(state,other,{...terms,place:'Улица',openingCredit:{date:'2024-10-01',amount:400000}});
  const [gym]=A.savePersonalVisit(state,{clientId:client.id,oneOff:true,place:'Зал',currency:'RSD',rate:400000,date:'2024-10-05'});
  const later=A.saveOperation(state,{kind:'session',serviceId:outdoor.id,place:'Улица',currency:'RSD',
    amount:400000,date:'2024-10-07',note:''});
  const [gymDebt,outdoorDebt]=A.personalReceivables(state,later.date,client.id);
  assert.deepEqual(gymDebt.unpaid,[{session:gym,remaining:150000}]);
  assert.deepEqual(outdoorDebt.unpaid,[{session:later,remaining:400000}]);
  assert.deepEqual(A.personalBalances(state,later.date),{advance:{RSD:400000,EUR:4000},debt:{RSD:550000}});
});

test('receivables apply linked receipts to their own sessions and general payments to the oldest open balance', () => {
  const state=emptyState();
  const client=createClient(state,{name:'Клиент'},'2024-10-01');
  const service=enrollment(state,client,{kind:'personal',block:'personal',place:'Зал',day:null,reminder:false,
    rate:400000,openingCredit:{date:'2024-10-01',amount:100000},endsOn:'2024-10-15'});
  const values={serviceId:service.id,place:'Зал',currency:'RSD',amount:400000,note:''};
  const pending=A.saveOperation(state,{...values,kind:'session',date:'2024-10-04'});
  A.savePaidSession(state,{...values,date:'2024-10-08'},400000);
  payment(state,'2024-10-09','RSD',50000,[credit(service,null,50000)]);
  const [balance]=A.personalReceivables(state,'2024-10-17');
  assert.deepEqual(balance.unpaid,[{session:pending,remaining:250000}]);
  assert.equal(balance.remaining,-A.serviceBalance(state,service.id,'2024-10-17').balance);
  payment(state,'2024-10-17','RSD',250000,[credit(service,null,250000)]);
  assert.deepEqual(A.personalReceivables(state,'2024-10-17'),[]);
});

test('past due sessions settle on receipt date and remaining cash covers later sessions from advance', () => {
  const state = emptyState(), client = createClient(state,{name:'Клиент'},'2024-10-01');
  const service = enrollment(state,client,{kind:'personal',block:'personal',place:'Улица',day:null,reminder:false,rate:400000});
  const data = {serviceId:service.id,place:service.place,currency:'RSD',amount:400000,note:''};
  const sessions = ['2024-10-04','2024-10-06','2024-10-12','2024-10-18'].map(date=>A.saveOperation(state,{...data,kind:'session',date}));
  const receipt = payment(state,'2024-10-10','RSD',1300000,[credit(service,null,1300000)]);
  const settlements = A.personalVisitSettlements(state,client.id,'2024-10-19');
  const outcomes = sessions.map(session=>{
    const {fromAdvance,paidOn,remaining,receiptIds} = settlements.get(session.id);
    return [fromAdvance,paidOn,remaining,[...receiptIds]];
  });
  assert.deepEqual(outcomes,[[0,receipt.date,0,[receipt.id]],[0,receipt.date,0,[receipt.id]],
    [400000,receipt.date,0,[receipt.id]],[100000,receipt.date,300000,[receipt.id]]]);
  assert.equal(A.personalReceivables(state,'2024-10-19',client.id)[0].remaining,300000);
  A.setVoided(state,receipt.id,true);
  assert.equal(A.personalVisitSettlements(state,client.id,'2024-10-19').get(sessions[0].id).remaining,400000);
});

test('assistant commits a new tariff and dated operations together', () => {
  const state=emptyState(), client=createClient(state,{name:'Тестовый клиент'},'2024-10-01');
  const visit={clientId:client.id,oneOff:false,place:'Зал',currency:'RSD',rate:400000,date:'2024-10-10'};
  assert.throws(()=>A.savePersonalVisit(state,{...visit,payment:{amount:0,date:'2024-10-12'}}));
  assert.equal(A.clientServices(state,client.id).length,0);
  assert.equal(A.operations(state).length,0);
  const [session, receipt]=A.savePersonalVisit(state,{...visit,payment:{amount:400000,date:'2024-10-12'}});
  assert.equal(A.clientServices(state,client.id)[0].endsOn,null);
  assert.equal(session.date,'2024-10-10');
  assert.equal(receipt.date,'2024-10-12');
  assert.equal(receipt.sessionId,session.id);
  assert.throws(()=>A.savePersonalVisit(state,visit),/уже есть тариф/);
  assert.equal(A.operations(state).length,2);
});

test('tariff currency is matched on the selected package independently of actual receipt currency', () => {
  const s = emptyState();
  const first = createClient(s,{name:'Первый'},'2024-10-01');
  const second = createClient(s,{name:'Второй'},'2024-10-01');
  const online = enrollment(s,first,{kind:'online',block:'online',currency:'EUR',rate:8000});
  enrollment(s,second,{kind:'online',block:'online',currency:'RSD'});
  enrollment(s,second,{kind:'coaching',package:'gym',currency:'EUR'});
  payment(s,'2024-11-03','RSD',900000,[credit(online,'2024-11',900000,8000)]);
  assert.deepEqual([...A.matchingTariffClients(s,{packageFilter:'all-online',tariffCurrency:'EUR',paymentCurrency:'RSD',
    paymentMonth:'2024-11'},'2024-11-10')],[first.id]);
  assert.deepEqual([...A.matchingTariffClients(s,{packageFilter:'gym',tariffCurrency:'EUR',paymentCurrency:'all'},'2024-11-10')],[second.id]);
});

test('imported coverage and opening advances suppress duplicate bills without creating receipts', () => {
  const s = emptyState();
  const c = createClient(s,{name:'Клиент'},'2024-10-01');
  const recurring = enrollment(s,c,{billingFrom:'2024-11',coveredThrough:'2024-12'});
  const personal = enrollment(s,c,{kind:'personal',block:'personal',place:'Улица',day:null,reminder:false,rate:400000,
    openingCredit:{amount:3200000,date:'2024-11-12'}});
  assert.equal(A.monthlyCharge(s,recurring,'2024-12','2024-12-26').remaining,0);
  assert.deepEqual(A.paymentReminders(s,'2024-12-26'),[]);
  assert.deepEqual(A.paymentReminders(s,'2025-01-24').map(r=>r.month),['2025-01']);
  A.saveOperation(s,{kind:'session',serviceId:personal.id,date:'2024-11-13',place:'Улица',currency:'RSD',amount:400000,note:''});
  assert.equal(A.serviceBalance(s,personal.id,'2024-11-14').balance,2800000);
  assert.deepEqual(A.summarize(s,'2024-11').receipts,{});
});

test('one payment counts once by receipt date while covering several people, currencies and months', () => {
  const state = emptyState();
  const first = createClient(state, { name: 'Первый' }, '2024-10-01');
  const second = createClient(state, { name: 'Второй' }, '2024-10-01');
  const a = enrollment(state, first);
  const b = enrollment(state, second, { kind: 'online', block: 'online', currency: 'EUR', rate: 8000 });
  const allocation = [credit(a, '2024-10', 7000, 800000), credit(a, '2024-11', 7000, 800000), credit(b, '2024-10', 8000)];
  assert.throws(() => payment(state, '2024-11-01', 'EUR', 22001, allocation), /распределения/);
  assert.equal(A.operations(state).length, 0);
  payment(state, '2024-11-01', 'EUR', 22000, allocation);
  assert.deepEqual(A.summarize(state, '2024-10').receipts, {});
  const summary = A.summarize(state, '2024-11');
  assert.deepEqual(summary.receipts, { EUR: 22000 });
  assert.deepEqual(summary.blocks, { belgrade: { EUR: 14000 }, online: { EUR: 8000 } });
  assert.equal(A.monthlyCharge(state, a, '2024-10', '2024-11-10').remaining, 0);
  assert.deepEqual(A.paymentReminders(state, '2024-11-24').map(r => r.service.id), [b.id]);
});

test('partial payment keeps the reminder, full payment closes it and voiding restores it', () => {
  const state = emptyState();
  const client = createClient(state, { name: 'Клиент' }, '2024-10-01');
  const service = enrollment(state, client);
  assert.equal(A.paymentReminders(state, '2024-10-20').length, 0);
  const partial = payment(state, '2024-10-21', 'RSD', 300000, [credit(service, '2024-10', 300000)]);
  assert.equal(A.paymentReminders(state, '2024-10-21')[0].remaining, 500000);
  const rest = payment(state, '2024-10-22', 'RSD', 500000, [credit(service, '2024-10', 500000)]);
  assert.equal(A.paymentReminders(state, '2024-10-22').length, 0);
  A.setVoided(state, rest.id, true);
  assert.equal(A.paymentReminders(state, '2024-10-22')[0].remaining, 500000);
  assert.equal(A.summarize(state, '2024-10').receipts.RSD, partial.amount);
  assert.equal(A.operations(state, { includeVoided: true }).length, 2);
});

test('late receipts close their selected month, and past due balances stay visible across the month boundary', () => {
  const state = emptyState();
  const client = createClient(state,{name:'Клиент'},'2025-10-01');
  const group = enrollment(state,client,{startsOn:'2025-10-01',day:17,billingFrom:'2025-10'});
  const personal = enrollment(state,client,{startsOn:'2025-10-01',kind:'personal',block:'personal',
    day:null,reminder:false,place:'Зал',rate:400000});
  payment(state,'2025-11-03','RSD',800000,[credit(group,'2025-10',800000)]);
  payment(state,'2025-11-04','RSD',400000,[credit(personal,null,400000)]);
  const status = date => A.currentPaymentStatuses(state,date).get(group.id);
  assert.equal(status('2025-11-17').timing,'today');
  assert.equal(status('2025-11-20').timing,'grace');
  assert.equal(A.clientPaymentStatuses(state,'2025-11-21').get(client.id),'overdue');
  const november = payment(state,'2025-11-24','RSD',300000,[credit(group,'2025-11',300000)]);
  payment(state,'2025-11-27','RSD',800000,[credit(group,'2025-12',800000)]);
  assert.equal(status('2025-12-01').type,'paid');
  assert.deepEqual(status('2025-12-01').previous,{month:'2025-11',due:'2025-11-17',remaining:500000,timing:'overdue'});
  assert.equal(A.clientPaymentStatuses(state,'2025-12-01').get(client.id),'overdue');
  payment(state,'2025-12-02','RSD',500000,[credit(group,'2025-11',500000)]);
  assert.equal(A.clientPaymentStatuses(state,'2025-12-02').get(client.id),'paid');
  A.setVoided(state,november.id,true);
  assert.equal(status('2025-12-02').previous.remaining,300000);
});

test('confirmed archive payments and explicit early allocations show coverage without assuming earlier debts', () => {
  const state = emptyState();
  const client = createClient(state,{name:'Клиент'},'2025-11-01');
  const group = enrollment(state,client,{startsOn:'2025-11-12',day:17,billingFrom:'2025-12'});
  const date = '2025-11-17';
  const status = () => A.currentPaymentStatuses(state,date).get(group.id);
  const archive = { owners:[client.id],block:'belgrade',date:'2025-11-07',month:'2025-11',values:{RSD:800000} };
  state.ledger = {rows:[{...archive,kind:'review'}]};
  assert.equal(status().type,'none');
  assert.equal(status().nextDue,'2025-12-17');
  state.ledger.rows[0].kind = 'payment';
  assert.equal(status().type,'paid');
  assert.equal(status().lastPaidOn,'2025-11-07');
  const receipt = payment(state,archive.date,'RSD',800000,[credit(group,'2025-12',800000)]);
  assert.equal(status().type,'none');
  assert.equal(status().nextDue,'2026-01-17');
  A.saveOperation(state,{...receipt,allocations:[credit(group,'2025-11',800000)]},receipt.id);
  assert.equal(status().type,'paid');
  assert.equal(status().nextDue,'2025-12-17');
});

test('an agreed receipt in another currency settles a month or a range without counting a second receipt', () => {
  const state = emptyState();
  const client = createClient(state,{name:'Клиент'},'2024-10-01');
  const group = enrollment(state,client,{startsOn:'2024-11-12',billingFrom:'2024-12'});
  const settle = (firstMonth,lastMonth,part,replacedId) => A.settleMonths(state,{serviceId:group.id,firstMonth,lastMonth,part},replacedId,'2024-11-17');
  const november = payment(state,'2024-11-01','RUB',800000,settle('2024-11',undefined,800000));
  assert.equal(A.monthlyCharge(state,group,'2024-11','2024-11-17').remaining,0);
  assert.deepEqual(A.summarize(state,'2024-11').receipts,{RUB:800000});
  assert.throws(()=>settle('2024-11',undefined,800000),/уже оплачен/);
  assert.deepEqual(settle('2024-11',undefined,800000,november.id),november.allocations);
  payment(state,'2024-11-10','RSD',200000,[credit(group,'2024-12',200000)]);
  const rest = settle('2024-11','2025-02',2300001);
  assert.deepEqual(rest.map(item=>[item.month,item.credit]),[['2024-12',600000],['2025-01',800000],['2025-02',800000]]);
  assert.equal(rest.reduce((total,item)=>total+item.part,0),2300001);
  payment(state,'2024-11-17','RUB',2300001,rest);
  assert.deepEqual(A.summarize(state,'2024-11').receipts,{RUB:3100001,RSD:200000});
  assert.deepEqual(A.summarize(state,'2024-12').receipts,{});
  assert.equal(A.currentPaymentStatuses(state,'2024-11-17').get(group.id).nextDue,'2025-03-24');
});

test('client history merges old receipts with actual operations and replaces an undated coverage marker', () => {
  const state = emptyState();
  const client = createClient(state,{name:'Клиент'},'2024-10-01');
  const group = enrollment(state,client,{startsOn:'2024-11-12',billingFrom:'2024-12',coveredThrough:'2024-11'});
  const october = { kind:'payment',block:'belgrade',owners:[client.id],date:'2024-10-03',month:'2024-10',values:{RSD:800000} };
  state.ledger = {rows:[october,{...october,kind:'repeat'},
    {...october,kind:'review',date:'2024-11-04',month:'2024-11'}]};
  const day = '2024-11-17';
  const history = () => A.clientAccountHistory(state,client.id,day);
  assert.deepEqual(history().map(item=>item.type),['coverage','ledger']);
  assert.equal(history()[1].row.date,'2024-10-03');
  assert.equal(A.monthlyCharge(state,group,'2024-11',day).coverageOnly,true);
  assert.deepEqual(A.combinedSummary(state,'2024-11').receipts,{});
  const values = {serviceId:group.id,firstMonth:'2024-11',part:800000,recordCovered:true};
  const allocations = A.settleMonths(state,values,undefined,day);
  const november = payment(state,'2024-11-01','RUB',800000,allocations);
  assert.deepEqual(history().map(item=>item.type),['operation','ledger']);
  assert.equal(history()[0].operation.id,november.id);
  assert.deepEqual(A.combinedSummary(state,'2024-11').receipts,{RUB:800000});
  assert.throws(()=>A.settleMonths(state,values,undefined,day),/уже записана полная оплата/);
  state.ledger.rows.push({...october,date:'2024-11-01',month:'2024-11',values:{RUB:800000}});
  assert.equal(history().length,2);
  A.setVoided(state,november.id,true);
  assert.deepEqual(history().map(item=>item.type),['coverage','operation','ledger','ledger']);
});

test('history keeps the group, gym and outdoor tariffs distinct, including split archive receipts', () => {
  const state=emptyState();
  const client=createClient(state,{name:'Клиент'},'2024-10-01');
  const group=enrollment(state,client);
  const personal=enrollment(state,client,{kind:'personal',block:'personal',place:'Зал',day:null,reminder:false,rate:400000});
  const [session,paid]=A.savePaidSession(state,{serviceId:personal.id,place:'Зал',currency:'RSD',amount:400000,date:'2024-10-08',note:''},400000);
  const mixed=payment(state,'2024-10-09','RSD',1200000,[credit(group,'2024-10',800000),credit(personal,null,400000)]);
  const archive={kind:'payment',block:'belgrade',date:'2024-10-03',month:'2024-10',owners:[client.id],values:{RSD:1200000},
    packageParts:{RSD:{belgrade:800000,personal:400000}}};
  state.ledger={rows:[archive]};
  const history=A.clientAccountHistory(state,client.id,'2024-10-17');
  const filtered=tariff=>A.filterClientAccountHistory(state,history,client.id,tariff).map(item=>item.operation ?? item.row.values);
  const gymHistory=filtered('personal-gym');
  assert.deepEqual(new Set(gymHistory.filter(item=>item.kind)),new Set([mixed,paid,session]));
  assert.deepEqual(gymHistory.filter(item=>item.RSD),[{RSD:400000}]);
  assert.deepEqual(filtered('belgrade'),[mixed,{RSD:800000}]);
  const outdoor=enrollment(state,client,{kind:'personal',block:'personal',place:'Улица',day:null,reminder:false,rate:400000});
  assert.deepEqual([A.tariffLabel(group),A.tariffLabel(personal),A.tariffLabel(outdoor)],['Группа','Зал','Улица']);
  assert.deepEqual(filtered('personal-outside'),[]);
  assert.equal(filtered('personal-gym').filter(item=>item.RSD).length,0);
});

test('history exposes imported visits without an assigned tariff and omits tariffs without records', () => {
  const state = emptyState(), client = createClient(state,{name:'Клиент'},'2026-08-01');
  const group = enrollment(state,client,{startsOn:'2026-08-01'});
  enrollment(state,client,{kind:'personal',block:'personal',place:'Улица',day:null,reminder:false,rate:400000});
  const receipt = payment(state,'2026-08-01','RSD',800000,[credit(group,'2026-08',800000)]);
  state.ledger = {rows:[{
    id:'ledger-gym-visit',sourceLedgerRowId:'ledger-gym-month',kind:'session',date:'2026-07-22',month:'2026-07',
    owners:[client.id],block:'personal',place:'Зал',values:{RSD:400000}
  }]};
  const history = A.clientAccountHistory(state,client.id,'2026-08-15');
  const byTariff = A.clientHistoryByTariff(state,history,client.id);
  assert.deepEqual([...byTariff.keys()],['belgrade','personal-gym']);
  assert.deepEqual(byTariff.get('belgrade').map(item=>item.operation.id),[receipt.id]);
  assert.deepEqual(byTariff.get('personal-gym').map(item=>item.row.date),['2026-07-22']);
});

test('moving a due day preserves receipts and can apply for one month or from a selected month', () => {
  const state = emptyState();
  const client = createClient(state,{name:'Клиент'},'2024-10-01');
  const service = enrollment(state,client,{startsOn:'2024-11-12',day:28});
  const receipt = payment(state,'2024-11-01','RUB',800000,[credit(service,'2024-11',800000)]);
  const status = () => A.currentPaymentStatuses(state,'2024-11-17').get(service.id);
  assert.equal(status().due,'2024-11-28');
  A.movePaymentDay(state,service.id,'2024-11',1,'once');
  assert.equal(status().due,'2024-11-01');
  assert.equal(status().nextDue,'2024-12-28');
  A.movePaymentDay(state,service.id,'2024-12',3,'from');
  assert.equal(status().nextDue,'2024-12-03');
  assert.equal(A.paymentReminders(state,'2024-12-02')[0].due,'2024-12-03');
  const restored = parseImport(exportState(state));
  const saved = A.accounting(restored).services[service.id];
  assert.equal(A.monthlyCharge(restored,saved,'2025-01','2024-11-17').due,'2025-01-03');
  assert.deepEqual(A.accounting(restored).operations[receipt.id],receipt);
  assert.throws(()=>A.movePaymentDay(state,service.id,'2024-10',1,'once'),/месяц действия тарифа/);
});

test('pauses stay distinct from endings and suppress charges due during a recorded pause', () => {
  const state = emptyState();
  const client = createClient(state, { name: 'Клиент' }, '2024-10-01');
  const service = enrollment(state, client, { day: 31 });
  editClient(state, client.id, { status: 'На паузе' }, '2024-10-30');
  assert.deepEqual(A.paymentReminders(state, '2024-10-31'), []);
  editClient(state, client.id, { status: 'Активный' }, '2024-11-03');
  assert.deepEqual(A.movementFor(state, '2024-10').map(e => e.movement), ['paused', 'new']);
  assert.deepEqual(A.movementFor(state, '2024-11').map(e => e.movement), ['returned']);
  assert.deepEqual(A.paymentReminders(state, '2024-11-27').map(r => [r.service.id, r.due]), [[service.id, '2024-11-30']]);
});

test('pausing and ending a single tariff preserve receipts and skip dues while it is inactive', () => {
  const state = emptyState();
  const client = createClient(state,{name:'Клиент'},'2024-10-01');
  const group = enrollment(state,client,{day:15});
  const hall = A.restoreHistoricalVisitTariff(state,client.id,'Зал','RSD',400000,'2024-10-01');
  const receipt = payment(state,'2024-10-15','RSD',800000,[credit(group,'2024-10',800000)]);
  A.stopService(state,group.id,'pause','2024-11-01','2024-11-10');
  assert.equal(A.activeService(hall,'2024-11-10'),true);
  assert.equal(state.clients[client.id].status,'Активный');
  assert.deepEqual(A.paymentReminders(state,'2024-11-15'),[]);
  const restored = A.restoreService(state,group.id,'2024-12-01');
  assert.equal(A.monthlyCharge(state,restored,'2024-11','2024-12-01'),null);
  assert.equal(A.monthlyCharge(state,restored,'2024-10','2024-12-01').remaining,0);
  assert.equal(A.monthlyCharge(state,restored,'2024-12','2024-12-01').due,'2024-12-15');
  A.stopService(state,group.id,'end','2024-12-04','2024-12-04');
  const returned = A.restoreService(state,group.id,'2025-01-04');
  assert.equal(A.monthlyCharge(state,returned,'2024-12','2025-01-04'),null);
  assert.equal(A.monthlyCharge(state,returned,'2025-01','2025-01-04').remaining,800000);
  assert.deepEqual(A.accounting(state).operations[receipt.id],receipt);
  assert.throws(()=>A.restoreHistoricalVisitTariff(state,client.id,'Зал','RSD',400000,'2025-01-04'),/уже есть тариф/);
  assert.doesNotThrow(()=>parseImport(exportState(state)));
});

test('editing a reconstructed pause can restore a date before the tariff was re-created', () => {
  const state = emptyState(), client = createClient(state,{name:'Клиент'},'2024-09-01');
  const group = enrollment(state,client,{startsOn:'2024-11-18',day:1});
  A.saveTariffPause(state,group.id,{from:'2024-11-18'},'2024-11-18');
  const corrected = A.saveTariffPause(state,group.id,{from:'2024-10-01',replaceFrom:'2024-11-18'},'2024-11-18');
  assert.equal(corrected.startsOn,'2024-11-18');
  assert.equal(A.servicePause(corrected,'2024-11-18').from,'2024-10-01');
  assert.equal(A.monthlyCharge(state,corrected,'2024-10','2024-11-18'),null);
  assert.equal(A.activeService(A.restoreService(state,group.id,'2024-11-18'),'2024-11-18'),true);
});

test('a future pause begins at the first unpaid renewal and keeps the paid term available', () => {
  const state = emptyState(), client = createClient(state,{name:'Клиент'},'2024-10-01');
  const group = enrollment(state,client,{day:1});
  payment(state,'2024-10-01','RSD',800000,[credit(group,'2024-10',800000)]);
  assert.equal(A.paidServicePeriodEnd(state,group,'2024-10-17','2024-10-17'),'2024-11-01');
  const paused = A.saveTariffPause(state,group.id,{from:'2024-11-01'},'2024-10-17');
  assert.equal(A.activeService(paused,'2024-10-31'),true);
  assert.equal(A.activeService(paused,'2024-11-01'),false);
  assert.equal(A.monthlyCharge(state,paused,'2024-10','2024-11-01').remaining,0);
  assert.equal(A.monthlyCharge(state,paused,'2024-11','2024-11-01'),null);
});

test('a paid-term freeze preserves days, crosses a calendar month, and moves the reminder and charge together', () => {
  const state = emptyState(), client = createClient(state,{name:'Клиент'},'2024-10-01');
  const group = enrollment(state,client,{startsOn:'2024-10-28',day:28});
  const receipt = payment(state,'2024-10-28','RSD',800000,[credit(group,'2024-10',800000)]);
  const options = {from:'2024-11-24',until:'2024-12-08'};
  const frozen = A.saveTariffPause(state,group.id,options,'2024-11-24');
  assert.equal(A.activeService(frozen,'2024-12-07'),false);
  assert.equal(A.activeService(frozen,'2024-12-08'),true);
  assert.equal(A.monthlyCharge(state,frozen,'2024-10','2024-12-08').remaining,0);
  assert.equal(A.monthlyCharge(state,frozen,'2024-11','2024-12-08').due,'2024-12-12');
  assert.equal(A.monthlyCharge(state,frozen,'2024-12','2024-12-08').due,'2025-01-11');
  assert.deepEqual(A.paymentReminders(state,'2024-12-07'),[]);
  assert.deepEqual(A.paymentReminders(state,'2024-12-12').map(({month,due})=>[month,due]),[['2024-11','2024-12-12']]);
  const status = A.currentPaymentStatuses(state,'2024-12-09',client.id).get(group.id);
  assert.deepEqual([status.month,status.due,status.timing],['2024-11','2024-12-12','upcoming']);
  assert.deepEqual(A.accounting(state).operations[receipt.id],receipt);
  assert.doesNotThrow(()=>parseImport(exportState(state)));
  const early = A.restoreService(state,group.id,'2024-12-01');
  assert.equal(A.monthlyCharge(state,early,'2024-11','2024-12-01').due,'2024-12-05');
});

test('ending and returning a personal tariff on its first day leaves its advance available', () => {
  const state = emptyState();
  const client = createClient(state,{name:'Клиент'},'2024-10-01');
  const hall = A.restoreHistoricalVisitTariff(state,client.id,'Зал','RSD',400000,'2024-10-01');
  payment(state,'2024-10-01','RSD',800000,[credit(hall,null,800000)]);
  const ended = A.stopService(state,hall.id,'end','2024-10-01','2024-10-01');
  assert.equal(A.activeService(ended,'2024-10-01'),false);
  const returned = A.restoreService(state,hall.id,'2024-10-01');
  assert.equal(A.activeService(returned,'2024-10-01'),true);
  assert.equal(A.serviceBalance(state,returned.id,'2024-10-01').balance,800000);
});

test('a trial tariff returned from old visits can be removed without touching their history', () => {
  const state = emptyState(), client = createClient(state,{name:'Клиент'},'2024-07-22');
  const date = '2024-11-18';
  const [visit,receipt] = A.savePersonalVisit(state,{clientId:client.id,oneOff:true,place:'Зал',currency:'RSD',rate:400000,
    date:'2024-07-22',payment:{date:'2024-07-22',amount:400000}});
  const trial = A.restoreHistoricalVisitTariff(state,client.id,'Зал','RSD',400000,date);
  assert.equal(A.canCancelServiceReturn(state,trial,date),true);
  A.cancelServiceReturn(state,trial.id,date);
  assert.equal(A.accounting(state).services[trial.id],undefined);
  assert.deepEqual(A.operations(state,{clientId:client.id}),[visit,receipt].sort((a,b)=>a.id.localeCompare(b.id)));
  const used = A.restoreHistoricalVisitTariff(state,client.id,'Зал','RSD',400000,date);
  payment(state,date,'RSD',400000,[credit(used,null,400000)]);
  assert.throws(()=>A.cancelServiceReturn(state,used.id,date),/уже нельзя отменить/);
});

test('undoing a personal tariff return restores the previous pause and preserves prior payments', () => {
  const state = emptyState(), client = createClient(state,{name:'Клиент'},'2024-10-01');
  const service = enrollment(state,client,{kind:'personal',block:'personal',place:'Зал',day:null,reminder:false,rate:400000});
  payment(state,'2024-10-01','RSD',800000,[credit(service,null,800000)]);
  const paused = A.stopService(state,service.id,'pause','2024-11-01','2024-11-10');
  A.restoreService(state,service.id,'2024-11-10');
  A.cancelServiceReturn(state,service.id,'2024-11-10');
  assert.deepEqual(A.accounting(state).services[service.id],paused);
  assert.equal(A.serviceBalance(state,service.id,'2024-11-10').balance,800000);
  assert.doesNotThrow(()=>parseImport(exportState(state)));
});

test('a closed monthly tariff offers debt payment only for a due uncovered month during service', () => {
  const state = emptyState(), client = createClient(state,{name:'Клиент'},'2024-10-01');
  const service = enrollment(state,client,{day:15,endsOn:'2024-11-14'});
  assert.equal(A.firstPastCharge(state,[service],'2024-11-18').month,'2024-10');
  payment(state,'2024-10-15','RSD',800000,[credit(service,'2024-10',800000)]);
  assert.equal(A.firstPastCharge(state,[service],'2024-11-18'),null);
});

test('sessions consume advances without increasing receipts and expenses affect only the balance', () => {
  const state = emptyState();
  const client = createClient(state, { name: 'Клиент' }, '2024-10-01');
  const service = enrollment(state, client, { kind: 'personal', block: 'personal', day: null, reminder: false, place: 'Улица', rate: 400000 });
  payment(state, '2024-11-05', 'RSD', 4000000, [credit(service, null, 4000000)]);
  for (const date of ['2024-11-05', '2024-11-10']) A.saveOperation(state, { kind: 'session', serviceId: service.id, date, place: 'Улица', currency: 'RSD', amount: 400000, note: '' });
  A.saveOperation(state, { kind: 'expense', category: 'Оплата тренеру', date: '2024-11-11', currency: 'RSD', amount: 600000, quantity: 3, rate: 200000, note: '' });
  assert.deepEqual(A.serviceBalance(state, service.id, '2024-11-11'), { received: 4000000, used: 800000, balance: 3200000 });
  const summary = A.summarize(state, '2024-11');
  assert.deepEqual(summary.receipts, { RSD: 4000000 });
  assert.deepEqual(summary.sessions, { RSD: 800000 });
  assert.deepEqual(summary.localBalance, { RSD: 3400000 });
});

test('a paid session is atomic and creates one receipt for the editable amount', async () => {
  const state = emptyState();
  const client = createClient(state, { name:'Клиент' }, '2024-10-01');
  const service = enrollment(state, client, { kind:'personal', block:'personal', day:null, reminder:false, place:'Зал', rate:400000 });
  const values = { serviceId:service.id, date:'2024-11-11', place:'Зал', currency:'RSD', amount:400000, note:'' };
  assert.throws(() => A.savePaidSession(state, values, 0), /сумму/);
  assert.equal(A.operations(state).length, 0);
  beginCloudSync(state, '10000000-0000-4000-8000-000000000001');
  const store = await createStore({ load:async () => JSON.stringify(state), save:async () => {} });
  const [session, receipt] = await store.mutate(next => A.savePaidSession(next, values, 300000));
  assert.equal(receipt.sessionId, session.id);
  assert.deepEqual(A.summarize(store.state(), '2024-11').receipts, { RSD:300000 });
  assert.deepEqual(A.serviceBalance(store.state(), service.id), { received:300000, used:400000, balance:-100000 });
  assert.deepEqual(Object.keys(store.state().cloudSync.pending).filter(key => key.startsWith('operations/')).sort(),
    [receipt, session].map(item => 'operations/' + item.id).sort());
});

test('legacy backups open, accounting survives restore, and merge does not duplicate a payment', async () => {
  const legacy = emptyState();
  const client = createClient(legacy, { name: 'Клиент' }, '2024-10-01');
  createTask(legacy, client.id, 'Проверить план');
  legacy.settings.drafts = { [client.id]: { text: 'Черновик' } };
  let stored = JSON.stringify(legacy);
  const adapter = { load: async () => stored, save: async value => { stored = value; } };
  let store = await createStore(adapter);
  await store.mutate(state => {
    const service = enrollment(state, client);
    payment(state, '2024-10-24', 'RSD', 800000, [credit(service, '2024-10', 800000)]);
  });
  store = await createStore(adapter);
  const restored = parseImport(exportState(store.state()));
  assert.equal(A.operations(mergeState(restored, restored)).length, 1);
  assert.equal(Object.keys(restored.tasks).length, 1);
  assert.equal(restored.settings.drafts[client.id].text, 'Черновик');
  await store.replace(legacy);
  assert.equal(A.operations(store.state()).length, 0);
  assert.equal(Object.keys(store.state().clients).length, 1);
});

function onlineToGroup() {
  const state=emptyState(),today='2026-12-09';
  const client=createClient(state,{name:'Тестовый клиент'},'2026-11-05');
  const source=enrollment(state,client,{kind:'online',block:'online',currency:'RUB',rate:600000,day:5,startsOn:'2026-11-05'});
  const request={serviceId:source.id,tariff:'belgrade',from:'2026-12-08',day:5,currency:'RSD',rate:800000,mode:'replace'};
  return {state,today,client,source,request};
}

test('switching Online to Group from December 8 replaces the December bill and preserves November',()=>{
  const {state,today,client,source,request}=onlineToGroup();
  const receipt={date:'2026-12-08',currency:'RSD',amount:800000};
  const before=structuredClone(state);
  const preview=A.previewMonthlyTariffSwitch(state,{...request,receipt},today);
  assert.deepEqual(state,before);
  assert.equal(preview.newCharge.remaining,0);
  assert.equal(preview.oldCharge,null);
  assert.equal(preview.nextDue,'2027-01-05');
  const {previous,next}=A.switchMonthlyTariff(state,{...request,receipt},today);
  assert.equal(previous.id,source.id);
  assert.equal(previous.endsOn,'2026-12-07');
  assert.equal(A.activeService(previous,'2026-12-07'),true);
  assert.equal(A.activeService(previous,'2026-12-08'),false);
  assert.equal(A.activeService(next,'2026-12-08'),true);
  assert.equal(A.monthlyCharge(state,previous,'2026-12',today),null);
  assert.equal(A.monthlyCharge(state,previous,'2026-11',today).remaining,600000);
  assert.deepEqual(A.outstandingClientDebts(state,today).totals,{RUB:600000});
  assert.deepEqual(A.combinedSummary(state,'2026-12').receipts,{RSD:800000});
  assert.equal(A.currentPaymentStatuses(state,today,client.id).get(next.id).nextDue,'2027-01-05');
  assert.throws(()=>A.switchMonthlyTariff(state,{...request,receipt},today),/действующий месячный тариф/u);
  assert.throws(()=>payment(state,receipt.date,'RUB',600000,[credit(previous,'2026-12',600000)]),/перенесено/u);
  assert.equal(Object.keys(A.accounting(state).operations).length,1);
  A.validateAccounting(state);
});

test('tariff change reassigns a recorded foreign-currency receipt by ID and protects against duplicates',()=>{
  const {state,today,source,request}=onlineToGroup();
  const date='2026-12-08',amount=800000;
  const recorded=payment(state,date,'RSD',amount,[credit(source,'2026-12',amount,600000)]);
  const [candidate]=A.tariffSwitchReceipts(state,source,A.tariffTerms('belgrade'),'2026-12');
  const before=structuredClone(state);
  assert.throws(()=>A.switchMonthlyTariff(state,{...request,receipt:{date,amount,currency:'RSD'}},today),/уже есть в истории/u);
  assert.throws(()=>A.switchMonthlyTariff(state,request,today),/уже есть оплата/u);
  assert.deepEqual(state,before);
  const {next,payment:moved}=A.switchMonthlyTariff(state,{...request,receipt:{key:candidate.key,expected:candidate}},today);
  assert.equal(moved.id,recorded.id);
  assert.equal(moved.amount,recorded.amount);
  assert.equal(moved.date,recorded.date);
  assert.deepEqual(moved.allocations,[credit(next,'2026-12',amount)]);
  assert.deepEqual(A.combinedSummary(state,'2026-12').receipts,{RSD:amount});
  assert.equal(A.monthlyCharge(state,next,'2026-12',today).remaining,0);
});

test('tariff change uses a selected imported receipt once and leaves its source intact',()=>{
  const {state,today,client,source,request}=onlineToGroup();
  const row={id:'import-transfer',kind:'payment',owners:[client.id],date:'2026-12-08',month:'2026-12',
    block:'belgrade',package:'belgrade',values:{RSD:800000}};
  state.ledger={rows:[row]};
  const [candidate]=A.tariffSwitchReceipts(state,source,A.tariffTerms('belgrade'),'2026-12');
  const {next,payment:moved}=A.switchMonthlyTariff(state,{...request,receipt:{key:candidate.key,expected:candidate}},today);
  assert.equal(moved.sourceReceipt.rowId,row.id);
  assert.deepEqual(state.ledger.rows,[row]);
  assert.equal(A.monthlyCharge(state,next,'2026-12',today).remaining,0);
  assert.deepEqual(A.combinedSummary(state,'2026-12').receipts,{RSD:800000});
  assert.equal(A.combinedSummary(state,'2026-12').imported.skippedDuplicates,1);
});

test('keeping the old bill retains its due date and future prepayments require review',()=>{
  const {state,today,source,request}=onlineToGroup();
  const receipt=payment(state,'2026-12-08','RUB',600000,[credit(source,'2027-01',600000)]);
  const before=structuredClone(state);
  assert.throws(()=>A.switchMonthlyTariff(state,request,today),/за следующий месяц/u);
  assert.deepEqual(state,before);
  A.setVoided(state,receipt.id,true);
  const {previous,next}=A.switchMonthlyTariff(state,{...request,from:'2026-12-03',mode:'keep'},today);
  assert.equal(A.monthlyCharge(state,previous,'2026-12',today).due,'2026-12-05');
  assert.equal(A.monthlyCharge(state,previous,'2026-12',today).remaining,600000);
  assert.equal(A.monthlyCharge(state,previous,'2027-01','2027-01-09'),null);
  assert.equal(A.monthlyCharge(state,next,'2026-12',today).remaining,800000);
  const restored=A.restoreService(state,previous.id,'2027-02-06');
  assert.notEqual(restored.id,previous.id);
  assert.equal(A.monthlyCharge(state,previous,'2027-02','2027-02-09'),null);
});

test('unallocated personal advance pays held sessions at both venues without counting another receipt',()=>{
  const state=emptyState(),client=createClient(state,{name:'Тестовый клиент'},'2026-12-01');
  const personal={kind:'personal',block:'personal',startsOn:'2026-12-01',rate:500000,day:null,reminder:false};
  const gym=enrollment(state,client,{...personal,place:'Зал'});
  const outdoor=enrollment(state,client,{...personal,place:'Улица'});
  const group=enrollment(state,client,{startsOn:'2026-12-01',day:9});
  const topup=A.saveClientAdvance(state,{clientId:client.id,date:'2026-12-07',currency:'RSD',scope:'personal',amount:5000000},'2026-12-10');
  assert.equal(topup.allocations.length,0);
  const visit=(service,date)=>A.saveOperation(state,{kind:'session',serviceId:service.id,place:service.place,date,
    amount:service.rate,currency:'RSD',note:''});
  visit(outdoor,'2026-12-06');
  visit(gym,'2026-12-08');
  visit(outdoor,'2026-12-10');
  assert.deepEqual(A.clientAdvanceSummary(state,client.id,'2026-12-10').totals,{RSD:4000000});
  assert.equal(A.monthlyCharge(state,group,'2026-12','2026-12-10').remaining,800000);
  const [unpaid]=A.personalReceivables(state,'2026-12-10',client.id);
  assert.equal(unpaid.remaining,500000);
  assert.deepEqual(A.combinedSummary(state,'2026-12').receipts,{RSD:5000000});
  assert.equal(A.combinedSummary(state,'2026-12').blocks.advance.RSD,5000000);
  assert.equal(A.clientAccountHistory(state,client.id,'2026-12-10').filter(entry=>entry.operation?.kind==='payment').length,1);
  assert.equal(A.availablePersonalAdvance(state,gym,'2026-12-10'),4000000);
  assert.throws(()=>A.saveClientAdvance(state,{clientId:client.id,date:topup.date,currency:'RSD',scope:'personal',amount:topup.amount}),/уже записано/u);
  A.validateAccounting(state);
});

test('a reconciled receipt closes the agreed amount without funding a later visit or duplicating income',()=>{
  const state=emptyState(), client=createClient(state,{name:'Спортсмен'},'2026-11-01');
  const group=enrollment(state,client,{startsOn:'2026-11-01',day:20});
  const gym=enrollment(state,client,{kind:'personal',block:'personal',startsOn:'2026-12-01',rate:400000,day:null,reminder:false,place:'Зал'});
  const visit=date=>A.saveOperation(state,{kind:'session',date,serviceId:gym.id,place:'Зал',currency:'RSD',amount:400000,note:''});
  visit('2026-12-23');
  const receipt=A.saveOperation(state,{kind:'payment',date:'2026-12-23',currency:'RSD',amount:4000000,payer:'',
    allocations:[credit(group,'2026-11',800000),credit(group,'2026-12',800000)],
    advance:{clientId:client.id,scope:'any',amount:2400000,reconciled:2000000},note:'Сверка за прошлый период'});
  const day='2026-12-28';
  A.validateAccounting(state);
  assert.deepEqual(A.outstandingClientDebts(state,day).totals,{});
  assert.deepEqual(A.clientAdvanceSummary(state,client.id,day).totals,{});
  assert.equal(A.paidServicePeriodEnd(state,group,day,day),'2027-01-20');
  assert.equal(A.combinedSummary(state,'2026-12').receipts.RSD,4000000);
  visit(day);
  assert.equal(A.serviceBalance(state,gym.id,day).balance,-400000);
  assert.throws(()=>A.saveOperation(state,{...receipt,advance:{...receipt.advance,reconciled:2500000}},receipt.id),/сверки/);
});

test('an unrestricted advance can settle an older charge explicitly and then fund group and personal once',()=>{
  const state=emptyState(),client=createClient(state,{name:'Тестовый клиент'},'2026-11-01');
  const group=enrollment(state,client,{startsOn:'2026-11-01',day:9});
  const gym=enrollment(state,client,{kind:'personal',block:'personal',startsOn:'2026-12-01',rate:500000,day:null,reminder:false,place:'Зал'});
  const topup=A.saveClientAdvance(state,{clientId:client.id,date:'2026-12-08',currency:'RSD',scope:'any',amount:2000000,
    debt:{key:group.id+'/2026-11',amount:800000,expectedRemaining:800000}},'2026-12-10');
  assert.equal(topup.advance.amount,1200000);
  assert.equal(A.monthlyCharge(state,group,'2026-11','2026-12-08').remaining,0);
  assert.equal(A.monthlyCharge(state,group,'2026-12','2026-12-08').remaining,800000);
  assert.deepEqual(A.clientAdvanceSummary(state,client.id,'2026-12-08').totals,{RSD:1200000});
  assert.deepEqual(A.clientAdvanceSummary(state,client.id,'2026-12-09').totals,{RSD:400000});
  assert.equal(A.monthlyCharge(state,group,'2026-12','2026-12-09').fromClientAdvance,800000);
  const visit=A.saveOperation(state,{kind:'session',serviceId:gym.id,place:'Зал',date:'2026-12-09',amount:500000,currency:'RSD',note:''});
  const result=A.personalVisitSettlements(state,client.id,'2026-12-10').get(visit.id);
  assert.equal(result.remaining,100000);
  assert.equal(result.fromClientAdvance,400000);
  const summary=A.clientAdvanceSummary(state,client.id,'2026-12-10');
  assert.deepEqual(summary.totals,{});
  assert.deepEqual(summary.receipts.get(topup.id).uses.map(({month,amount})=>[month,amount]),[['2026-12',800000],[undefined,400000]]);
  assert.deepEqual(A.outstandingClientDebts(state,'2026-12-10').totals,{RSD:100000});
  assert.deepEqual(A.combinedSummary(state,'2026-12').receipts,{RSD:2000000});
  assert.deepEqual(Object.keys(A.accounting(state).operations).length,2);
  A.setVoided(state,topup.id,true);
  assert.equal(A.monthlyCharge(state,group,'2026-12','2026-12-10').remaining,800000);
  assert.equal(A.personalVisitSettlements(state,client.id,'2026-12-10').get(visit.id).remaining,500000);
});

test('group funding respects dates, currencies, pauses, and partial payment',()=>{
  const state=emptyState(),client=createClient(state,{name:'Тестовый клиент'},'2026-11-01');
  const group=enrollment(state,client,{startsOn:'2026-11-01',day:9,pauses:[{from:'2027-01-01',until:'2027-02-01'}]});
  A.saveClientAdvance(state,{clientId:client.id,date:'2026-12-07',currency:'EUR',scope:'any',amount:10000},'2026-12-10');
  A.saveClientAdvance(state,{clientId:client.id,date:'2026-12-08',currency:'RSD',scope:'any',amount:300000},'2026-12-10');
  A.saveClientAdvance(state,{clientId:client.id,date:'2026-12-10',currency:'RSD',scope:'any',amount:700000},'2026-12-10');
  assert.equal(A.monthlyCharge(state,group,'2026-11','2026-12-10').remaining,800000);
  assert.equal(A.monthlyCharge(state,group,'2026-12','2026-12-10').remaining,500000);
  assert.equal(A.monthlyCharge(state,group,'2027-01','2027-01-10'),null);
  assert.deepEqual(A.clientAdvanceSummary(state,client.id,'2027-01-10').totals,{RSD:700000,EUR:10000});
  assert.equal(A.monthlyCharge(state,group,'2027-02','2027-02-09').remaining,100000);
});
