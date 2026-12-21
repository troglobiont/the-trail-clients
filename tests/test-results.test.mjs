import test from 'node:test';
import assert from 'node:assert/strict';
import {createClient,emptyState,saveJournalEntry,validateState} from '../src/core.js';
import {currentTestThreshold,normalizedTestRefs,thresholdTestRecords,validTestResult} from '../src/test-results.js';

test('the recorded test outcome stays separate from the accepted current threshold and missing tests stay numeric-free',()=>{
  const state=emptyState(),client=createClient(state,{name:'Тестовый спортсмен',training:{lthr:175,status:'working'}});
  const record=saveJournalEntry(state,client.id,{day:'2026-11-10',title:'30 минут',text:'Исходная запись'});
  record.testResult={schemaVersion:1,type:'threshold-30m',status:'candidate',value:181};
  assert(validTestResult(record.testResult));
  assert.equal(currentTestThreshold(client).value,175);
  const missing=saveJournalEntry(state,client.id,{day:'2026-11-11',title:'30 минут',text:'Запись отсутствует'});
  missing.testResult={schemaVersion:1,type:'threshold-30m',status:'missing'};
  assert(validTestResult(missing.testResult));
  assert(!validTestResult({...missing.testResult,value:175}));
  assert.deepEqual(thresholdTestRecords(state,client.id).map(r=>r.id),[missing.id,record.id]);
  assert.equal(record.text,'Исходная запись');
  validateState(state);
  assert.deepEqual([...normalizedTestRefs([{day:'2026-11-10',athleteRefs:['test','old','decision']}],{athlete:{entries:{test:{kind:'test',day:'2026-11-10'},old:{kind:'test',day:'2026-01-01'},decision:{kind:'decision',day:'2026-11-10'}}}})],['test']);
});
