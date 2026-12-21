import {accounting,activeService,servicePackage} from './accounting.js';
import {localDate} from './model-utils.js';
import {broadcastGroups} from './telegram-groups.js';
import {normalizeClientCity} from './client-details.js';

const validKey=value=>typeof value==='string'&&/^[-a-zA-Z0-9_]{1,180}$/u.test(value)&&!['__proto__','constructor','prototype'].includes(value);
const uniqueKeys=values=>Array.isArray(values)&&values.length<=10000&&values.every(validKey)&&new Set(values).size===values.length;
const eligible=client=>client?.role==='Клиент'&&!client.mergedInto&&client.status==='Активный';

export const CLIENT_GROUP_CATEGORIES=[
  {key:'city',title:'Город',description:'Основной город из личных данных клиента, независимо от формата работы.'},
  {key:'format',title:'Формат клиентов',description:'Текущий формат из классификации клиента, включая клиентов без действующей услуги.'},
  {key:'local',title:'Очные тарифы',description:'Действующие групповые и персональные услуги. Один клиент может иметь несколько услуг.'},
  {key:'online',title:'Онлайн-тарифы',description:'Действующие услуги онлайн-ведения и TrainingPeaks.'},
  {key:'plan',title:'Отдельные планы',description:'План Gym — самостоятельный план занятий в зале.'},
  {key:'saved',title:'Сохранённые списки рассылок',description:'Состав выбирается вручную и используется также в TG.'}
];

export const emptyPartnerAccess=()=>({groupIds:[],clientIds:[],excludedClientIds:[]});
export function validPartnerAccess(access){
  return !!access&&uniqueKeys(access.groupIds)&&uniqueKeys(access.clientIds)&&uniqueKeys(access.excludedClientIds);
}

function cityGroupName(value){
  const city=normalizeClientCity(value);
  return /^новосибирск(?:,\s*академ)?$/iu.test(city)?'Новосибирск':city;
}
function cityGroupId(name){
  if(name==='Белград')return 'city-belgrade';
  const key=name.toLocaleLowerCase('ru'),encoded=btoa(String.fromCharCode(...new TextEncoder().encode(key)))
    .replaceAll('+','-').replaceAll('/','_').replace(/=+$/u,'');
  if(encoded.length<=170)return 'city-name-'+encoded;
  let hash=14695981039346656037n;
  for(const byte of new TextEncoder().encode(key))hash=BigInt.asUintN(64,(hash^BigInt(byte))*1099511628211n);
  return 'city-name-long-'+hash.toString(16);
}

