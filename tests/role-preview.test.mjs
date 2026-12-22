import assert from 'node:assert/strict';
import test from 'node:test';
import {answerCoachQuestion,approveAthleteGoal,askCoach,athleteAnswers,athleteQuestions,createClient,createTask,emptyState,exportState,markCoachAnswerRead,parseImport,saveAthleteGoal,shareTaskWithAthlete,removeAthleteGoal} from '../src/core.js';
import {adminSections,assignedCoach,athletePartnerAccess,coachClientVisible,coachQuestionRecipients,OWNER_COACH,previewAthlete,previewAthleteGroups,restorePreviewContext,previewRoute,previewScheduleVisible,previewTaskVisible,previewTrainingVisible} from '../src/role-preview.js';
import {saveService,stopService} from '../src/accounting.js';
import {savePartner,savePartnerAccess} from '../src/partners.js';
import {emptyPartnerAccess} from '../src/partner-access.js';
import {saveCoachClientAccess,saveTeamVisibility} from '../src/team.js';
import {taskCategory} from '../src/task-category.js';

function fixture(){
  const state=emptyState();
  const owner=createClient(state,{name:'Шелковой Сергей'});
  const coach=createClient(state,{name:'Тестовый тренер',role:'Тренер'});
  const athlete=createClient(state,{name:'Тестовый спортсмен',coachId:coach.id});
  return {state,owner,coach,athlete};
}

test('group-only coach sees athletes with an active group service and excludes personal-only athletes',()=>{
  const {state,coach,athlete}=fixture();
  const outside=createClient(state,{name:'Только на улице'});
  const group={kind:'belgrade',block:'belgrade',startsOn:'2026-11-01',endsOn:null,currency:'RSD',rate:800000,day:1,reminder:true,place:null};
  saveService(state,{...group,clientId:athlete.id});
  saveService(state,{...group,kind:'personal',block:'personal',place:'Улица',day:null,reminder:false,clientId:outside.id});
  saveCoachClientAccess(state,coach.id,'group');
  const saved=parseImport(exportState(state)),context={role:'coach',coachId:coach.id};
  assert.equal(coachClientVisible(saved,saved.clients[athlete.id],context,'2026-12-11'),true);
  assert.equal(coachClientVisible(saved,saved.clients[outside.id],context,'2026-12-11'),false);
  assert.equal(coachClientVisible(saved,saved.clients[outside.id],{role:'superadmin'},'2026-12-11'),true);
});

test('a coach can combine group access with additional clients without reassigning the lead coach',()=>{
  const {state,coach,athlete}=fixture();
  const group=createClient(state,{name:'Клиент группы'});
  const extra=createClient(state,{name:'Персональный с дополнительным тренером'});
  const other=createClient(state,{name:'Другой персональный'});
  const context={role:'coach',coachId:coach.id};
  saveService(state,{clientId:group.id,kind:'belgrade',block:'belgrade',startsOn:'2026-11-01',
    endsOn:null,currency:'RSD',rate:800000,day:1,reminder:true,place:null});
  saveCoachClientAccess(state,coach.id,'groupAndAssigned',[extra.id]);
  const saved=parseImport(exportState(state));
  const visible=client=>coachClientVisible(saved,saved.clients[client.id],context,'2026-12-11');
  assert.equal(visible(group),true);
  assert.equal(visible(extra),true);
  assert.equal(visible(athlete),true);
  assert.equal(visible(other),false);
  assert.equal(assignedCoach(saved,saved.clients[extra.id]),OWNER_COACH);
  assert.equal(previewTrainingVisible(saved,saved.clients[extra.id],context),true);
  saveCoachClientAccess(saved,coach.id,'assigned');
  assert.equal(visible(group),false);
  assert.equal(visible(extra),true);
  assert.throws(()=>saveCoachClientAccess(saved,coach.id,'assigned',[extra.id,extra.id]),/Список клиентов/u);
  saveCoachClientAccess(saved,coach.id,'assigned',[]);
  assert.equal(visible(extra),false);
  assert.equal(visible(athlete),true);
});

