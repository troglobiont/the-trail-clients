import {athleteVisiblePartners} from './partner-access.js';
import {sharesTeamProfile} from './team.js';
import {groupStaffing} from './coach-accounting.js';
import {activeService,clientServices} from './accounting.js';
import {localDate,normalizeSearch} from './model-utils.js';

export const ROLES={superadmin:'Суперадмин',coach:'Тренер',accountant:'Бухгалтер',athlete:'Спортсмен'};
export const OWNER_COACH='owner-coach';
const ownerName='Шелковой Сергей';
const ownerNames=new Set([ownerName,'Сергей Шелковой'].map(normalizeSearch));
export const isOwnerPerson=client=>ownerNames.has(normalizeSearch(client?.name));
export const hasFinance=role=>role==='superadmin'||role==='accountant';
export const isAthlete=role=>role==='athlete';
export const ADMIN_SECTIONS=[
  {key:'races',title:'Старты',roles:['superadmin']},
  {key:'my-account',title:'Мой учёт',roles:['coach']},
  {key:'partners',title:'Партнёры',roles:['superadmin','coach','accountant']},
  {key:'team',title:'Команда',roles:['superadmin','coach','accountant']},
  {key:'tariffs',title:'Тарифы',roles:['superadmin','accountant']},
  {key:'client-groups',title:'Группы клиентов',roles:['superadmin']},
  {key:'integrations',title:'Интеграции',roles:['superadmin']},
  {key:'knowledge-access',title:'База знаний · доступы',roles:['superadmin']},
  {key:'training-venues',title:'Места тренировок',roles:['superadmin','coach']},
  {key:'task-types',title:'Типы задач',roles:['superadmin']},
  {key:'training-import',title:'Импорт тренировочных планов',roles:['superadmin']}
];
export const adminSections=role=>ADMIN_SECTIONS.filter(section=>section.roles.includes(role));

export const athleteBenefitsPaused=client=>client?.role==='Клиент'&&client.status==='На паузе';
const available=client=>client?.role==='Клиент'&&!client.mergedInto;

export function athletePartnerAccess(state,client,day=localDate()){
  return athleteVisiblePartners(state,client,day).length>0;
}

export function previewAthletes(state){
  return Object.values(state.clients).filter(available).sort((left,right)=>left.name.localeCompare(right.name,'ru'));
}

export function previewAthleteGroups(state){
  const active=[],others=[];
  for(const client of previewAthletes(state)){
    if(client.status==='Активный'&&client.engagement!=='occasional')active.push([client.id,client.name]);
    else others.push([client.id,client.name+' · '+(client.status==='Активный'?'Разовые':client.status)]);
  }
  return {active,others};
}

const viewRoute=value=>typeof value==='string'&&value.length<=800&&/^#[A-Za-z][A-Za-z0-9_%./-]*$/.test(value)?value:null;
export function restorePreviewContext(state,saved){
  if(!saved||!Object.hasOwn(ROLES,saved.role))return null;
  const role=saved.role;
  const previewCoachId=previewCoaches(state,{includeHidden:false}).some(([id])=>id===saved.previewCoachId)?saved.previewCoachId:OWNER_COACH;
  const previewAthleteId=available(state.clients[saved.previewAthleteId])?saved.previewAthleteId:null;
  const route=viewRoute(saved.route)||(role==='coach'?'#calendar':'#todo');
  const returnTo=viewRoute(saved.returnTo)||(role==='athlete'?'#profile':'#clients');
  return {role,previewCoachId,previewAthleteId,route,returnTo};
}
export function previewAthlete(state,id){
  const client=state.clients[id];
  return available(client)?client:Object.values(state.clients).find(client=>available(client)&&isOwnerPerson(client));
}

export function previewCoaches(state,{includeHidden=true}={}){
  return [[OWNER_COACH,ownerName],...Object.values(state.clients).filter(client=>client.role==='Тренер'
    &&client.teamRole!=='Организатор'&&!client.mergedInto&&!isOwnerPerson(client)
    &&(includeHidden||sharesTeamProfile(client))).map(client=>[client.id,client.name])];
}