export function partnerAudienceGroups(state,day=localDate()){
  const clients=Object.values(state.clients).filter(eligible);
  const activeIds=new Set(clients.map(client=>client.id));
  const services=Object.values(accounting(state).services).filter(service=>activeIds.has(service.clientId)&&!service.oneOff&&activeService(service,day));
  const idsFor=predicate=>[...new Set(services.filter(predicate).map(service=>service.clientId))];
  const byFormat=value=>clients.filter(client=>(client.currentFormat||client.format||'Уточнить')===value).map(client=>client.id);
  const byPackage=value=>idsFor(service=>servicePackage(service)===value);
  const byCity=predicate=>clients.filter(client=>predicate(cityGroupName(client.profile?.city))).map(client=>client.id);
  const cities=new Map();
  for(const client of Object.values(state.clients)){
    if(client.role!=='Клиент'||client.mergedInto)continue;
    const title=cityGroupName(client.profile?.city);if(!title)continue;
    const key=cityGroupId(title);
    if(!cities.has(key))cities.set(key,{id:key,title,category:'legacy',clientIds:[]});
    if(activeIds.has(client.id)){const city=cities.get(key);city.category='city';city.clientIds.push(client.id);}
  }
  if(!cities.has('city-belgrade'))cities.set('city-belgrade',{id:'city-belgrade',title:'Белград',category:'legacy',clientIds:[]});
  for(const partner of Object.values(state.partners||{}))for(const key of partner.access?.groupIds||[]){
    if(key.startsWith('city-name-')&&!cities.has(key))cities.set(key,{id:key,title:'Город · нет активных клиентов',category:'legacy',clientIds:[]});
  }
  const unknown=byCity(city=>!city);
  const cityGroups=[...cities.values()].sort((a,b)=>Number(b.id==='city-belgrade')-Number(a.id==='city-belgrade')||a.title.localeCompare(b.title,'ru'));
  return [
    {id:'tariff-all-active',title:'Все активные',category:'all',clientIds:[...activeIds]},
    ...cityGroups,
    {id:'city-other',title:'Другие города',category:'legacy',clientIds:byCity(city=>!!city&&city!=='Белград')},
    {id:'city-unknown',title:'Город не указан',category:unknown.length?'city':'legacy',clientIds:unknown},
    {id:'format-local',title:'Очно',category:'format',clientIds:byFormat('Очно')},
    {id:'format-online',title:'Дистанционно',category:'format',clientIds:byFormat('Дистанционно')},
    {id:'tariff-in-person',title:'Все очные услуги',category:'local',clientIds:idsFor(service=>['belgrade','personal'].includes(service.kind))},
    {id:'tariff-belgrade-group',title:'Групповые',category:'local',clientIds:idsFor(service=>service.kind==='belgrade')},
    {id:'tariff-personal',title:'Все персональные',category:'local',clientIds:idsFor(service=>service.kind==='personal')},
    {id:'tariff-personal-gym',title:'Зал',category:'local',clientIds:idsFor(service=>service.kind==='personal'&&service.place==='Зал')},
    {id:'tariff-personal-outside',title:'Улица',category:'local',clientIds:idsFor(service=>service.kind==='personal'&&service.place==='Улица')},
    {id:'tariff-online',title:'Все онлайн-услуги',category:'online',clientIds:idsFor(service=>service.block==='online')},
    {id:'tariff-online-basic',title:'Онлайн-ведение',category:'online',clientIds:byPackage('online')},
    {id:'tariff-online-premium',title:'Премиум',category:'online',clientIds:byPackage('coaching')},
    {id:'tariff-trainingpeaks',title:'TrainingPeaks',category:'online',clientIds:byPackage('trainingpeaks')},
    {id:'tariff-gym-plan',title:'План Gym',category:'plan',clientIds:byPackage('gym')},
    ...broadcastGroups(state).map(group=>({id:'audience-'+group.id,title:group.title,category:'saved',clientIds:group.clientIds.filter(id=>activeIds.has(id))})),
    // Previous access rules keep their exact audience when opened or saved again.
    {id:'format-unknown',title:'Формат уточняется',category:'legacy',clientIds:byFormat('Уточнить')},
    {id:'tariff-belgrade',title:'Белград · прежний набор (с Планом Gym)',category:'legacy',clientIds:idsFor(service=>['belgrade','personal'].includes(service.block))}
  ];
}

export function partnerAccessClients(state,access,day=localDate(),groups=partnerAudienceGroups(state,day)){
  if(!validPartnerAccess(access))return [];
  const selected=new Set(access.clientIds),excluded=new Set(access.excludedClientIds),groupIds=new Set(access.groupIds);
  for(const group of groups)if(groupIds.has(group.id))for(const clientId of group.clientIds)selected.add(clientId);
  return Object.values(state.clients).filter(client=>eligible(client)&&selected.has(client.id)&&!excluded.has(client.id))
    .sort((a,b)=>a.name.localeCompare(b.name,'ru'));
}

export function athleteCanSeePartner(state,partner,client,day=localDate()){
  return !!partner&&!partner.archivedAt&&eligible(client)&&partnerAccessClients(state,partner.access,day).some(person=>person.id===client.id);
}

export function athleteVisiblePartners(state,client,day=localDate()){
  if(!eligible(client))return [];
  const groups=partnerAudienceGroups(state,day);
  return Object.values(state.partners||{}).filter(p=>!p.archivedAt&&partnerAccessClients(state,p.access,day,groups).some(person=>person.id===client.id))
    .sort((a,b)=>a.name.localeCompare(b.name,'ru'));
}
