import {telegramPeer} from './client-details.js';
import {isTeamMember} from './team.js';
import {clientSection} from './core.js';
import {activeService,clientServices,tariffKey} from './accounting.js';
import {localDate} from './model-utils.js';

export function telegramDialogPerson(person){
  return Boolean(person&&!person.mergedInto&&(person.role==='Клиент'||isTeamMember(person)));
}
export function linkedTelegramPeople(state){
  return Object.values(state.clients).filter(person=>telegramDialogPerson(person)&&telegramPeer(person.telegram?.peerId));
}
export function telegramDialogPeers(state,account){
  return [...new Set(linkedTelegramPeople(state).filter(person=>person.telegram.accountPeerId===account).map(person=>person.telegram.peerId))];
}
export function telegramUnread(summary){
  return Number.isSafeInteger(summary?.unread)&&summary.unread>0?summary.unread:0;
}
export function telegramDialogTime(person,summary){
  const activity=person.telegramActivity?.peerId===person.telegram?.peerId?person.telegramActivity?.at:null;
  const contact=person.lastContact?.channel==='Telegram'?person.lastContact.at:null;
  return summary?.last?.date*1000||Date.parse(activity)||Date.parse(contact)||0;
}
export function telegramContactDays(person,summary,today=localDate()){
  const message=summary?.last;
  const activity=person.telegramActivity?.peerId===person.telegram?.peerId?person.telegramActivity?.at:null;
  const contact=person.lastContact?.channel==='Telegram'?person.lastContact.at:null;
  const times=[message?.status==='sent'?message.date*1000:0,Date.parse(activity),Date.parse(contact)]
    .filter(value=>Number.isFinite(value)&&value>0);
  if(!times.length)return null;
  const day=localDate(new Date(Math.max(...times)));
  return Math.max(0,Math.round((Date.parse(today)-Date.parse(day))/86400000));
}
export function sortTelegramDialogs(people,summaryFor,{oldestFirst=false}={}){
  return [...people].sort((a,b)=>(oldestFirst?-1:1)*(telegramDialogTime(b,summaryFor(b))-telegramDialogTime(a,summaryFor(a)))||a.name.localeCompare(b.name,'ru'));
}

export const TELEGRAM_CHAT_SCOPES=[['active','Активные'],['all','Все'],['unread','Непрочитанные'],
  ['paused','На паузе'],['pending','Ожидают / уточнить'],['occasional','Разовые'],['archive','Архив'],['team','Команда']];
export const TELEGRAM_CHAT_SEGMENTS=[['all','Все форматы'],['group','Группа'],['online','Онлайн'],['personal','Персональные'],['gym','Зал'],['outside','Улица']];

export function telegramChatSegments(state,person,today=localDate()){
  if(person.role!=='Клиент')return [];
  const services=clientServices(state,person.id).filter(service=>!service.oneOff&&activeService(service,today));
  const tariffs=new Set(services.map(tariffKey)),format=person.currentFormat||person.format;
  const gym=tariffs.has('personal-gym')||!services.length&&person.personal==='gym';
  const outside=tariffs.has('personal-outside')||!services.length&&person.personal==='outside';
  return [
    (tariffs.has('belgrade')||!services.length&&person.group==='Да'&&format==='Очно')&&'group',
    (format==='Дистанционно'||['online','coaching','trainingpeaks'].some(key=>tariffs.has(key)))&&'online',
    (gym||outside)&&'personal',gym&&'gym',outside&&'outside'
  ].filter(Boolean);
}

export function matchesTelegramChat(state,person,{scope='active',segment='all',summary,today=localDate()}={}){
  if(!telegramDialogPerson(person))return false;
  const category=clientSection(person);
  const matchesScope=scope==='all'||scope==='unread'&&telegramUnread(summary)>0||scope===category;
  return matchesScope&&(segment==='all'||telegramChatSegments(state,person,today).includes(segment));
}