export function assignedCoach(state,client){
  const id=client.coachId;
  return previewCoaches(state).some(([key])=>key===id)?id:OWNER_COACH;
}

export function coachContact(state,id){
  return id===OWNER_COACH?Object.values(state.clients).find(client=>!client.mergedInto&&isOwnerPerson(client)):state.clients[id];
}

export function isCoachAssigned(state,client,coachId){
  return available(client)&&(assignedCoach(state,client)===coachId
    ||coachContact(state,coachId)?.teamAdmin?.assignedClientIds?.includes(client.id)===true);
}

export function coachClientVisible(state,client,{role,coachId=OWNER_COACH},day=localDate()){
  if(role!=='coach'||client?.role==='Тренер')return true;
  if(!available(client))return false;
  const access=coachContact(state,coachId)?.teamAdmin?.clientAccess;
  if(access==='assigned')return isCoachAssigned(state,client,coachId);
  if(access==='group'||access==='groupAndAssigned')return access==='groupAndAssigned'&&isCoachAssigned(state,client,coachId)
    ||client.status==='Активный'&&clientServices(state,client.id)
      .some(service=>service.kind==='belgrade'&&!service.oneOff&&activeService(service,day));
  return true;
}

export function coachQuestionRecipients(state,client,day=localDate()){
  if(!available(client))return [];
  const lead=assignedCoach(state,client),coaches=previewCoaches(state,{includeHidden:false});
  const choices=coaches.filter(([coachId])=>{
    const access=coachContact(state,coachId)?.teamAdmin?.clientAccess;
    return (isCoachAssigned(state,client,coachId)||access==='group'||access==='groupAndAssigned')
      &&coachClientVisible(state,client,{role:'coach',coachId},day);
  });
  if(!choices.length&&coachClientVisible(state,client,{role:'coach',coachId:OWNER_COACH},day))return [coaches[0]];
  return choices.sort(([a,nameA],[b,nameB])=>Number(b===lead)-Number(a===lead)||nameA.localeCompare(nameB,'ru'));
}

export const isPaymentText=value=>/(?:^|[^\p{L}])(?:оплат\p{L}*|плат[её]ж\p{L}*|долг(?:а|у|и|ом)?|задолженн\p{L}*|дебитор\p{L}*|аванс\p{L}*)(?![\p{L}])/iu.test(value||'');

export function previewTaskVisible(task,{role,athleteId,coachId=OWNER_COACH}){
  if(task.deletedAt)return false;
  if(['athlete-question','athlete-wellbeing','athlete-goal-review','athlete-weekly-report','athlete-restriction-review'].includes(task.kind))return role==='superadmin'||role==='coach'&&(task.coachId||OWNER_COACH)===coachId;
  if(isAthlete(role))return task.clientId===athleteId&&task.sharedWithAthlete===true;
  if(role==='coach')return (!task.coachId||task.coachId===coachId)&&!task.payment
    &&!isPaymentText(task.title);
  return true;
}

export function previewScheduleVisible(event,client,task,{role,athleteId,coachId=OWNER_COACH}){
  if(isAthlete(role))return Boolean(athleteId&&client?.id===athleteId);
  if(role==='coach')return (event.coachId||task?.calendarEvent?.coachId||task?.coachId||OWNER_COACH)===coachId;
  return true;
}

export function calendarGroupCoach(event,state){
  const name=normalizeSearch(event.coachName);
  if(!name)return null;
  const candidates=previewCoaches(state);
  const exact=candidates.filter(([,label])=>normalizeSearch(label)===name||
    normalizeSearch(label.split(/\s+/u).reverse().join(' '))===name);
  const matches=exact.length?exact:candidates.filter(([,label])=>label.split(/\s+/u).some(part=>normalizeSearch(part)===name));
  return matches.length===1?matches[0][0]:null;
}