test('role routes do not open hidden pages or another athlete card',()=>{
  const {state,owner,athlete}=fixture();
  assert.equal(previewAthlete(state).id,owner.id);
  const personal={role:'athlete',athleteId:athlete.id};
  assert.equal(previewRoute('#client/'+owner.id+'/training',personal),'#profile');
  assert.equal(previewRoute('#client/'+athlete.id+'/load',personal),'#client/'+athlete.id+'/load');
  assert.equal(previewRoute('#admin/team/somebody',personal),'#club');
  assert.equal(previewRoute('#partners/some-partner',personal),'#club');
  assert.equal(previewRoute('#partners/some-partner/task/one',{...personal,partnerAccess:true}),'#club');
  for(const role of ['coach','accountant'])assert.equal(previewRoute('#admin/team/somebody',{role}),'#admin');
  assert.equal(previewRoute('#admin/team/somebody',{role:'superadmin'}),'#admin/team/somebody');
  for(const role of ['superadmin','accountant'])assert.equal(previewRoute('#admin/tariffs',{role}),'#admin/tariffs');
  assert.equal(previewRoute('#admin/tariffs',{role:'coach'}),'#admin');
  assert.equal(previewRoute('#admin/tariffs',personal),'#club');
  assert.equal(previewRoute('#admin',personal),'#club');
  for(const section of ['client-groups','training-import','task-types']){
    assert.equal(previewRoute('#admin/'+section,{role:'superadmin'}),'#admin/'+section);
    for(const role of ['coach','accountant'])assert.equal(previewRoute('#admin/'+section,{role}),'#admin');
    assert.equal(previewRoute('#admin/'+section,personal),'#club');
  }
  for(const role of ['superadmin','coach','accountant']){
    assert.equal(previewRoute('#partners',{role}),'#admin/partners');
    for(const {key} of adminSections(role))assert.equal(previewRoute('#admin/'+key,{role}),'#admin/'+key);
  }
  assert.equal(previewRoute('#club',personal),'#club');
  assert.equal(previewRoute('#club/knowledge/training/R01',personal),'#club/knowledge/training/R01');
  assert.equal(previewRoute('#club',{role:'coach'}),'#club');
  assert.equal(previewRoute('#club/knowledge/assessment/test-4-4',{role:'coach'}),'#club/knowledge/assessment/test-4-4');
  assert.equal(previewRoute('#club/knowledge/assessment/guide',{role:'accountant'}),'#clients');
  assert.equal(previewRoute('#profile/details',personal),'#profile/details');
  assert.equal(previewRoute('#progress/tests',personal),'#progress/tests');
  for(const route of ['#profile/physiology','#profile/goals','#profile/restrictions','#coach/ask','#coach/questions','#coach/contact','#club/camps'])assert.equal(previewRoute(route,personal),route);
  for(const role of ['superadmin','coach','accountant']){
    assert.equal(previewRoute('#profile/physiology',{role}),'#clients');
    assert.equal(previewRoute('#coach/questions',{role}),'#todo');
  }
  assert.equal(previewRoute('#progress/test/test-4-4/about',personal),'#progress/test/test-4-4/about');
  for(const role of ['superadmin','coach','accountant'])assert.equal(previewRoute('#progress/tests',{role}),'#todo');
  assert.equal(previewRoute('#partners/some-partner',{...personal,partnerAccess:true}),'#partners/some-partner');
  assert.equal(previewRoute('#settings',personal),'#settings');
  assert.equal(previewRoute('#settings',{role:'coach'}),'#settings');
  assert.equal(previewRoute('#settings',{role:'accountant'}),'#settings');
  assert.equal(previewRoute('#assistant',personal),'#todo');
  assert.equal(previewRoute('#todo/schedule/event',personal),'#calendar');
  assert.equal(previewRoute('#todo/payments',personal),'#account');
  assert.equal(previewRoute('#calendar/2026-11-28',personal),'#calendar/2026-11-28');
  assert.equal(previewRoute('#coach',{role:'coach'}),'#todo');
  assert.equal(previewRoute('#account',{role:'coach'}),'#todo');
  assert.equal(previewRoute('#todo/payments',{role:'coach'}),'#todo');
  assert.equal(previewRoute('#races',{role:'accountant'}),'#todo');
  assert.equal(previewRoute('#races',{role:'superadmin'}),'#admin/races');
  assert.equal(previewRoute('#tg',{role:'superadmin'}),'#tg');
  for(const role of ['coach','accountant','athlete'])assert.equal(previewRoute('#tg',{role}),'#todo');
});

