import test from 'node:test';
import assert from 'node:assert/strict';
import {athleteDayContents,athletePaymentNotice,athleteWellbeing,athleteWellbeingId,nextAthleteRace,saveAthleteWellbeing} from '../src/athlete-today.js';
import {createClient,emptyState,validateState} from '../src/core.js';
import {cloudData} from '../src/cloud-state.js';
import {saveOperation,saveService} from '../src/accounting.js';
import {createStore} from '../src/store.js';

const today='2026-12-22',tomorrow='2026-12-23';
test('daily wellbeing is one durable, editable self-report in the existing coach journal and cloud record',async()=>{
  let disk;
  const adapter={load:async()=>disk,save:async raw=>{disk=raw;}};
  const store=await createStore(adapter);
  const athlete=await store.mutate(state=>createClient(state,{name:'Тестова Юлия'}));
  const other=await store.mutate(state=>createClient(state,{name:'Другой клиент'}));
  const key=await athleteWellbeingId(athlete.id,today);
  assert.equal(key,await athleteWellbeingId(athlete.id,today));
  assert.notEqual(key,await athleteWellbeingId(athlete.id,tomorrow));
  assert.notEqual(key,await athleteWellbeingId(other.id,today));
  await store.mutate(state=>saveAthleteWellbeing(state,athlete.id,today,'good',key,today));
  const first=athleteWellbeing(store.state(),athlete.id,today);
  assert.equal(first.text,'Хорошо');assert.equal(first.kind,'journal');
  await store.mutate(state=>saveAthleteWellbeing(state,athlete.id,today,'normal',key,today));
  await store.mutate(state=>saveAthleteWellbeing(state,athlete.id,today,'normal',key,today));
  const reopened=(await createStore(adapter)).state();
  assert.equal(Object.keys(reopened.records).length,1);
  assert.equal(athleteWellbeing(reopened,athlete.id,today).createdAt,first.createdAt);
  assert.equal(athleteWellbeing(reopened,athlete.id,today).athleteWellbeing,'normal');
  assert.equal(cloudData(reopened).records[key].text,'Нормально');
  assert.equal(athleteWellbeing(reopened,other.id,today),null);
  assert.throws(()=>saveAthleteWellbeing(reopened,other.id,today,'poor',key,today));
  assert.throws(()=>saveAthleteWellbeing(reopened,athlete.id,tomorrow,'poor',key,today));
  assert.throws(()=>saveAthleteWellbeing(reopened,athlete.id,today,'invented',key,today));
  validateState(reopened);
});

test('Today prioritizes actual personal assignments, finds a verified matching group meeting and shows tomorrow separately',()=>{
  const drills={id:'1',day:today,kind:'group',title:'Drills (easy mode)',description:'СБУ',trainingPeaks:{cardType:'workout',duration:'0:40:00'}};
  const easy={id:'2',day:tomorrow,title:'Easy Run',description:'30 минут спокойно',trainingPeaks:{cardType:'workout',duration:'0:30:00'}};
  const report={id:'3',day:today,kind:'weekly-report',title:'Weekly report'};
  const event={id:'event-4',day:'2026-12-27',title:'Ušće 5K',kind:'external',trainingPeaks:{cardType:'event'}};
  const club={id:'calendar:club',day:today,kind:'group',calendarEventId:'club',start:today+'T07:00:00+01:00'};
  const note={id:'note-5',day:today,kind:'external',title:'Цель недели',trainingPeaks:{cardType:'note'}};
  const week={hasPlan:true,sessions:[club,drills,easy,report,event,note],groupMeetings:[{day:today,cancelled:false}],
    groupWeek:{sessions:[{day:today,title:drills.title,main:drills.description,duration:'0:40:00'}]}};
  const current=athleteDayContents(week,today);
  assert.deepEqual(current.workouts,[drills]);assert.deepEqual(current.notes,[report,note]);assert(current.canJoin(drills));
  assert.deepEqual(athleteDayContents(week,tomorrow).workouts,[easy]);
  assert.deepEqual(athleteDayContents(week,'2026-12-27').races,[event]);
  assert.equal(athleteDayContents(null,today).unavailable,true);
  assert.deepEqual(nextAthleteRace(emptyState(),'athlete',today,week.sessions),{day:'2026-12-27',title:'Ušće 5K',route:'#calendar/2026-12-27',days:5});
});

test('next race also includes a committed upcoming club start, ignores unselected and past races',()=>{
  const state=emptyState(),athlete=createClient(state,{name:'Тестова Юлия'});
  for(const [id,date] of [['past','2026-12-20'],['choosing','2026-12-23'],['future','2027-01-10']]){
    state.events.push({type:'race-defined',race:{id,name:id,date,distances:[]}});
    state.goals[id]={id,title:id,clientId:athlete.id,status:'Согласовано',raceId:id,raceStage:id==='choosing'?'choosing':'registered'};
  }
  assert.deepEqual(nextAthleteRace(state,athlete.id,today,[]),{day:'2027-01-10',title:'future',route:'#races',days:19});
});

