import {activeService,accounting,tariffKey} from './accounting.js';
import {id,localDate} from './model-utils.js';
import {telegramPeer} from './client-details.js';

export const GROUP_EVENT='telegram-broadcast-group';
export const SHORT_NAME='{короткое_имя}';
export const MESSAGE_LIMIT=1000;

export function personalTelegramTemplate(template, shortName) {
  if (!shortName?.trim()) return template;
  return shortName.trim()+', '+template.replace(/^Привет!\s+(\p{L})/u,(_,letter)=>
    'привет, '+letter.toLocaleLowerCase('ru'));
}
const isActive=client=>client?.role==='Клиент'&&!client.mergedInto&&client.status==='Активный'&&client.engagement!=='occasional';
export const broadcastClients=state=>Object.values(state.clients).filter(isActive).sort((a,b)=>a.name.localeCompare(b.name,'ru'));
export const broadcastGroups=state=>state.events.filter(event=>event.type===GROUP_EVENT).sort((a,b)=>a.title.localeCompare(b.title,'ru'));

export function belgradeGroupIds(state,today=localDate()){
  const billed=new Set(Object.values(accounting(state).services).filter(service=>tariffKey(service)==='belgrade'&&
    !service.oneOff&&activeService(service,today)).map(service=>service.clientId));
  return broadcastClients(state).filter(client=>(client.currentFormat||client.format)==='Очно'&&billed.has(client.id)).map(client=>client.id);
}

export function saveBroadcastGroup(state,previous,{title,clientIds}){
  title=title.trim();
  const members=[...new Set(clientIds)];
  if(!title||title.length>60||!members.length||members.some(key=>!Object.hasOwn(state.clients,key)))throw Error('Укажи название и участников');
  if(broadcastGroups(state).some(group=>group.id!==previous?.id&&group.title.toLocaleLowerCase('ru')===title.toLocaleLowerCase('ru')))
    throw Error('Группа с таким названием уже есть');
  const index=previous?state.events.findIndex(entry=>entry.id===previous.id&&entry.type===GROUP_EVENT):-1;
  if(previous&&(index<0||state.events[index].at!==previous.at))throw Error('Группа изменилась. Открой её заново');
  const group={id:previous?.id??id('telegram-group'),type:GROUP_EVENT,title,clientIds:members,at:new Date().toISOString()};
  if(index<0)state.events.push(group);else state.events[index]=group;
  return group;
}

export function broadcastPreview(state,group,excluded,template,custom={}){
  const claimed=new Set();
  return [...new Set(group.clientIds)].flatMap(clientId=>{
    const client=state.clients[clientId];
    if(!isActive(client))return [];
    const binding=client.telegram;
    const addressing=client.telegramAddressing;
    const special=addressing?.language==='sr-Latn';
    const shortName=addressing?.shortName;
    const source=special?(custom[clientId]??''):template;
    const original=source.trim();
    const text=original.split(SHORT_NAME).join(shortName||'');
    const hasMessage=Boolean(original)&&original!==SHORT_NAME&&original!==SHORT_NAME+',';
    const linked=telegramPeer(binding?.peerId)&&telegramPeer(binding?.accountPeerId)&&binding.peerId!==binding.accountPeerId;
    const duplicate=linked&&claimed.has(binding.peerId);
    if(linked)claimed.add(binding.peerId);
    const problem=excluded.has(clientId)?'Исключён из этой отправки':!linked?'Нужна подтверждённая личная привязка':
      duplicate?'Этот чат уже есть в списке':special&&!source.trim()?'Нужен отдельный текст на сербском':
      !hasMessage?'Введи текст':source.includes(SHORT_NAME)&&!shortName?'Укажи короткое имя':
      text.length>MESSAGE_LIMIT?'Сообщение слишком длинное':null;
    return [{client,special,text,problem,linked,excluded:excluded.has(clientId)}];
  });
}
