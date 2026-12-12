import test from 'node:test';
import assert from 'node:assert/strict';
import {createClient,emptyState,mergeState,validateState} from '../src/core.js';
import {accounting,clientAccountHistory,saveService} from '../src/accounting.js';
import {GROUP_REPORT,attendanceSummary,groupAttendanceSuggestions,groupCancellations,groupCompletion,groupEventReference,groupStaffing,saveAttendancePreferences,saveGroupCancellation,saveGroupCompletion,submitCoachCash,reviewCoachCash,coachCash,updateGroupStaffing} from '../src/coach-accounting.js';
import {saveTrainingVenue} from '../src/training-venues.js';
import {groupCoach,OWNER_COACH} from '../src/role-preview.js';
import {athleteScheduleEntries} from '../src/calendar-ui.js';
import {saveTeamEntry,saveTeamGroupRate,saveTeamProfile,saveTeamVisibility,teamEntries,teamMonthFinance,teamSummary} from '../src/team.js';
import {beginCloudSync,cloudData,prepareCloudWrite,receiveCloudData,trackCloudChanges} from '../src/cloud-state.js';

const day='2026-11-24';
const now=new Date(day+'T18:00:00Z');
const later=new Date(day+'T19:00:00Z');
const group={id:'instance-a',url:'https://calendar.google.com/calendar/event?eid=instance-calendar-a',
  kind:'group',start:day+'T16:00:00+01:00',end:day+'T17:15:00+01:00',location:'Парк'};
const admin={role:'superadmin'};
function fixture(){
  const state=emptyState();
  const trainer=createClient(state,{name:'Тестов Алексей',role:'Тренер'},day);
  const other=createClient(state,{name:'Тестов Олег',role:'Тренер'},day);
  const client=createClient(state,{name:'Тестовый спортсмен'},day);
  const service=saveService(state,{clientId:client.id,kind:'belgrade',block:'belgrade',startsOn:day,endsOn:null,day:24,
    rate:800000,currency:'RSD',reminder:true,place:null});
  const coach={role:'coach',coachId:trainer.id};
  return {state,trainer,other,client,service,coach};
}
const cash=service=>({serviceId:service.id,date:day,period:'2026-11',currency:'RSD',amount:800000,note:'Получено на тренировке'});

test('club costs distinguish work, cash payouts and possible payroll overlaps',()=>{
  const {state,trainer,other}=fixture();
  saveGroupCompletion(state,'group-instance',group,trainer.id,admin,false,now);
  saveTeamEntry(state,trainer.id,{kind:'work',day,minutes:30,amount:100000,currency:'RSD'});
  const payout=saveTeamEntry(state,trainer.id,{kind:'payout',day,amount:300000,currency:'RSD'});
  const expense=saveTeamEntry(state,other.id,{kind:'expense',day,amount:12000,currency:'RSD'});
  const finance=teamMonthFinance(state,'2026-11',[{date:'',row:{name:'Алексей',values:{RSD:1200000}}}]);
  assert.deepEqual(finance.trainers.map(({groups,minutes,accrued})=>({groups,minutes,accrued})),
    [{groups:1,minutes:105,accrued:{RSD:300000}}]);
  assert.deepEqual(finance.cash.map(record=>record.teamEntry.id),[expense.id]);
  assert.deepEqual(finance.review.map(record=>record.teamEntry.id),[payout.id]);
  assert.equal(teamMonthFinance(state,'2026-11',[]).cash.length,2);
});

