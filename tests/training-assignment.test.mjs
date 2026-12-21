import assert from 'node:assert/strict';
import test from 'node:test';
import {cloudData} from '../src/cloud-state.js';
import {createClient,emptyState} from '../src/core.js';
import {OWNER_COACH,previewRoute,previewTrainingVisible} from '../src/role-preview.js';
import {createStore} from '../src/store.js';
import {applyTrainingAssignment,compareTrainingSessions,parseTrainingAssignment,trainingAssignmentFor,visibleTrainingAssignment} from '../src/training-assignment.js';
import {combineAthleteWeek} from '../src/training-calendar-ui.js';

const monday='2026-11-23';
const source=(trainingPeaksId)=>({schemaVersion:1,trainingPeaksId,sources:{},entries:{},current:{},
  restrictions:{status:'unknown',text:null,day:null}});
const workout={id:'991',day:'2026-11-24',title:'Лёгкий бег',description:'Разминка\r\n\r\nЛёгкий бег.'};
const packet={format:'the-trail-athlete-training-week',schemaVersion:1,athleteId:'131',weekStart:monday,
  checkedAt:'2026-11-25T15:30:00Z',sessions:[workout,{id:'992',day:workout.day,title:'ОФП'}]};

function fixture(state){
  const coach=createClient(state,{name:'Проверка: тренер',role:'Тренер'});
  const rider=createClient(state,{name:'Проверка: спортсмен',coachId:coach.id,athlete:source('131')});
  const other=createClient(state,{name:'Проверка: другой спортсмен',athlete:source('132')});
  return {rider,coach,other};
}

test('personal weeks require a verified athlete, keep two workouts on one day and survive local restart',async()=>{
  let saved;
  const adapter={load:async()=>saved,save:async value=>{saved=value;}};
  const store=await createStore(adapter);
  const {rider,other}=await store.mutate(fixture);
  const parsed=parseTrainingAssignment(JSON.stringify(packet));
  assert.throws(()=>applyTrainingAssignment(store.state(),other.id,parsed),/другому спортсмену/);
  const cloudBefore=cloudData(store.state());
  assert.equal(await store.mutate(state=>applyTrainingAssignment(state,rider.id,parsed)),true);
  assert.deepEqual(cloudData(store.state()),cloudBefore);
  const reopened=(await createStore(adapter)).state();
  const week=trainingAssignmentFor(reopened,rider,monday);
  assert.deepEqual(week.sessions.map(x=>[x.id,x.description]),[['991','Разминка\n\nЛёгкий бег.'],['992','']]);
  assert.equal(trainingAssignmentFor(reopened,other,monday),null);
  assert.equal(trainingAssignmentFor(reopened,{...rider,mergedInto:other.id},monday),null);
});

test('reimport is idempotent, rejects stale changes and replaces the whole week without duplicates',()=>{
  const state=emptyState();
  const {rider}=fixture(state);
  assert(applyTrainingAssignment(state,rider.id,packet));
  assert.equal(applyTrainingAssignment(state,rider.id,packet),false);
  const changed={...packet,sessions:[{...workout,description:'Обновлено'}]};
  assert.throws(()=>applyTrainingAssignment(state,rider.id,changed),/более позднее/);
  assert.equal(trainingAssignmentFor(state,rider,monday).sessions.length,2);
  assert(applyTrainingAssignment(state,rider.id,{...changed,checkedAt:'2026-11-25T16:30:00Z'}));
  assert.deepEqual(trainingAssignmentFor(state,rider,monday).sessions.map(x=>x.description),['Обновлено']);
  assert.throws(()=>parseTrainingAssignment(JSON.stringify({...packet,sessions:[workout,workout]})),/уникальным/);
  assert.throws(()=>parseTrainingAssignment(JSON.stringify({...packet,sessions:[{...workout,day:'2026-11-30'}]})),/границы недели/);
});

test('the personal workout route respects owner, assigned coach and athlete preview scope',()=>{
  const state=emptyState();
  const {rider,coach,other}=fixture(state);
  const athlete={role:'athlete',athleteId:rider.id};
  assert(previewTrainingVisible(state,rider,athlete));
  assert(!previewTrainingVisible(state,other,athlete));
  assert(previewTrainingVisible(state,rider,{role:'coach',coachId:coach.id}));
  assert(!previewTrainingVisible(state,rider,{role:'coach',coachId:OWNER_COACH}));
  assert(previewTrainingVisible(state,rider,{role:'superadmin'}));
  assert(!previewTrainingVisible(state,rider,{role:'accountant'}));
  assert.equal(previewRoute('#calendar',athlete),'#calendar');
  assert.equal(previewRoute('#client/'+other.id+'/training-plan',athlete),'#profile');
});