test('coach answers close the linked task and stay in the correct athlete history',()=>{
  const {state,owner,coach,athlete}=fixture();
  const question=askCoach(state,athlete.id,coach.id,'Как перенести тренировку?');
  assert.throws(()=>answerCoachQuestion(state,question.id,' '),/Напиши ответ/u);
  answerCoachQuestion(state,question.id,'До воскресенья можно перенести.');
  answerCoachQuestion(state,question.id,'До воскресенья можно перенести.');
  const restored=parseImport(exportState(state));
  assert.equal(restored.tasks[question.id].phase,'done');
  assert.equal(athleteQuestions(restored,athlete.id)[0].task.coachAnswer.text,'До воскресенья можно перенести.');
  assert.deepEqual(athleteQuestions(restored,owner.id),[]);
  assert.equal(restored.events.filter(event=>event.type==='task-closed'&&event.entityId===question.id).length,1);
});

test('opening a coach answer marks only that athlete and answer version as read',()=>{
  const {state,owner,coach,athlete}=fixture();
  const question=askCoach(state,athlete.id,coach.id,'Как перенести тренировку?');
  answerCoachQuestion(state,question.id,'До воскресенья можно перенести.',OWNER_COACH);
  const original=question.coachAnswer.at;
  assert.equal(athleteAnswers(state,athlete.id)[0].unread,true);
  assert.deepEqual(athleteAnswers(state,owner.id),[]);
  assert.equal(markCoachAnswerRead(state,owner.id,question.id,original),false);
  assert.equal(markCoachAnswerRead(state,athlete.id,question.id,original),true);
  assert.equal(markCoachAnswerRead(state,athlete.id,question.id,original),false);
  const restored=parseImport(exportState(state));
  assert.equal(athleteAnswers(restored,athlete.id)[0].unread,false);
  assert.equal(restored.tasks[question.id].coachAnswer.authorCoachId,OWNER_COACH);
  answerCoachQuestion(restored,question.id,'Перенеси на понедельник.',coach.id);
  assert.equal(markCoachAnswerRead(restored,athlete.id,question.id,original),false);
  assert.equal(athleteAnswers(restored,athlete.id)[0].unread,true);
});

test('the existing calendar belongs to the owner and explicit coach assignments remain scoped',()=>{
  const {coach,athlete,owner}=fixture();
  const ownerView={role:'coach',coachId:OWNER_COACH};
  const staffView={role:'coach',coachId:coach.id};
  assert(previewScheduleVisible({},owner,null,ownerView));
  assert(!previewScheduleVisible({},owner,null,staffView));
  assert(previewScheduleVisible({coachId:coach.id},athlete,null,staffView));
  assert(!previewScheduleVisible({coachId:coach.id},athlete,null,ownerView));
  assert(previewScheduleVisible({},athlete,{calendarEvent:{coachId:coach.id}},staffView));
  const athleteView={role:'athlete',athleteId:athlete.id};
  assert(!previewScheduleVisible({},null,null,athleteView));
  assert(!previewScheduleVisible({},owner,null,athleteView));
  assert(previewScheduleVisible({},athlete,null,athleteView));
});