test('one group session earns one accrual, and only an admin can correct completed attribution',()=>{
  const {state,trainer,other,coach}=fixture();
  const id='group-instance';
  assert.equal(groupEventReference(group),'instance-calendar-a');
  assert.throws(()=>saveGroupCompletion(state,id,group,other.id,coach,false,now),/суперадмин/u);
  assert.throws(()=>saveGroupCompletion(state,id,group,trainer.id,coach,false,new Date(group.start)),/после занятия/u);
  const entry=saveGroupCompletion(state,id,group,trainer.id,coach,false,now);
  saveTeamGroupRate(state,trainer.id,250000);
  assert.equal(saveGroupCompletion(state,id,group,trainer.id,coach,false,later),entry);
  assert.deepEqual(teamSummary(state,trainer.id,'2026-11').currencies.RSD,{accrued:200000,paid:0,expenses:0,balance:200000});
  assert.equal(teamEntries(state,trainer.id,'2026-11')[0].minutes,75);
  assert.throws(()=>saveGroupCompletion(state,id,group,trainer.id,coach,true,later),/суперадмин/u);
  saveTeamGroupRate(state,other.id,300000);
  saveGroupCompletion(state,id,group,other.id,admin,false,later);
  assert.equal(teamEntries(state,trainer.id).length,0);
  assert.equal(teamEntries(state,other.id)[0].amount,300000);
  saveGroupCompletion(state,id,group,other.id,admin,true,later);
  assert.equal(teamEntries(state,other.id).length,0);
  assert.equal(Object.keys(accounting(state).operations).length,0);
  validateState(state);
});

test('cash is pending outside client history until admin approval and can be returned, corrected and retried',()=>{
  const {state,trainer,other,client,service,coach}=fixture();
  const draft=cash(service);
  const pending=submitCoachCash(state,'coach-cash-1',draft,coach,now);
  assert.equal(submitCoachCash(state,pending.id,draft,coach,later),pending);
  assert.deepEqual(coachCash(state,other.id),[]);
  assert.deepEqual(clientAccountHistory(state,client.id),[]);
  assert.throws(()=>reviewCoachCash(state,pending.id,pending.updatedAt,'approved',draft,coach,later),/суперадмин/u);
  const returned=reviewCoachCash(state,pending.id,pending.updatedAt,'returned',{reason:'Уточни валюту'},admin,later);
  assert.equal(returned.status,'returned');
  assert.deepEqual(clientAccountHistory(state,client.id),[]);
  assert.throws(()=>submitCoachCash(state,pending.id,{...draft,expectedUpdatedAt:returned.updatedAt},{role:'coach',coachId:other.id},later),/получивший/u);
  const resubmitted=submitCoachCash(state,pending.id,{...draft,expectedUpdatedAt:returned.updatedAt},coach,new Date(day+'T19:10:00Z'));
  assert.throws(()=>reviewCoachCash(state,pending.id,pending.updatedAt,'approved',draft,admin,later),/изменилась/u);
  assert.throws(()=>reviewCoachCash(state,pending.id,resubmitted.updatedAt,'approved',{...draft,currency:'EUR',amount:8000},admin,later),/зачёт/u);
  const approved=reviewCoachCash(state,pending.id,resubmitted.updatedAt,'approved',
    {...draft,currency:'EUR',amount:8000,credit:800000,note:'x'.repeat(900)},admin,new Date(day+'T20:00:00Z'));
  assert.equal(reviewCoachCash(state,pending.id,resubmitted.updatedAt,'approved',draft,admin,later),approved);
  assert.equal(approved.clientId,trainer.id);
  assert.deepEqual(approved.history.map(e=>e.action),['submitted','returned','resubmitted','approved']);
  assert.equal(clientAccountHistory(state,client.id).length,1);
  assert.equal(accounting(state).operations[approved.operationId].allocations[0].credit,800000);
  assert.equal(accounting(state).operations[approved.operationId].currency,'EUR');
  validateState(state);
});

