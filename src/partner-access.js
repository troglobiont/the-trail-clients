import {accounting,activeService,servicePackage} from './accounting.js';
import {localDate} from './model-utils.js';
import {broadcastGroups} from './telegram-groups.js';

const validKey=value=>typeof value==='string'&&/^[-a-zA-Z0-9_]{1,180}$/u.test(value)&&!['__proto__','constructor','prototype'].includes(value);
const uniqueKeys=values=>Array.isArray(values)&&values.length<=10000&&values.every(validKey)&&new Set(values).size===values.length;
const eligible=client=>client?.role==='Клиент'&&!client.mergedInto&&client.status==='Активный';

export const emptyPartnerAccess=()=>({groupIds:[],clientIds:[],excludedClientIds:[]});
export function validPartnerAccess(access){
  return !!access&&uniqueKeys(access.groupIds)&&uniqueKeys(access.clientIds)&&uniqueKeys(access.excludedClientIds);
}

export function partnerAudienceGroups(state,day=localDate()){
  const clients=Object.values(state.clients).filter(eligible);
  const activeIds=new Set(clients.map(client=>client.id));
  const services=Object.values(accounting(state).services).filter(service=>activeIds.has(service.clientId)&&!service.oneOff&&activeService(service,day));
  const idsFor=predicate=>[...new Set(services.filter(predicate).map(service=>service.clientId))];
  return [
    {id:'tariff-all-active',title:'Все активные',clientIds:[...activeIds]},
    {id:'tariff-belgrade',title:'Белград · все местные',clientIds:idsFor(service=>['belgrade','personal'].includes(service.block))},
    {id:'tariff-belgrade-group',title:'Белград · группа',clientIds:idsFor(service=>service.kind==='belgrade')},
    {id:'tariff-personal',title:'Белград · персональные',clientIds:idsFor(service=>service.kind==='personal')},
    {id:'tariff-gym-plan',title:'План Gym',clientIds:idsFor(service=>servicePackage(service)==='gym')},
    {id:'tariff-online',title:'Онлайн',clientIds:idsFor(service=>service.block==='online')},
    ...broadcastGroups(state).map(group=>({id:'audience-'+group.id,title:'Группа · '+group.title,clientIds:group.clientIds.filter(id=>activeIds.has(id))}))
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