test('external sessions keep their type and the report follows Sunday meetings',()=>{
  const report={id:'993',day:'2026-11-29',title:'Weekly report',description:'Как прошла неделя?',kind:'weekly-report'};
  const external={...workout,kind:'external',description:''};
  const sunday={...workout,id:'994',day:report.day};
  const week=parseTrainingAssignment(JSON.stringify({...packet,sessions:[report,external,sunday]}));
  assert.deepEqual(week.sessions.map(x=>[x.id,x.kind]),[['991','external'],['994',undefined],['993','weekly-report']]);
  const gym={id:'calendar:gym',day:report.day,kind:'gym'};
  assert.deepEqual([...week.sessions,gym].sort(compareTrainingSessions).map(x=>x.id),['991','994','calendar:gym','993']);
  assert.throws(()=>parseTrainingAssignment(JSON.stringify({...packet,sessions:[{...report,day:workout.day}]})),/конце недели/u);
});

test('exercise cards stay with the selected workout through import and calendar matching',()=>{
  const exerciseGuides=['kickstand-rdl','step','seated-calf-raise','farmer-carry','deadbug'];
  const session={...workout,exerciseGuides,calendarEventId:'meeting-991'};
  const parsed=parseTrainingAssignment(JSON.stringify({...packet,sessions:[session,packet.sessions[1]]}));
  assert.deepEqual(parsed.sessions[0].exerciseGuides,exerciseGuides);
  assert.equal(parsed.sessions[1].exerciseGuides,undefined);
  const meeting={id:'calendar:meeting-991',calendarEventId:'meeting-991',day:workout.day,kind:'gym'};
  const merged=combineAthleteWeek(parsed.sessions,[meeting]);
  assert.deepEqual(merged.find(x=>x.id===meeting.id).exerciseGuides,exerciseGuides);
  for(const invalid of [['../unapproved'],['step','step'],['constructor']]){
    assert.throws(()=>parseTrainingAssignment(JSON.stringify({...packet,sessions:[{...session,exerciseGuides:invalid}]})),/фотокарточки/);
  }
});


test('rich TrainingPeaks import keeps Saturday reports, goals, event IDs, exact Builder values and hides cards from athletes',()=>{
  const details={cardType:'workout',visibility:'published',sport:'Run',duration:'0:37:00',startTime:null,
    preActivityComments:'Снизить нагрузку. https://thetrail.space/example',descriptionLinks:[],commentLinks:[{label:'THE.TRAIL',url:'https://thetrail.space/example'}],
    planned:[{name:'Distance',value:'6.39',unit:'km'}],builder:[{name:'Active',prescription:'2 min @ 04:21-04:23 min/km',zone:'Zone 5c',details:''}],details:[]};
  const rich={...packet,schemaVersion:2,sessions:[{...workout,trainingPeaks:details},
    {...workout,id:'992',trainingPeaks:{...details,visibility:'hidden'}},
    {id:'993',day:'2026-11-28',title:'Weekly report',description:'Отчёт',kind:'weekly-report',trainingPeaks:{...details,sport:'Custom',duration:null,builder:[]}},
    {id:'note-5',day:'2026-11-23',title:'Цель недели',description:'Старт',kind:'external',trainingPeaks:{...details,cardType:'note',sport:null,duration:null,builder:[]}},
    {id:'event-6',day:'2026-11-29',title:'5K',description:'Цель <22 минут',kind:'external',trainingPeaks:{...details,cardType:'event',builder:[]}}]};
  const week=parseTrainingAssignment(JSON.stringify(rich));
  assert.deepEqual(week.sessions.find(item=>item.id==='991').trainingPeaks,details);
  assert.deepEqual(visibleTrainingAssignment(week).sessions.map(item=>item.id),['note-5','991','993','event-6']);
  assert.equal(week.sessions.length,5);
  const state=emptyState(),{rider}=fixture(state);
  assert.equal(applyTrainingAssignment(state,rider.id,week),true);
  assert.throws(()=>applyTrainingAssignment(state,rider.id,{...packet,checkedAt:'2026-11-26T15:30:00Z'}),/старым форматом/u);
  assert.throws(()=>parseTrainingAssignment(JSON.stringify({...rich,sessions:[{...workout,trainingPeaks:{...details,visibility:'unknown'}}]})),/видимость/u);
  assert.throws(()=>parseTrainingAssignment(JSON.stringify({...rich,sessions:[{...workout,trainingPeaks:{...details,builder:[{name:'Active'}]}}]})),/исходные данные/u);
});