test('approval syncs with the receipt and survives merging an older pending backup',()=>{
  const {state,service,coach}=fixture();
  const pending=submitCoachCash(state,'coach-cash-2',cash(service),coach,now);
  beginCloudSync(state,'10000000-0000-4000-8000-000000000001');
  receiveCloudData(state,{revision:1,data:cloudData(state)});
  const backup=structuredClone(state);
  reviewCoachCash(state,pending.id,pending.updatedAt,'approved',cash(service),admin,later);
  trackCloudChanges(backup,state);
  const write=prepareCloudWrite(state);
  assert.equal(write.changes.events[pending.id].status,'approved');
  assert.ok(write.changes.operations['payment-'+pending.id]);
  assert.equal(coachCash(mergeState(backup,state))[0].status,'approved');
  assert.equal(coachCash(mergeState(state,backup))[0].status,'approved');
});

test('calendar attribution uses a unique name and prefers an exact full name',()=>{
  const {state,trainer}=fixture();
  assert.equal(groupCoach({coachName:'Алексей'},state),trainer.id);
  createClient(state,{name:'Другой Алексей',role:'Тренер'},day);
  const anotherSergei=createClient(state,{name:'Другой Сергей',role:'Тренер'},day);
  assert.equal(groupCoach({coachName:'Алексей'},state),null);
  assert.equal(groupCoach({coachName:'Сергей'},state),null);
  assert.equal(groupCoach({coachName:'Алексей Тестов'},state),trainer.id);
  assert.equal(groupCoach({coachName:'Сергей Шелковой'},state),OWNER_COACH);
  assert.equal(groupCoach({coachName:'Другой Сергей'},state),anotherSergei.id);
});

test('group reports retain dates without inventing duration or affecting the live balance',()=>{
  const {state,trainer,coach}=fixture();
  const calendarRef=groupEventReference(group);
  const live=saveGroupCompletion(state,'calendar-group',group,trainer.id,coach,false,now);
  const linked={...live,id:'report-linked',type:GROUP_REPORT,source:'Архивный отчёт'};
  const dated={...linked,id:'report-dated',calendarRef:null,minutes:null};
  state.events.push(linked,dated);
  validateState(state);
  assert.equal(groupCompletion(state,live.id,calendarRef),linked);
  assert.equal(teamEntries(state,trainer.id).length,2);
  assert.deepEqual(teamSummary(state,trainer.id,'2026-11').currencies,{});
  assert.equal(teamSummary(state,trainer.id,'2026-11').minutes,75);
  assert.equal(saveGroupCompletion(state,live.id,group,trainer.id,coach,false,later),linked);
  linked.payConfirmed=true;
  assert.deepEqual(teamSummary(state,trainer.id,'2026-11').currencies.RSD,
    {accrued:200000,paid:0,expenses:0,balance:200000});
  assert.equal(teamMonthFinance(state,'2026-11',[]).trainers[0].accrued.RSD,200000);
  dated.payConfirmed=true;
  assert.throws(()=>validateState(state),/Некорректная отметка/);
  delete dated.payConfirmed;
  saveGroupCompletion(state,live.id,group,trainer.id,admin,true,later);
  assert.equal(teamEntries(state,trainer.id).length,1);
  assert.deepEqual(teamSummary(state,trainer.id,'2026-11').currencies,{});
  validateState(state);
});

test('history distinguishes club events and personal visits from group reports and shows recorded attendance',()=>{
  const {state,trainer,client,coach}=fixture();
  const live=saveGroupCompletion(state,'calendar-group',group,trainer.id,coach,false,now,{count:null,participantIds:[client.id]});
  const report={...live,type:GROUP_REPORT,calendarRef:null,source:'Архивный отчёт',minutes:null};
  delete report.attendance;
  state.events.push({...report,id:'personal-report',reportKind:'personal'},{...report,id:'club-report',reportKind:'club-event'});
  validateState(state);
  const history=teamEntries(state,trainer.id,'2026-11');
  assert.equal(history.filter(entry=>entry.group).length,1);
  assert.equal(history.filter(entry=>entry.historical).length,2);
  assert.equal(groupCompletion(state,'personal-report'),undefined);
  assert.equal(teamMonthFinance(state,'2026-11',[]).trainers[0].groups,1);
  assert.equal(teamSummary(state,trainer.id,'2026-11').currencies.RSD.accrued,live.amount);
  assert.deepEqual(attendanceSummary(),{count:null,named:0});
  assert.deepEqual(attendanceSummary({count:0,participantIds:[]}),{count:0,named:0});
  assert.deepEqual(attendanceSummary(live.attendance),{count:1,named:1});
  assert.deepEqual(attendanceSummary({...live.attendance,count:6}),{count:6,named:1});
});

