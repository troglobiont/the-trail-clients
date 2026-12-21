import test from 'node:test';
import assert from 'node:assert/strict';
import {createClient,editClient,saveClientCity,emptyState,validateState,exportState,parseImport,mergeState} from '../src/core.js';
import {savePartner,savePartnerTask,completePartnerTask,partnerTasks,savePartnerTerm,termConfirmation,partnerURL,savePartnerAccess} from '../src/partners.js';
import {athleteCanSeePartner,athleteVisiblePartners,emptyPartnerAccess,partnerAccessClients,partnerAudienceGroups} from '../src/partner-access.js';
import {saveService} from '../src/accounting.js';
import {saveBroadcastGroup} from '../src/telegram-groups.js';
import {beginCloudSync,cloudData,prepareCloudWrite,receiveCloudData} from '../src/cloud-state.js';

const owner='10000000-0000-4000-8000-000000000001';
const partner=state=>savePartner(state,{name:'Тестовый партнёр',category:'Экипировка',relationshipStatus:'owner_confirmed',
  confirmation:{level:'owner_statement',date:'2026-11-19'},benefits:[{id:'demo-term',description:'Клубная скидка',discountPercent:null,price:null}]});

test('partners and their tasks are independent of clients, tariffs and accounting',()=>{
  const s=emptyState(),p=partner(s);
  const task=savePartnerTask(s,p.id,{title:'Уточнить порядок скидки',due:'2026-11-25'});
  assert.equal(Object.keys(s.clients).length,0);
  assert.equal(s.accounting,undefined);
  assert.equal(partnerTasks(s,p.id)[0].id,task.id);
  completePartnerTask(s,task.id);
  assert.equal(partnerTasks(s,p.id).length,0);
  assert.equal(partnerTasks(s,p.id,true).length,1);
  completePartnerTask(s,task.id,false);
  savePartnerTask(s,p.id,{id:task.id,title:task.title,due:null});
  assert.equal(task.due,'2026-11-25'); // The replaced record never mutates a held view.
  assert.equal(partnerTasks(s,p.id)[0].due,null);
  validateState(s);
  assert.throws(()=>savePartnerTask(s,'missing',{title:'bad'}),/не найден/u);
  assert.throws(()=>savePartner(s,{id:p.id,name:''}),/Некорректная/u);
});

test('unknown terms stay null; editing is a dated owner statement and preserves earlier sources as history',()=>{
  const s=emptyState(),p=partner(s);
  p.confirmation.level='counterparty_email';p.benefits[0].sourceIds=['email-one'];
  assert.equal(p.benefits[0].discountPercent,null);
  savePartnerTerm(s,p.id,{id:'demo-term',description:'Новое условие',discountPercent:10,price:null,confirmedOn:'2026-11-20'});
  const term=s.partners[p.id].benefits[0];
  assert.deepEqual(termConfirmation(s.partners[p.id],term),{level:'owner_statement',date:'2026-11-20'});
  assert.deepEqual(term.sourceIds,[]);assert.deepEqual(term.previousSourceIds,['email-one']);
  assert.equal(term.price,null);
  assert.throws(()=>savePartnerTerm(s,p.id,{id:'demo-term',discountPercent:120}),/условия/u);
  assert.equal(s.partners[p.id].benefits[0].discountPercent,10);
});

test('partner edits are synchronized as individual records with ordinary conflict resolution',()=>{
  const s=emptyState(),p=partner(s);
  beginCloudSync(s,owner);
  receiveCloudData(s,{revision:1,data:cloudData(s)});
  const remote=structuredClone(cloudData(s));
  const before=structuredClone(s);
  savePartner(s,{id:p.id,name:'Локальное имя'});
  // Track changes as the real store does.
  return import('../src/cloud-state.js').then(({trackCloudChanges})=>{
    trackCloudChanges(before,s);
    assert.deepEqual(Object.keys(prepareCloudWrite(s).changes),['partners']);
    s.cloudSync.flight=null;remote.partners[p.id].name='Имя в облаке';
    const conflicts=receiveCloudData(s,{revision:2,data:remote});
    assert.equal(conflicts.length,1);assert.equal(conflicts[0].key,'partners/'+p.id);
    assert.equal(s.partners[p.id].name,'Локальное имя');
    receiveCloudData(s,{revision:2,data:remote},{['partners/'+p.id]:'cloud'});
    assert.equal(s.partners[p.id].name,'Имя в облаке');
  });
});

test('backup restores partner data and tasks and importing an old backup preserves them',()=>{
  const s=emptyState(),p=partner(s);savePartnerTask(s,p.id,{title:'Позвонить',due:null});
  const restored=parseImport(exportState(s));
  assert.deepEqual(restored.partners,s.partners);assert.deepEqual(restored.partnerTasks,s.partnerTasks);
  const merged=mergeState(restored,emptyState());
  assert.deepEqual(merged.partners,s.partners);
  const fresh=mergeState(emptyState(),restored);assert.equal(partnerTasks(fresh).length,1);
  assert.equal(partnerURL('javascript:alert(1)'),null);
  assert.equal(partnerURL('https://password@example.test'),null);
  assert.equal(partnerURL('https://example.test'),'https://example.test/');
});


