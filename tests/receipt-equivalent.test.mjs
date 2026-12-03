import test from 'node:test';
import assert from 'node:assert/strict';
import {createReceiptRates,DEFAULT_RECEIPT_GOAL,receiptEquivalent,receiptGoal,receiptProjection} from '../src/receipt-equivalent.js';

test('receipt equivalent converts the currencies, rounds the total once and tracks the monthly goal',()=>{
  const amounts={RSD:45000000,RUB:600000,EUR:8000};
  const rates={RUB:{base:'RUB',rate:1.3093},EUR:{base:'EUR',rate:117.6}};
  const result=receiptEquivalent(amounts,rates,DEFAULT_RECEIPT_GOAL);
  assert.equal(result.total,46726400);
  assert.equal(result.remaining,3273600);
  assert.equal(result.percent,93);
  assert.deepEqual(receiptEquivalent(amounts,{EUR:rates.EUR},DEFAULT_RECEIPT_GOAL),{missing:['RUB']});
  assert.deepEqual(receiptEquivalent({}, {}, DEFAULT_RECEIPT_GOAL),
    {total:0,used:[],remaining:DEFAULT_RECEIPT_GOAL,percent:0});
  assert.equal(receiptGoal({monthlyReceiptGoals:{'2026-12':45000000}},'2026-12'),45000000);
  assert.equal(receiptGoal({monthlyReceiptGoals:{'2026-12':45000000}},'2027-01'),DEFAULT_RECEIPT_GOAL);
  assert.equal(receiptGoal({monthlyReceiptGoals:{'2026-12':{amount:49000000,growth:8,note:'Ориентир'}}},'2026-12'),49000000);
  assert.equal(receiptProjection(45000000,10),49500000);
  assert.equal(receiptProjection(45000000,-10),40500000);
  assert.equal(receiptProjection(undefined,10),null);
});

test('rates are fetched per currency, coalesce concurrent requests and retain the last publication offline',async()=>{
  let disk=null,date=new Date('2026-12-03T20:00:00Z'),calls=0,offline=false;
  const storage={getItem:()=>disk,setItem:(_,value)=>{disk=value;}};
  const request=async url=>{
    calls++;
    assert.equal(url,'https://api.frankfurter.dev/v2/rate/RUB/RSD?providers=nbs');
    if(offline)throw Error('Offline');
    return {ok:true,json:async()=>({base:'RUB',quote:'RSD',date:'2026-12-03',rate:1.3093})};
  };
  const rates=createReceiptRates({storage,request,now:()=>date});
  const amounts={RSD:10000,RUB:600000};
  await Promise.all([rates.refresh(amounts),rates.refresh(amounts)]);
  await rates.refresh(amounts);
  assert.equal(calls,1);
  offline=true; date=new Date('2026-12-04T00:00:00Z');
  const restart=createReceiptRates({storage,request,now:()=>date});
  assert.equal((await restart.refresh(amounts)).RUB.date,'2026-12-03');
  assert.equal(calls,2);
  assert.deepEqual(await restart.refresh({RSD:10000}),restart.read());
  assert.equal(calls,2);
});