test('poor wellbeing is a single urgent task for the assigned coach, with correction and renewed alert',async()=>{
  const state=emptyState(),athlete=createClient(state,{name:'Спортсмен'});
  const coach=createClient(state,{name:'Тренер',role:'Тренер'});
  athlete.coachId=coach.id;
  const {previewTaskVisible,OWNER_COACH}=await import('../src/role-preview.js');
  const {completeTask}=await import('../src/core.js');
  const {taskCategory}=await import('../src/task-category.js');
  const id=await athleteWellbeingId(athlete.id,today);
  saveAthleteWellbeing(state,athlete.id,today,'poor',id,today);
  const task=state.tasks['task-'+id];
  assert.equal(task.coachId,coach.id);
  assert.equal(taskCategory(task),'athlete-wellbeing');
  assert.equal(task.sourceRecordId,id);
  assert.equal(task.due,today);
  assert(previewTaskVisible(task,{role:'coach',coachId:coach.id}));
  assert(!previewTaskVisible(task,{role:'coach',coachId:OWNER_COACH}));
  assert(!previewTaskVisible(task,{role:'accountant'}));
  assert(!previewTaskVisible(task,{role:'athlete',athleteId:athlete.id}));
  assert(previewTaskVisible(task,{role:'superadmin'}));
  completeTask(state,task.id);
  saveAthleteWellbeing(state,athlete.id,today,'poor',id,today);
  assert.equal(task.phase,'done');
  saveAthleteWellbeing(state,athlete.id,today,'good',id,today);
  saveAthleteWellbeing(state,athlete.id,today,'poor',id,today);
  assert.equal(task.phase,'todo');
  saveAthleteWellbeing(state,athlete.id,today,'normal',id,today);
  assert.equal(task.phase,'done');
  assert.equal(Object.keys(state.tasks).length,1);
  assert.equal(cloudData(state).tasks[task.id].phase,'done');
  validateState(state);
});


test('athlete payment notice respects the chosen lead time, excludes paid amounts and shows only own outstanding debt',()=>{
  const state=emptyState(),athlete=createClient(state,{name:'Тест оплаты'},'2026-12-01'),other=createClient(state,{name:'Другой атлет'},'2026-12-01');
  const service=saveService(state,{clientId:athlete.id,kind:'belgrade',block:'belgrade',startsOn:'2026-12-01',endsOn:null,day:25,rate:800000,currency:'RSD',reminder:true,place:null});
  saveService(state,{clientId:other.id,kind:'belgrade',block:'belgrade',startsOn:'2026-12-01',endsOn:null,day:20,rate:900000,currency:'RSD',reminder:true,place:null});
  assert.deepEqual(athletePaymentNotice(state,athlete.id,today,2),{debts:{},upcoming:[]});
  const before=athletePaymentNotice(state,athlete.id,today,3);
  assert.deepEqual(before.upcoming.map(item=>[item.due,item.remaining]),[['2026-12-25',800000]]);
  assert.deepEqual(before.debts,{});
  const onDate=athletePaymentNotice(state,athlete.id,'2026-12-25',0);
  assert.deepEqual(onDate.upcoming.map(item=>[item.due,item.remaining]),[['2026-12-25',800000]]);
  assert.deepEqual(athletePaymentNotice(state,athlete.id,'2026-12-26',0).debts,{RSD:800000});
  saveOperation(state,{kind:'payment',date:today,currency:'RSD',amount:300000,allocations:[{serviceId:service.id,month:'2026-12',part:300000,credit:300000}],payer:'',note:''});
  assert.equal(athletePaymentNotice(state,athlete.id,today,3).upcoming[0].remaining,500000);
  saveOperation(state,{kind:'payment',date:today,currency:'RSD',amount:500000,allocations:[{serviceId:service.id,month:'2026-12',part:500000,credit:500000}],payer:'',note:''});
  assert.deepEqual(athletePaymentNotice(state,athlete.id,today,3),{debts:{},upcoming:[]});
  assert.deepEqual(athletePaymentNotice(state,athlete.id,'2026-12-26',0),{debts:{},upcoming:[]});
});

test('athlete lead time is independent of the coach reminder flag, including 23 December',()=>{
  const state=emptyState(),athlete=createClient(state,{name:'Спортсмен'},'2026-12-01');
  const service=saveService(state,{clientId:athlete.id,kind:'belgrade',block:'belgrade',startsOn:'2026-12-01',endsOn:null,day:23,rate:800000,currency:'RSD',reminder:false,place:null});
  assert.deepEqual(athletePaymentNotice(state,athlete.id,today,0).upcoming,[]);
  assert.deepEqual(athletePaymentNotice(state,athlete.id,today,3).upcoming.map(item=>[item.due,item.remaining]),[['2026-12-23',800000]]);
  saveOperation(state,{kind:'payment',date:today,currency:'RSD',amount:800000,allocations:[{serviceId:service.id,month:'2026-12',part:800000,credit:800000}],payer:'',note:''});
  assert.deepEqual(athletePaymentNotice(state,athlete.id,today,3),{debts:{},upcoming:[]});
});