test('partner visibility defaults to private and is granted independently by tariff, custom group or client; exclusions and pauses revoke access',()=>{
  const state=emptyState(),local=createClient(state,{name:'Группа'}),online=createClient(state,{name:'Онлайн'}),other=createClient(state,{name:'Другой'});
  const day='2026-12-21',base={startsOn:'2026-11-01',endsOn:null,currency:'RSD',rate:800000,day:1,reminder:true,place:null};
  saveService(state,{...base,clientId:local.id,kind:'belgrade',block:'belgrade'});
  saveService(state,{...base,clientId:online.id,kind:'online',block:'online'});
  const a=partner(state),b=savePartner(state,{name:'Второй партнёр'});
  assert.deepEqual(athleteVisiblePartners(state,local,day),[]);
  const access={groupIds:['tariff-belgrade-group'],clientIds:[online.id],excludedClientIds:[]};
  savePartnerAccess(state,a.id,access,emptyPartnerAccess());
  assert(athleteCanSeePartner(state,state.partners[a.id],local,day));
  assert(athleteCanSeePartner(state,state.partners[a.id],online,day));
  assert(!athleteCanSeePartner(state,state.partners[b.id],local,day));
  assert(!athleteCanSeePartner(state,state.partners[a.id],other,day));
  savePartnerAccess(state,a.id,{...access,excludedClientIds:[local.id]},access);
  assert(!athleteCanSeePartner(state,state.partners[a.id],local,day));
  online.status='На паузе';assert(!athleteCanSeePartner(state,state.partners[a.id],online,day));
  online.status='Активный';assert(athleteCanSeePartner(state,state.partners[a.id],online,day));
  const group=saveBroadcastGroup(state,null,{title:'Тестовая группа',clientIds:[other.id]});
  savePartnerAccess(state,b.id,{...emptyPartnerAccess(),groupIds:['audience-'+group.id]},emptyPartnerAccess());
  assert(athleteCanSeePartner(state,state.partners[b.id],other,day));
  saveBroadcastGroup(state,group,{title:'Тестовая группа',clientIds:[online.id]});
  assert(!athleteCanSeePartner(state,state.partners[b.id],other,day));
  assert(athleteCanSeePartner(state,state.partners[b.id],online,day));
  assert.equal(partnerAccessClients(state,state.partners[a.id].access,day).length,1);
  assert.throws(()=>savePartnerAccess(state,a.id,emptyPartnerAccess(),access),/Доступы изменились/u);
  const restored=parseImport(exportState(state));
  assert.deepEqual(restored.partners[a.id].access,state.partners[a.id].access);
  assert.deepEqual(athleteVisiblePartners(restored,restored.clients[online.id],day).map(p=>p.id),athleteVisiblePartners(state,online,day).map(p=>p.id));
  validateState(restored);
});


