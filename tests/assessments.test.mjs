import assert from 'node:assert/strict';
import test from 'node:test';
import {createClient,createTask,emptyState,saveJournalEntry,validateState} from '../src/core.js';
import {assessmentCounts,assessmentRoster,assignAssessments,confirmedAssessments,saveAssessment} from '../src/assessments.js';

const testId='test-4-4',title='Пороговый тест 30 мин',day='2026-11-10';
test('assignments are idempotent and only confirmed results enter the athlete history',()=>{
  const state=emptyState(),a=createClient(state,{name:'Тестовая Анна'},day),b=createClient(state,{name:'Тестовый Борис'},day);
  assert.equal(assignAssessments(state,{clientIds:[a.id,b.id,a.id],testId,title,day},saveJournalEntry,createTask),2);
  assert.equal(assignAssessments(state,{clientIds:[a.id,b.id],testId,title,day},saveJournalEntry,createTask),0);
  assert.equal(Object.values(state.tasks).length,2);assert.ok(Object.values(state.tasks).every(t=>t.sharedWithAthlete&&t.kind==='assessment-assignment'));
  const first=Object.values(state.records).find(r=>r.clientId===a.id),second=Object.values(state.records).find(r=>r.clientId===b.id);
  saveAssessment(state,{recordId:first.id,clientId:a.id,testId,title,day,status:'confirmed',label:'ЧСС',value:'176.5',unit:'уд/мин',workingValue:'177'},saveJournalEntry);
  saveAssessment(state,{recordId:second.id,clientId:b.id,testId,title,day,status:'incomplete',label:'Средняя ЧСС',value:'166',unit:'уд/мин'},saveJournalEntry);
  assert.equal(confirmedAssessments(state,a.id).length,1);assert.equal(confirmedAssessments(state,b.id).length,0);
  assert.deepEqual(assessmentCounts(assessmentRoster(state,testId)),{total:2,confirmed:1,review:0,incomplete:1,assigned:0,none:0});
  assert.equal(assignAssessments(state,{clientIds:[a.id],testId,title,day:'2026-12-28'},saveJournalEntry,createTask),1);
  assert.equal(confirmedAssessments(state,a.id).length,1);assert.equal(assessmentCounts(assessmentRoster(state,testId)).assigned,1);validateState(state);
});
test('cannot confirm a test without result or change another athlete record',()=>{
  const state=emptyState(),a=createClient(state,{name:'Тестовая Анна'},day),b=createClient(state,{name:'Тестовый Борис'},day);
  assert.throws(()=>saveAssessment(state,{clientId:a.id,testId,title,day,status:'confirmed'},saveJournalEntry),/результат/u);
  const attempt=saveAssessment(state,{clientId:a.id,testId,title,day,status:'review',label:'ЧСС',value:'175',unit:'уд/мин'},saveJournalEntry);
  assert.throws(()=>saveAssessment(state,{recordId:attempt.id,clientId:b.id,testId,title,day,status:'confirmed',label:'ЧСС',value:'175'},saveJournalEntry));
  assert.equal(confirmedAssessments(state,a.id).length,0);validateState(state);
});