test('trial participants can be recorded with an unknown total and cannot exceed a recorded total',()=>{
  const {state,trainer,coach,client}=fixture();
  const attendance={count:null,trialCount:1,participantIds:[client.id]};
  const recorded=saveGroupCompletion(state,'trial-group',group,trainer.id,coach,false,now,attendance);
  assert.equal(recorded.attendance.trialCount,1);
  assert.equal(recorded.attendance.count,null);
  assert.throws(()=>saveGroupCompletion(state,recorded.id,group,trainer.id,coach,false,later,
    {...attendance,count:1,trialCount:2}),/Проверь участников/u);
  assert.equal(teamEntries(state,trainer.id)[0].attendance.trialCount,1);
  assert.equal(teamMonthFinance(state,'2026-11',[]).trainers[0].groups,1);
  validateState(state);
});

test('trial names are stored in attendance without adding client records',()=>{
  const {state,trainer,coach,client}=fixture();
  const clients=Object.keys(state.clients);
  const attendance={count:null,trialCount:3,trialNames:['Вася','Петя'],participantIds:[client.id]};
  const saved=saveGroupCompletion(state,'trial-names',group,trainer.id,coach,false,now,attendance);
  assert.deepEqual(teamEntries(state,trainer.id)[0].attendance.trialNames,['Вася','Петя']);
  assert.deepEqual(Object.keys(state.clients),clients);
  assert.deepEqual(attendanceSummary(saved.attendance),{count:null,named:1});
  assert.throws(()=>saveGroupCompletion(state,saved.id,group,trainer.id,coach,false,later,
    {...attendance,trialCount:1}),/Проверь участников/u);
  validateState(state);
  const {trialNames,...countOnly}=attendance;
  const updated=saveGroupCompletion(state,saved.id,group,trainer.id,coach,false,later,countOnly);
  assert.equal(updated.attendance.trialNames,undefined);
  assert.equal(updated.attendance.trialCount,3);
});

test('administrator drafts take effect in the schedule and requests still require approval',()=>{
  const {state,trainer,other,client}=fixture();
  client.coachId=trainer.id;
  const occurrence={...group,coachName:'Алексей'};
  const before=new Date(day+'T14:00:00Z');
  const coach={role:'coach',coachId:other.id};
  const edit=(event,values,context,at=before)=>updateGroupStaffing(state,'staffing-1',event,values,context,at);
  const draft=edit(occurrence,{action:'draft',revision:0,coachId:other.id},admin);
  assert.equal(groupCoach(occurrence,state),other.id);
  const request=edit(occurrence,{action:'request',revision:draft.revision,coachId:other.id},coach);
  assert.equal(request.requests[other.id].coachId,other.id);
  assert.equal(groupCoach(occurrence,state),other.id);
  const decision={action:'approve',revision:request.revision,coachId:other.id,requesterId:other.id};
  assert.throws(()=>edit(occurrence,decision,coach),/только суперадмин/u);
  assert.throws(()=>edit(occurrence,{...decision,revision:draft.revision},admin),/изменилось/u);
  const approved=edit(occurrence,decision,admin);
  const moved={...occurrence,id:'updated-calendar-id',start:day+'T16:30:00+01:00'};
  assert.equal(groupStaffing(state,moved),approved);
  assert.equal(groupCoach(moved,state),other.id);
  assert.equal(athleteScheduleEntries(state,client.id,[moved]).length,1);
  assert.equal(teamEntries(state,other.id).length,0);
  assert.throws(()=>edit(moved,{action:'draft',revision:approved.revision,coachId:trainer.id},admin,now),/началась/u);
  saveGroupCompletion(state,'recorded-occurrence',moved,other.id,coach,false,now);
  assert.equal(teamEntries(state,other.id).length,1);
  validateState(state);
  const imported=emptyState();
  beginCloudSync(imported,'10000000-0000-4000-8000-000000000001');
  receiveCloudData(imported,{revision:1,data:cloudData(state)});
  assert.equal(groupCoach(moved,imported),other.id);
});

