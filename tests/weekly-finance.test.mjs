import test from 'node:test';
import assert from 'node:assert/strict';
import * as A from '../src/accounting.js';
import { createClient, emptyState, scheduleClientPause } from '../src/core.js';
import { saveWeeklyFinanceCheckpoint, weeklyFinance } from '../src/weekly-finance.js';

const month = '2026-12';
const setup = () => {
  const state=emptyState();
  const client = name => createClient(state,{name},'2026-11-01');
  const tariff = (client,kind,rate,terms={}) => A.saveService(state,{
    clientId:client.id,kind,block:kind,rate,currency:'RSD',startsOn:'2026-12-01',endsOn:null,
    day:kind==='personal'?null:20,reminder:false,place:kind==='personal'?'Зал':null,...terms
  });
  const receipt=(date,amount,service)=>A.saveOperation(state,{kind:'payment',date,currency:service.currency,amount,note:'',payer:'',
    allocations:[{serviceId:service.id,month,part:amount,credit:amount}]});
  const report=(day,sessions=[],live=true)=>weeklyFinance(state,{month,entries:A.accountingMonth(state,month).entries,
    schedule:sessions===null?null:{live,sessions},now:new Date(day+'T12:00:00Z')});
  return {state,client,tariff,receipt,report};
};
const visit=(client,key,date,overrides={})=>({key,date,clientId:client.id,place:'Зал',...overrides});

test('weekly cash uses reconciled dates and the plan follows due dates and calendar dates',()=>{
  const {state,client,tariff,receipt,report}=setup();
  const runner=client('Первый клиент'),later=client('Второй клиент');
  const service=tariff(runner,'belgrade',800000,{day:8});
  tariff(later,'online',12000,{currency:'EUR',day:12});
  tariff(runner,'personal',400000);
  receipt('2026-12-06',800000,service);
  const sessions=[visit(runner,'planned','2026-12-09',{ended:true}),visit(runner,'future','2026-12-11')];
  state.ledger={rows:[
    {id:'duplicate',kind:'payment',owners:[runner.id],date:'2026-12-06',month,block:'belgrade',values:{RSD:800000}},
    {id:'new',kind:'payment',owners:[],date:'2026-12-08',month,block:'online',values:{EUR:5000}}
  ]};
  const finance=report('2026-12-10',sessions);
  assert.equal(finance.weekFrom,'2026-12-07');
  assert.equal(finance.weekTo,'2026-12-13');
  assert.deepEqual(finance.receipts,{RSD:800000,EUR:5000});
  assert.deepEqual(finance.weekReceived,{EUR:5000});
  assert.deepEqual(finance.weekPlan,{RSD:1600000,EUR:12000});
  assert.deepEqual(finance.weekPlanThrough,{RSD:1200000});
  assert.deepEqual(finance.planDates.map(item=>item.date),['2026-12-08','2026-12-09','2026-12-11','2026-12-12']);
  assert.equal(finance.unreviewed,1);
});

test('a shared advance is counted once and covers calendar slots and subscription in date order',()=>{
  const {state,client,tariff,report}=setup();
  const runner=client('Тестовый клиент');
  tariff(runner,'belgrade',800000,{day:18});
  tariff(runner,'personal',500000);
  tariff(runner,'personal',500000,{place:'Улица'});
  A.saveClientAdvance(state,{clientId:runner.id,currency:'RSD',date:'2026-12-10',scope:'any',amount:1600000},'2026-12-13');
  const earlyStart='2026-12-19T09:00:00+01:00';
  const sessions=[visit(runner,'more','2026-12-22'),visit(runner,'gym','2026-12-15'),
    visit(runner,'outside','2026-12-19',{place:'Улица',start:earlyStart})];
  const finance=report('2026-12-13',sessions);
  assert.deepEqual(finance.receipts,{RSD:1600000});
  assert.deepEqual(finance.subscriptions,{});
  assert.deepEqual(finance.personal,{RSD:700000});
  assert.deepEqual(finance.personalPayments.map(({clientId,date,start,place,amount,expected})=>[clientId,date,start,place,amount,expected]),[
    [runner.id,'2026-12-19',earlyStart,'Улица',500000,200000],
    [runner.id,'2026-12-22',undefined,'Зал',500000,500000]
  ]);
  assert.deepEqual(finance.forecast,{RSD:2300000});
  assert.equal(A.operations(state).length,1);
});

test('forecast explains planned pause, cancellation and a move and keeps prior debt separate',()=>{
  const {state,client,tariff,report}=setup();
  const paused=client('Клиент с паузой'),runner=client('Персональный клиент');
  tariff(paused,'belgrade',800000,{day:20});
  tariff(runner,'belgrade',600000,{day:2});
  tariff(runner,'personal',400000);
  const initial=[visit(runner,'move','2026-12-16'),visit(runner,'cancel','2026-12-17')];
  const before=report('2026-12-13',initial);
  saveWeeklyFinanceCheckpoint(state,before.checkpoint);
  saveWeeklyFinanceCheckpoint(state,before.checkpoint);
  scheduleClientPause(state,paused.id,{from:'2026-12-20'},undefined,'2026-12-13');
  const after=report('2026-12-14',[visit(runner,'move','2026-12-21'),visit(runner,'cancel','2026-12-17',{cancelled:true})]);
  assert.deepEqual(before.forecast,{RSD:1600000});
  assert.deepEqual(after.forecast,{RSD:400000});
  assert.deepEqual(after.debts,{RSD:600000});
  assert.deepEqual(after.debtors.map(({client,totals})=>[client.id,totals]),[[runner.id,{RSD:600000}]]);
  assert.deepEqual(after.weekPlan,{RSD:1600000});
  assert.deepEqual(after.changes.map(({kind,amount})=>[kind,amount]),
    [['cancelled',-400000],['pause',-800000],['moved',0]]);
  assert.equal(state.events.filter(event=>event.type==='account-weekly-finance').length,1);
  assert.equal(after.reference.id,before.checkpoint.id);
  const unavailable=report('2026-12-14',null);
  assert.equal(unavailable.changes.some(change=>change.kind==='removed'),false);
  assert.equal(unavailable.checkpoint,null);
});

test('unpriced sessions are visible and the month boundary clips the week',()=>{
  const {report}=setup();
  const finance=report('2026-12-02',[{key:'unknown',date:'2026-12-02'}]);
  assert.equal(finance.weekFrom,'2026-12-01');
  assert.equal(finance.unpriced,1);
  assert.equal(finance.weekPlanComplete,false);
  assert.equal(finance.checkpoint,null);
  const closed=report('2027-01-04');
  assert.equal(closed.weekTo,'2026-12-31');
  assert.equal(closed.active,false);
});


test('premium included visits are not unpriced sessions and do not add forecast receipts',()=>{
  const {state,client,tariff,report}=setup();
  const runner=client('Премиум'),service=tariff(runner,'coaching',15000,{block:'online',currency:'EUR',day:20});
  const baseline=report('2026-12-10',[]);
  const visits=[visit(runner,'included-past','2026-12-08',{ended:true,premiumServiceId:service.id}),
    visit(runner,'included-future','2026-12-22',{premiumServiceId:service.id})];
  const actual=report('2026-12-10',visits);
  assert.deepEqual(actual.forecast,baseline.forecast);assert.equal(actual.unpriced,baseline.unpriced);assert.equal(actual.unreviewed,baseline.unreviewed);
});
