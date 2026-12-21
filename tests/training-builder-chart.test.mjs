import test from 'node:test';
import assert from 'node:assert/strict';
import {builderChartData} from '../src/training-builder-chart.js';
const step=(name,prescription)=>({name,prescription,zone:'',details:''});

test('pace Builder preserves repeat order, uses actual durations and higher bars for faster pace',()=>{
  const source=[step('Warm up','15 min @ 05:39-06:33 min/km'),...Array.from({length:3},()=>[
    step('Active','2 min @ 04:21-04:23 min/km'),step('Recovery','2 min @ 05:55-06:54 min/km')]).flat(),
    step('Cool down','10 min @ 05:55-06:54 min/km')];
  const chart=builderChartData(source);
  assert.equal(chart.lengthBasis,'time');assert.equal(chart.targetBasis,'min/km');
  assert.deepEqual(chart.steps.map(s=>s.weight),[900,120,120,120,120,120,120,600]);
  assert.equal(chart.steps[1].height,100);assert(chart.steps[1].height>chart.steps[2].height);
  assert.deepEqual(chart.steps.map(s=>s.prescription),source.map(s=>s.prescription));
});

test('distance and compatible numeric targets scale, mixed units show ordered equal widths and heights',()=>{
  const chart=builderChartData([step('Active','1 km @ 150-160 bpm'),step('Recovery','500 m @ 110-120 bpm')]);
  assert.equal(chart.lengthBasis,'distance');assert.equal(chart.targetBasis,'bpm');
  assert.deepEqual(chart.steps.map(s=>s.weight),[1000,500]);assert(chart.steps[0].height>chart.steps[1].height);
  const mixed=builderChartData([step('Active','2 min @ 4:20-4:24 min/km'),step('Other','500 m @ 90% LTHR')]);
  assert.equal(mixed.lengthBasis,null);assert.equal(mixed.targetBasis,null);
  assert.deepEqual(mixed.steps.map(s=>[s.weight,s.height]),[[1,60],[1,60]]);
});