test('group cancellations preserve the note and can be retried without duplicating the event',()=>{
  const {state,trainer,coach}=fixture();
  const before=new Date(day+'T14:00:00Z');
  const edit={action:'draft',revision:0,coachId:trainer.id};
  updateGroupStaffing(state,'staffing-1',group,edit,admin,before);
  assert.throws(()=>saveGroupCancellation(state,'staffing-1',group,'Дождь',coach,before),/суперадмин/u);
  const cancelled=saveGroupCancellation(state,'staffing-1',group,' Дождь ',admin,before);
  assert.equal(saveGroupCancellation(state,'staffing-1',group,'Дождь',admin,before),cancelled);
  assert.deepEqual(groupCancellations(state,day,day),[{day,start:group.start,location:group.location,comment:'Дождь'}]);
  assert.throws(()=>updateGroupStaffing(state,'staffing-1',group,{...edit,revision:cancelled.revision},admin,before),/отменена/u);
  validateState(state);
});

test('invited coaches keep their team history and calendar identity but cannot receive a new group assignment',()=>{
  const {state,trainer,coach}=fixture();
  const event={...group,coachName:'Алексей'};
  const before=new Date(day+'T14:00:00Z');
  saveGroupCompletion(state,'group-old',event,trainer.id,coach,false,now);
  saveTeamVisibility(state,trainer.id,false);
  saveTeamGroupRate(state,trainer.id,250000);
  saveTeamProfile(state,trainer.id,{participation:'guest',specialty:'  ОФП и пилатес  '});
  assert.equal(trainer.teamAdmin.specialty,'ОФП и пилатес');
  assert.equal(trainer.teamAdmin.visible,false);
  assert.equal(trainer.teamAdmin.groupRate,250000);
  assert.equal(teamEntries(state,trainer.id).length,1);
  assert.equal(groupCoach(event,state),trainer.id);
  assert.throws(()=>updateGroupStaffing(state,'staffing-2',event,{action:'draft',revision:0,coachId:trainer.id},admin,before),/Выбери тренера/u);
  saveTeamProfile(state,trainer.id,{participation:'regular',specialty:''});
  assert.equal(trainer.teamAdmin.specialty,undefined);
  assert.equal(updateGroupStaffing(state,'staffing-2',event,{action:'draft',revision:0,coachId:trainer.id},admin,before).draftCoachId,trainer.id);
  validateState(state);
});