test('questions create a single assigned coach task and sharing with each athlete is explicit',()=>{
  const {state,owner,coach,athlete}=fixture();
  const context={role:'athlete',athleteId:athlete.id};
  const privateTask=createTask(state,athlete.id,'Заметка для тренера');
  assert(!previewTaskVisible(privateTask,context));
  shareTaskWithAthlete(state,privateTask.id,true);
  assert(previewTaskVisible(privateTask,context));
  assert(!previewTaskVisible(privateTask,{...context,athleteId:owner.id}));
  const task=askCoach(state,athlete.id,assignedCoach(state,athlete),'Как перенести тренировку?','record-question');
  assert.equal(task.title,'Как перенести тренировку?');
  assert.equal(task.coachId,coach.id);
  assert.equal(askCoach(state,athlete.id,coach.id,'Как перенести тренировку?','record-question').id,task.id);
  assert.throws(()=>askCoach(state,athlete.id,OWNER_COACH,'Как перенести тренировку?','record-question'),/уже отправлен/u);
  assert.equal(task.coachId,coach.id);
  assert(previewTaskVisible(task,{role:'coach',coachId:coach.id}));
  assert(!previewTaskVisible(task,{role:'coach',coachId:OWNER_COACH}));
  assert(previewTaskVisible(task,{role:'superadmin'}));
  assert(!previewTaskVisible(task,{role:'accountant'}));
  assert(!previewTaskVisible(createTask(state,athlete.id,'Уточнить оплату'),{role:'coach'}));
  const restored=parseImport(exportState(state));
  assert.equal(taskCategory({...task,title:'Разобрать вопрос клиента',category:'contact'}),'athlete-question');
  assert.equal(restored.tasks[task.id].sourceRecordId,'record-question');
  assert.equal(restored.records['record-question'].text,'Как перенести тренировку?');
});

test('question recipients include the lead, available group coach and point assignments',()=>{
  const {state,coach}=fixture();
  const athlete=createClient(state,{name:'Спортсмен группы'});
  const additional=createClient(state,{name:'Дополнительный тренер',role:'Тренер'});
  const other=createClient(state,{name:'Другой тренер',role:'Тренер'});
  const recipients=()=>coachQuestionRecipients(state,athlete,'2026-12-11').map(([id])=>id);
  saveCoachClientAccess(state,coach.id,'group');
  saveCoachClientAccess(state,additional.id,'assigned',[athlete.id]);
  assert.deepEqual(recipients(),[OWNER_COACH,additional.id]);
  saveService(state,{clientId:athlete.id,kind:'belgrade',block:'belgrade',startsOn:'2026-01-01',
    endsOn:null,currency:'RSD',rate:800000,day:1,reminder:true,place:null});
  assert.deepEqual(recipients(),[OWNER_COACH,additional.id,coach.id]);
  const task=askCoach(state,athlete.id,coach.id,'Кому перечислить оплату?');
  assert(previewTaskVisible(task,{role:'coach',coachId:coach.id}));
  assert(!previewTaskVisible(task,{role:'coach',coachId:OWNER_COACH}));
  assert.throws(()=>askCoach(state,athlete.id,other.id,'Тест','unavailable-recipient'),/актуального списка/u);
  assert.equal(state.records['unavailable-recipient'],undefined);
  saveTeamVisibility(state,additional.id,false);
  assert.deepEqual(recipients(),[OWNER_COACH,coach.id]);
});


test('club partner access comes from a current local service and denies direct URLs without access',()=>{
  const {state,athlete}=fixture();
  const online=createClient(state,{name:'Онлайн',format:'Дистанционно'});
  const day='2026-12-21';
  const group={kind:'belgrade',block:'belgrade',startsOn:'2026-11-12',endsOn:null,currency:'RSD',rate:800000,day:12,reminder:true,place:null};
  const local=saveService(state,{...group,clientId:athlete.id});
  saveService(state,{...group,kind:'coaching',block:'online',currency:'RUB',clientId:online.id});
  const partner=savePartner(state,{name:'Тестовый партнёр'});
  assert(!athletePartnerAccess(state,athlete,day));
  savePartnerAccess(state,partner.id,{...emptyPartnerAccess(),groupIds:['tariff-belgrade']},emptyPartnerAccess());
  assert(athletePartnerAccess(state,athlete,day));
  assert(!athletePartnerAccess(state,online,day));
  assert(!athletePartnerAccess(state,undefined,day));
  assert(!athletePartnerAccess(state,athlete,'2026-11-11'));
  assert.equal(previewRoute('#partners',{role:'athlete',athleteId:online.id,partnerAccess:false}),'#club');
  assert.equal(previewRoute('#partners/p',{role:'athlete',athleteId:online.id,partnerAccess:false}),'#club');
  assert.equal(previewRoute('#partners/p',{role:'athlete',athleteId:athlete.id,partnerAccess:true}),'#partners/p');
  athlete.status='На паузе';
  assert(!athletePartnerAccess(state,athlete,day));
  athlete.status='Активный';
  stopService(state,local.id,'pause',day,day);
  assert(!athletePartnerAccess(state,athlete,day));
  saveService(state,{...group,clientId:online.id});
  assert(athletePartnerAccess(state,online,day));
});