test('partner audiences distinguish client format, active tariff services and saved broadcast lists',()=>{
  const state=emptyState(),day='2026-12-21';
  const local=createClient(state,{name:'Очно',format:'Очно'}),gymPlan=createClient(state,{name:'План Gym'}),
    basic=createClient(state,{name:'Онлайн',format:'Очно',currentFormat:'Дистанционно'}),
    premium=createClient(state,{name:'Премиум',format:'Дистанционно'}),
    noService=createClient(state,{name:'Очно без тарифа',format:'Очно'}),
    paused=createClient(state,{name:'Пауза',format:'Очно',status:'На паузе'});
  const base={startsOn:'2026-11-01',endsOn:null,currency:'RSD',rate:800000,day:1,reminder:true,place:null};
  saveService(state,{...base,clientId:local.id,kind:'belgrade',block:'belgrade'});
  for(const place of ['Зал','Улица'])saveService(state,{...base,clientId:local.id,kind:'personal',block:'personal',day:null,reminder:false,place});
  saveService(state,{...base,clientId:gymPlan.id,kind:'coaching',package:'gym',block:'belgrade'});
  saveService(state,{...base,clientId:basic.id,kind:'online',block:'online'});
  saveService(state,{...base,clientId:basic.id,kind:'coaching',package:'trainingpeaks',block:'online'});
  saveService(state,{...base,clientId:premium.id,kind:'coaching',block:'online'});
  saveService(state,{...base,clientId:paused.id,kind:'belgrade',block:'belgrade'});
  const list=saveBroadcastGroup(state,null,{title:'BG',clientIds:[gymPlan.id,noService.id,paused.id]});
  basic.profile={city:' Belgrade '};
  gymPlan.profile={city:'Белград'};
  premium.profile={city:'Москва'};
  const audiences=partnerAudienceGroups(state,day);
  assert.deepEqual(audiences.filter(group=>group.category==='format').map(group=>group.id),['format-local','format-online']);
  assert.equal(audiences.find(group=>group.id==='format-unknown').category,'legacy');
  const groups=Object.fromEntries(audiences.map(group=>[group.id,group.clientIds]));
  assert.deepEqual(groups['city-belgrade'],[gymPlan.id,basic.id]);
  assert.deepEqual(groups['city-other'],[premium.id]);
  assert.deepEqual(groups['city-unknown'],[local.id,noService.id]);
  assert.deepEqual(groups['format-local'],[local.id,noService.id]);
  assert.deepEqual(groups['format-online'],[basic.id,premium.id]);
  assert.deepEqual(groups['format-unknown'],[gymPlan.id]);
  assert.deepEqual(groups['tariff-in-person'],[local.id]);
  assert.deepEqual(groups['tariff-belgrade-group'],[local.id]);
  assert.deepEqual(groups['tariff-personal'],[local.id]);
  assert.deepEqual(groups['tariff-personal-gym'],[local.id]);
  assert.deepEqual(groups['tariff-personal-outside'],[local.id]);
  assert.deepEqual(groups['tariff-gym-plan'],[gymPlan.id]);
  assert.deepEqual(groups['tariff-belgrade'],[local.id,gymPlan.id]);
  assert.deepEqual(groups['tariff-online'],[basic.id,premium.id]);
  assert.deepEqual(groups['tariff-online-basic'],[basic.id]);
  assert.deepEqual(groups['tariff-trainingpeaks'],[basic.id]);
  assert.deepEqual(groups['tariff-online-premium'],[premium.id]);
  assert.deepEqual(groups['audience-'+list.id],[gymPlan.id,noService.id]);
  const access={...emptyPartnerAccess(),groupIds:['format-local','tariff-in-person','tariff-personal-gym','tariff-personal-outside'],excludedClientIds:[noService.id]};
  assert.deepEqual(partnerAccessClients(state,access,day).map(c=>c.id),[local.id]);
});


test('changing the city and coaching format updates access audiences without changing other profile data',()=>{
  const state=emptyState(),day='2026-12-21',client=createClient(state,{name:'Клиент',format:'Очно'});
  client.profile={city:'Москва',email:'athlete@example.test',profession:'Инженер'};
  const original=partner(state),access={...emptyPartnerAccess(),groupIds:['city-belgrade']};
  savePartnerAccess(state,original.id,access,emptyPartnerAccess());
  assert(!athleteCanSeePartner(state,state.partners[original.id],client,day));
  saveClientCity(state,client.id,' Beograd ');
  editClient(state,client.id,{format:'Дистанционно',currentFormat:null},day);
  assert.deepEqual(client.profile,{city:'Белград',email:'athlete@example.test',profession:'Инженер'});
  assert(athleteCanSeePartner(state,state.partners[original.id],client,day));
  const group=id=>partnerAudienceGroups(state,day).find(entry=>entry.id===id).clientIds;
  assert.deepEqual(group('city-belgrade'),[client.id]);
  assert.deepEqual(group('format-online'),[client.id]);
  assert.deepEqual(group('format-local'),[]);
  saveClientCity(state,client.id,'');
  assert.deepEqual(group('city-unknown'),[client.id]);
  assert(!athleteCanSeePartner(state,state.partners[original.id],client,day));
  assert.equal(client.profile.email,'athlete@example.test');
  assert.throws(()=>saveClientCity(state,client.id,'а'.repeat(121)),/Слишком длинное/u);
});


test('individual city audiences share a stable membership and omit the empty missing-city choice',()=>{
  const state=emptyState();
  const a=createClient(state,{name:'А',format:'Очно'}),b=createClient(state,{name:'Б',format:'Дистанционно'}),c=createClient(state,{name:'В',format:'Дистанционно'});
  saveClientCity(state,a.id,'Belgrade');saveClientCity(state,b.id,'Новосибирск');saveClientCity(state,c.id,'Новосибирск, Академ');
  const byCity=()=>partnerAudienceGroups(state).filter(group=>group.category==='city');
  assert.deepEqual(byCity().map(group=>[group.title,group.clientIds]),[['Белград',[a.id]],['Новосибирск',[b.id,c.id]]]);
  const city=byCity().find(group=>group.title==='Новосибирск');
  const p=partner(state);savePartnerAccess(state,p.id,{...emptyPartnerAccess(),groupIds:[city.id]},emptyPartnerAccess());
  assert(athleteCanSeePartner(state,state.partners[p.id],b));
  saveClientCity(state,b.id,'Москва');saveClientCity(state,c.id,'Москва');
  assert(!athleteCanSeePartner(state,state.partners[p.id],b));
  assert(partnerAudienceGroups(state).some(group=>group.id===city.id&&group.category==='legacy'));
  saveClientCity(state,c.id,'');assert(byCity().some(group=>group.id==='city-unknown'));
});