test('group attendance stays optional, is by client ID and suggests from past time and venue',()=>{
  const {state,trainer,other,client,coach}=fixture();
  const alternate=createClient(state,{name:'Кристина Пример'},day);
  const sameVenue={...group,id:'same-venue',url:'',start:day+'T07:00:00+01:00',end:day+'T08:00:00+01:00'};
  const target={...group,id:'new-group',url:'',start:'2026-11-25T16:00:00+01:00',end:'2026-11-25T17:15:00+01:00'};
  const performed=saveGroupCompletion(state,'group-attendance',group,trainer.id,coach,false,now,{count:2,participantIds:[client.id]});
  saveGroupCompletion(state,'same-venue',sameVenue,other.id,admin,false,now,{count:null,participantIds:[alternate.id]});
  assert.deepEqual(groupAttendanceSuggestions(state,target).map(c=>c.id),[client.id]);
  assert.equal(performed.attendance.count,2);
  assert.throws(()=>saveGroupCompletion(state,performed.id,group,trainer.id,coach,false,later,{count:0,participantIds:[client.id]}),/количество/u);
  const corrected=saveGroupCompletion(state,performed.id,group,trainer.id,coach,false,later,{count:2,participantIds:[alternate.id]});
  assert.deepEqual(corrected.attendance.participantIds,[alternate.id]);
  assert.equal(corrected.amount,performed.amount);
  assert.throws(()=>saveGroupCompletion(state,performed.id,group,other.id,{role:'coach',coachId:other.id},false,later,{count:2,participantIds:[]}),/суперадмин/u);
  assert.equal(teamMonthFinance(state,'2026-11',[]).trainers.reduce((sum,row)=>sum+row.groups,0),2);
  validateState(state);
});

test('manual attendance suggestions allow several places and distinguish morning from evening',()=>{
  const {state,client}=fixture();
  const alternate=createClient(state,{name:'Альтернативный спортсмен'},day);
  const venue=saveTrainingVenue(state,{name:'Старое название',kind:'outside',mapUrl:'https://maps.app.goo.gl/testVenue'});
  const park=saveTrainingVenue(state,{...venue,name:'Парк'},venue.id);
  const other=saveTrainingVenue(state,{name:'Второй парк',kind:'outside',mapUrl:'https://maps.app.goo.gl/testVenueTwo'});
  saveAttendancePreferences(state,client.id,[{venueId:park.id,time:'morning'}]);
  const alternatePlaces=[{venueId:park.id,time:'morning'},{venueId:park.id,time:'evening'},{venueId:other.id,time:'any'}];
  saveAttendancePreferences(state,alternate.id,alternatePlaces);
  const suggestions=(location,hour)=>groupAttendanceSuggestions(state,{location,start:'2026-11-25T'+hour+':00+01:00'}).map(c=>c.id);
  assert.deepEqual(suggestions('Старое название','07:00'),[alternate.id,client.id]);
  assert.deepEqual(suggestions('Парк','19:00'),[alternate.id]);
  assert.deepEqual(suggestions('Второй парк','19:00'),[alternate.id]);
  assert.deepEqual(suggestions('Второй парк','08:00'),[alternate.id]);
  assert.deepEqual(suggestions('Парк','12:00'),[]);
  assert.throws(()=>saveAttendancePreferences(state,client.id,[],[]),/изменились/u);
  assert.throws(()=>saveAttendancePreferences(state,alternate.id,[alternatePlaces[0],alternatePlaces[0]]),/один раз/u);
  validateState(state);
});

test('Saturday suggestions use their own list across venues and the Belgrade local date',()=>{
  const {state,client}=fixture();
  const saturday=createClient(state,{name:'Субботний спортсмен'},day);
  const park=saveTrainingVenue(state,{name:'Парк',kind:'outside',mapUrl:'https://maps.app.goo.gl/testVenue'});
  saveAttendancePreferences(state,client.id,[{venueId:park.id,time:'any'}]);
  saveAttendancePreferences(state,saturday.id,[],[],{saturday:true,expectedSaturday:false});
  const suggestions=(location,start)=>groupAttendanceSuggestions(state,{location,start}).map(c=>c.id);
  assert.deepEqual(suggestions('Парк','2026-11-27T22:30:00Z'),[client.id]);
  assert.deepEqual(suggestions('Парк','2026-11-27T23:30:00Z'),[saturday.id]);
  assert.deepEqual(suggestions('Другая площадка','2026-11-28T17:00:00Z'),[saturday.id]);
  assert.deepEqual(suggestions('','2026-11-28T17:00:00Z'),[saturday.id]);
  assert.throws(()=>saveAttendancePreferences(state,saturday.id,[],[],{saturday:false,expectedSaturday:false}),/изменились/u);
  saveAttendancePreferences(state,saturday.id,[],[],{saturday:false,expectedSaturday:true});
  assert.deepEqual(suggestions('Парк','2026-11-28T17:00:00Z'),[]);
  validateState(state);
});

