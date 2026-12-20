import {telegramPeer} from './client-details.js';
import {isTeamMember} from './team.js';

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
export function sortTelegramDialogs(people,summaryFor){
  return [...people].sort((a,b)=>telegramDialogTime(b,summaryFor(b))-telegramDialogTime(a,summaryFor(a))||a.name.localeCompare(b.name,'ru'));
}