export function groupCoach(event,state){
  const staffing=groupStaffing(state,event);
  const responsible=staffing?.draftCoachId||staffing?.coachId;
  if(responsible){
    const choice=previewCoaches(state).find(([id])=>coachContact(state,id)?.id===responsible);
    return choice?.[0]??null;
  }
  return calendarGroupCoach(event,state);
}

export function previewGroupScheduleVisible(event,state,{role,coachId=OWNER_COACH}){
  return role==='superadmin'||role==='coach'&&groupCoach(event,state)===coachId;
}

export function previewTrainingVisible(state,client,{role,athleteId,coachId=OWNER_COACH}){
  if(!available(client))return false;
  return role==='superadmin'||role==='athlete'&&client.id===athleteId&&!athleteBenefitsPaused(client)
    ||role==='coach'&&coachClientVisible(state,client,{role,coachId})&&isCoachAssigned(state,client,coachId);
}

export function sportProfilesVisible(state,client,{role,coachId=OWNER_COACH}){
  return available(client)&&(role==='superadmin'||role==='coach'&&coachClientVisible(state,client,{role,coachId})&&isCoachAssigned(state,client,coachId));
}

export function previewRoute(hash,{role,athleteId,partnerAccess=false}){
  if(isAthlete(role)){
    if(hash==='#admin'||hash.startsWith('#admin/'))return '#club';
    if(hash==='#partners'||hash.startsWith('#partners/')){
      if(!partnerAccess||/^#partners\/[^/]+\//u.test(hash))return '#club';
    }
  }
  if(!isAthlete(role)&&hash.startsWith('#todo/weekly-report/'))return '#todo';
  if(role!=='coach'&&hash==='#club/restrictions')return isAthlete(role)?'#club':'#clients';
  if(!isAthlete(role)&&hash.startsWith('#profile/'))return '#clients';
  if(!isAthlete(role)&&role!=='coach'&&(hash==='#club'||hash.startsWith('#club/')))return '#clients';
  if(hash==='#tg'&&role!=='superadmin')return '#todo';
  if(hash==='#races'&&role==='superadmin')return '#admin/races';
  if(hash==='#admin/races'&&role!=='superadmin')return role==='accountant'?'#todo':'#races';
  if(role!=='superadmin'&&hash==='#assistant')return '#todo';
  if(!isAthlete(role)&&hash==='#partners')return '#admin/partners';
  if(role!=='superadmin'&&hash.startsWith('#admin/team/'))return '#admin';
  const adminSection=hash.match(/^#admin\/([^/]+)$/u);
  if(adminSection&&!adminSections(role).some(section=>section.key===adminSection[1]))return '#admin';
  if(hash==='#todo/reimbursements'&&!hasFinance(role))return '#todo';
  if(role==='accountant'&&hash==='#races')return '#todo';
  if(hash==='#club/camps'&&!isAthlete(role))return role==='coach'?'#club':'#clients';
  if(role==='coach'&&(hash==='#account'||hash==='#todo/payments'))return '#todo';
  if(hash.startsWith('#calendar/')&&role==='coach')return '#calendar';
  if((hash==='#calendar'||hash.startsWith('#calendar/'))&&!['coach','athlete'].includes(role))return '#todo';
  if((hash==='#coach'||hash.startsWith('#coach/')||hash==='#progress'||hash.startsWith('#progress/'))&&!isAthlete(role))return '#todo';
  if(hash==='#profile'&&!isAthlete(role))return '#clients';
  if(isAthlete(role)){
    if(hash==='#todo/schedule'||hash.startsWith('#todo/schedule/'))return '#calendar';
    if(hash==='#todo/payments')return '#account';
    if(hash==='#todo/birthdays'||hash==='#todo/returns')return '#todo';
    if(hash==='#clients'||hash.startsWith('#clients/')||hash.startsWith('#client/')&&hash.split('/')[1]!==athleteId)return '#profile';
    if(hash==='#client/'+athleteId+'/training-plan')return '#calendar';
  }
  return hash;
}