test('a confirmed visit adds a new venue to suggestions alongside manually chosen participants',()=>{
  const {state,trainer,client}=fixture();
  const visitor=createClient(state,{name:'Новый участник'},day);
  const park=saveTrainingVenue(state,{name:'Парк',kind:'outside',mapUrl:'https://maps.app.goo.gl/testVenue'});
  const usual=saveTrainingVenue(state,{name:'Другое место',kind:'outside',mapUrl:'https://maps.app.goo.gl/testVenueTwo'});
  saveAttendancePreferences(state,client.id,[{venueId:park.id,time:'evening'}]);
  saveAttendancePreferences(state,visitor.id,[{venueId:usual.id,time:'evening'}]);
  const session={...group,start:day+'T17:00:00+01:00',end:day+'T18:00:00+01:00'};
  const next={id:'next-group',location:'Парк',start:'2026-11-25T19:00:00+01:00'};
  const suggestions=event=>groupAttendanceSuggestions(state,event).map(c=>c.id);
  assert.deepEqual(suggestions(next),[client.id]);
  saveGroupCompletion(state,'new-venue',session,trainer.id,admin,false,now,{count:null,participantIds:[visitor.id,client.id]});
  assert.ok(suggestions(next).includes(visitor.id));
  assert.equal(suggestions(next).length,2);
  assert.deepEqual(suggestions({...next,start:'2026-11-25T07:00:00+01:00'}),[]);
  assert.deepEqual(suggestions({...next,start:'2026-11-28T19:00:00+01:00'}),[]);
  assert.ok(suggestions({...next,start:'2027-03-01T19:00:00+01:00'}).includes(visitor.id));
  saveGroupCompletion(state,'new-venue',session,trainer.id,admin,false,later,{count:null,participantIds:[client.id]});
  assert.deepEqual(suggestions(next),[client.id]);
  assert.deepEqual(visitor.attendancePreferences,[{venueId:usual.id,time:'evening'}]);
  validateState(state);
});

test('a Saturday visit adds a suggestion only at that venue, while the Saturday preference works everywhere',()=>{
  const {state,trainer,client}=fixture();
  const visitor=createClient(state,{name:'Гость в субботу'},day);
  saveAttendancePreferences(state,client.id,[],[],{saturday:true,expectedSaturday:false});
  const session={...group,start:'2026-11-28T09:00:00+01:00',end:'2026-11-28T10:00:00+01:00'};
  saveGroupCompletion(state,'saturday-visit',session,trainer.id,admin,false,new Date('2026-11-28T12:00:00Z'),
    {count:null,participantIds:[visitor.id]});
  const next={id:'next-saturday',location:'Парк',start:'2026-12-05T11:00:00+01:00'};
  const suggestions=event=>groupAttendanceSuggestions(state,event).map(c=>c.id);
  assert.deepEqual(suggestions(next),[visitor.id,client.id]);
  assert.deepEqual(suggestions({...next,location:'Другое место'}),[client.id]);
  assert.deepEqual(suggestions({...next,start:'2026-12-06T09:00:00+01:00'}),[]);
});

test('an assigned coach can mark a past group as not held without creating a payable session',()=>{
  const {state,trainer,coach}=fixture();
  const entry=saveGroupCompletion(state,'not-held',group,trainer.id,coach,true,now);
  assert.equal(entry.voided,true);
  assert.equal(teamMonthFinance(state,'2026-11',[]).trainers.reduce((sum,row)=>sum+row.groups,0),0);
  assert.throws(()=>saveGroupCompletion(state,'not-held',group,trainer.id,coach,false,later),/суперадмин/u);
  validateState(state);
});