test('athlete picker separates active and other clients while saved view keeps exact role and person',()=>{
  const {state,coach,athlete}=fixture();
  const paused=createClient(state,{name:'На паузе',status:'На паузе'});
  const occasional=createClient(state,{name:'Разовый',engagement:'occasional'});occasional.engagement='occasional';
  const {active,others}=previewAthleteGroups(state);
  assert(active.some(([id])=>id===athlete.id));
  assert(!active.some(([id])=>id===paused.id||id===occasional.id||id===coach.id));
  assert(others.some(([id,label])=>id===paused.id&&label.endsWith('На паузе')));
  assert(others.some(([id])=>id===occasional.id));
  const view={role:'athlete',previewCoachId:coach.id,previewAthleteId:paused.id,route:'#profile/details',returnTo:'#profile'};
  assert.deepEqual(restorePreviewContext(state,JSON.parse(JSON.stringify(view))),view);
  const staff={...view,role:'coach',route:'#calendar',returnTo:'#clients'};
  assert.deepEqual(restorePreviewContext(state,staff),staff);
  const invalid=restorePreviewContext(state,{...view,previewCoachId:'unknown',previewAthleteId:'unknown',route:'https://other.test'});
  assert.equal(invalid.previewCoachId,OWNER_COACH);assert.equal(invalid.previewAthleteId,null);assert.equal(invalid.route,'#todo');
  assert.equal(restorePreviewContext(state,{role:'invalid'}),null);
});


test('athlete goal requests stay with the assigned coach and are reopened or closed with the goal',()=>{
  const {state,coach,athlete}=fixture();
  const goal=saveAthleteGoal(state,athlete.id,{title:'Пробежать марафон',type:'race'});
  const tasks=()=>Object.values(state.tasks).filter(task=>task.kind==='athlete-goal-review'&&task.linkedGoalId===goal.id);
  const task=tasks()[0];assert.equal(tasks().length,1);assert.equal(task.phase,'todo');assert.equal(task.coachId,coach.id);
  assert(previewTaskVisible(task,{role:'coach',coachId:coach.id}));
  assert(!previewTaskVisible(task,{role:'coach',coachId:OWNER_COACH}));
  assert(!previewTaskVisible(task,{role:'athlete',athleteId:athlete.id}));
  saveAthleteGoal(state,athlete.id,{title:'Пробежать первый марафон',type:'race'},{goalId:goal.id,expectedUpdatedAt:goal.updatedAt});
  assert.equal(tasks().length,1);assert.match(task.title,/первый марафон/);
  assert.throws(()=>approveAthleteGoal(state,task.id,OWNER_COACH,goal.updatedAt),/назначенному тренеру/);
  approveAthleteGoal(state,task.id,coach.id,goal.updatedAt);assert.equal(goal.status,'Согласовано');assert.equal(task.phase,'done');
  saveAthleteGoal(state,athlete.id,{title:'Пробежать полумарафон',type:'race'},{goalId:goal.id,expectedUpdatedAt:goal.updatedAt});
  assert.equal(tasks().length,1);assert.equal(task.phase,'todo');assert.equal(goal.status,'Желание клиента');
  removeAthleteGoal(state,athlete.id,goal.id,goal.updatedAt);assert.equal(task.phase,'done');
});
