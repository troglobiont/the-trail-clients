import {test} from 'node:test';
import assert from 'node:assert/strict';
import {addDays} from '../src/model-utils.js';
import {parseTrainingPeaksLoad,saveTrainingPeaksLoad,trainingPeaksLoad} from '../src/trainingpeaks-load.js';
import {createClient,emptyState,exportState,parseImport} from '../src/core.js';

const header='"WorkoutDay","Title","TimeTotalInHours","TSS","DistanceInMeters"';
test('Workout Summary imports actual TSS, preserves same-day workouts and ignores planned workouts',()=>{
  const start='2026-10-01',today=addDays(start,43);
  const rows=Array.from({length:44},(_,day)=>`"${addDays(start,day)}","Run, ""easy""",1,35,10000`);
  const data=parseTrainingPeaksLoad([header,...rows,`${today},Gym,1,10,0`,`${today},Planned,0,99,`].join('\r\n'),today);
  assert.equal(data.completed,45);
  assert.equal(data.days[today].tss,45);
  assert.deepEqual(trainingPeaksLoad(data,today),{atl:35+10/7,ctl:35+10/42,tsb:0,through:today,today:45,streak:44});
  const state=emptyState(),client=createClient(state,{name:'Спортсмен'},start);
  saveTrainingPeaksLoad(client,data);
  assert.deepEqual(parseImport(exportState(state)).clients[client.id].trainingPeaksLoad,data);
  assert.equal(trainingPeaksLoad(data,addDays(today,1)).today,null);
});

test('completed workouts lacking TSS are marked as gaps',()=>{
  const data=parseTrainingPeaksLoad([header,'2026-10-01,"A\nB",1,42,10000','2026-10-14,,1,,10000',
    '2026-10-15,"Run",1,70,10000'].join('\n'),'2026-10-15');
  assert.equal(data.days['2026-10-14'].missing,1);
  assert.equal(trainingPeaksLoad(data,'2026-10-15').streak,1);
  assert.equal(trainingPeaksLoad(data,'2026-10-15').atl,null);
});
