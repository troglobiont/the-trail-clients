import test from 'node:test';
import assert from 'node:assert/strict';
import {athleteDayContents,athleteWellbeing,athleteWellbeingId,nextAthleteRace,saveAthleteWellbeing} from '../src/athlete-today.js';
import {createClient,emptyState,validateState} from '../src/core.js';
import {cloudData} from '../src/cloud-state.js';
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
