import test from 'node:test';
import assert from 'node:assert/strict';
import {beginCloudSync,prepareCloudWrite,trackCloudChanges} from '../src/cloud-state.js';
import {clone,emptyState,validateState} from '../src/core.js';
import {extraWeekSlots,inspectWeekSlot,reserveWeekBooking,saveExtraWeekSlot,saveWeeklyTemplate,settleWeekBooking,suggestWeeklySlots,
  templateSlotsOverlap,weekBooking,weeklyTemplate} from '../src/schedule-template.js';

const group={id:'saturday',kind:'group',weekday:5,time:'10:00',minutes:90,location:'Калемегдан',coachId:'owner'};
const personal={id:'usual',kind:'outside',weekday:1,time:'17:30',minutes:60,location:'Калемегдан',coachId:'owner',clientId:'runner'};
const event=(id,day,time,end,location,kind)=>({id,kind,location,start:day+'T'+time+':00+01:00',end:day+'T'+end+':00+01:00'});

test('repeated slots seed a normal week at Belgrade hours, independent of a one-off venue switch',()=>{
  const entries=[
    ...['2026-11-24','2026-12-01'].map(day=>({kind:'outside',coachId:'owner',clientId:'runner',
      event:event(day,day,'17:30','18:30','Калемегдан')})),
    {kind:'gym',coachId:'owner',clientId:'runner',event:event('weather','2026-12-08','17:30','18:30','Зал · Mega Gym')},
    {kind:'gym',coachId:'owner',clientId:'one-off',event:event('once','2026-12-08','18:30','19:30','Зал · Mega Gym')},
    ...['2026-12-05','2026-12-12'].map(day=>({kind:'group',coachId:'owner',event:event(day,day,'10:00','11:30','Калемегдан','group')})),
    {kind:'group',coachId:'owner',event:{...event('cancelled','2026-11-28','10:00','11:30','Калемегдан','group'),cancelled:true}}
  ];
  const slots=suggestWeeklySlots(entries);
  assert.deepEqual(slots.map(({kind,weekday,time,minutes,location})=>({kind,weekday,time,minutes,location})),
    [personal,group].map(({kind,weekday,time,minutes,location})=>({kind,weekday,time,minutes,location})));
});

test('an alternative from a past week resolves a clash between ordinary personal slots',()=>{
  const entries=[
    ['mate','2026-12-02','15:30','16:30'], ['mate','2026-12-09','17:00','18:00'],
    ['runner','2026-11-18','16:30','17:30'], ['runner','2026-12-02','16:30','17:30']
  ].map(([clientId,day,time,end])=>({kind:'gym',coachId:'owner',clientId,event:event(clientId+day,day,time,end,'Mega Gym')}));
  const slots=suggestWeeklySlots(entries);
  assert.equal(slots.find(slot=>slot.clientId==='mate').time,'15:30');
  assert.equal(templateSlotsOverlap(...slots),false);
});

test('existing events and coach overlaps are distinguished without changing the event',()=>{
  const scheduled=event('already','2026-12-19','10:00','11:30','Калемегдан','group');
  assert.equal(inspectWeekSlot(group,'2026-12-19',[{event:scheduled,coachId:'other'}]).existing.id,'already');
  assert.equal(inspectWeekSlot({...group,time:'10:30',location:'Шумице'},'2026-12-19',
    [{event:scheduled,coachId:'owner'}]).conflict.id,'already');
  assert.equal(inspectWeekSlot({...group,time:'11:30',location:'Шумице'},'2026-12-19',
    [{event:scheduled,coachId:'owner'}]).conflict,undefined);
});

test('template and confirmed bookings use ordinary cloud records and keep a stable booking ID',()=>{
  const state=emptyState();
  beginCloudSync(state,'f1f00fa0-0000-4000-8000-f00f00000000');
  state.cloudSync.revision=1;
  const before=clone(state);
  const template=saveWeeklyTemplate(state,[group,personal],undefined);
  assert.throws(()=>saveWeeklyTemplate(state,[],undefined),/уже изменился/);
  assert.equal(weeklyTemplate(state).revision,template.revision);
  const first=reserveWeekBooking(state,'2026-12-14',group);
  assert.equal(reserveWeekBooking(state,'2026-12-14',{...group,time:'09:00'}),first);
  assert.equal(first.slot.time,'10:00');
  settleWeekBooking(state,'2026-12-14',group,'calendar-event');
  assert.equal(weekBooking(state,'2026-12-14',group.id).eventId,'calendar-event');
  assert.notEqual(reserveWeekBooking(state,'2026-12-21',group).id,first.id);
  trackCloudChanges(before,validateState(state));
  assert.equal(prepareCloudWrite(state).changes.events[template.id].slots.length,2);
});

test('extra slots survive reload for the chosen week without changing the template or reserving a booking',()=>{
  const state=emptyState();
  saveWeeklyTemplate(state,[group],undefined);
  saveExtraWeekSlot(state,'2026-12-14',personal);
  const edited={...personal,time:'18:00'};
  saveExtraWeekSlot(state,'2026-12-14',edited);
  const restored=validateState(clone(state));
  assert.deepEqual(extraWeekSlots(restored,'2026-12-14'),[edited]);
  assert.deepEqual(extraWeekSlots(restored,'2026-12-21'),[]);
  assert.deepEqual(weeklyTemplate(restored).slots,[group]);
  assert.equal(weekBooking(restored,'2026-12-14',personal.id),undefined);
  reserveWeekBooking(restored,'2026-12-14',edited);
  assert.throws(()=>saveExtraWeekSlot(restored,'2026-12-14',personal),/уже отправлена/);
});
