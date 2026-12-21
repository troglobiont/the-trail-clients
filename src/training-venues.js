import {id} from './model-utils.js';

export const TRAINING_VENUE='training-venue';
export const VENUE_KINDS={gym:'Зал',outside:'Улица'};
export const trainingVenues=state=>state.events.filter(entry=>entry?.type===TRAINING_VENUE);
const nameKey=name=>name.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu,' ');
const megaGym=name=>/^mega\s*gym(?:\s*central)?(?:\s+из-за погоды)?$/iu.test(name.trim());
export function canonicalTrainingLocation(location){
  if(!location)return location||'';
  const prefix=location.match(/^(зал|улица)\s*·\s*/iu);
  const name=prefix?location.slice(prefix[0].length):location;
  return megaGym(name)?(prefix?'Зал · ':'')+'Mega Gym Central':location;
}
const validName=name=>typeof name==='string'&&name.length<=120&&/^[^·\r\n]+$/u.test(name)&&Boolean(name.trim());

export function googleMapsLink(value) {
  if(typeof value!=='string'||value.length>2048)return null;
  try{
    const url=new URL(value.trim());
    if(url.protocol!=='https:'||url.username||url.password||url.port)return null;
    if(url.hostname==='maps.app.goo.gl'&&/^\/[A-Za-z0-9_-]+\/?$/u.test(url.pathname))return url.href;
    if(url.hostname==='goo.gl'&&/^\/maps\/[A-Za-z0-9_-]+\/?$/u.test(url.pathname))return url.href;
    if(/^(?:(?:www|maps)\.)?google\.(?:com|rs|ru|de|co\.uk)$/u.test(url.hostname)
      && (/^\/maps(?:\/|$)/u.test(url.pathname)
        || url.hostname.startsWith('maps.')&&url.pathname==='/'&&['q','ll','cid'].some(key=>url.searchParams.has(key))))
      return url.href;
  }catch{}
  return null;
}

export function trainingVenueValues({name,kind,mapUrl}) {
  const clean=canonicalTrainingLocation(String(name??'').trim().replace(/[\t ]+/gu,' '));
  if(!validName(clean))throw Error('Укажи название места без символа «·».');
  if(!Object.hasOwn(VENUE_KINDS,kind))throw Error('Выбери зал или улицу.');
  const link=googleMapsLink(mapUrl);
  if(!link)throw Error('Вставь HTTPS-ссылку на место из Google Maps.');
  return {name:clean,kind,mapUrl:link};
}

export function saveTrainingVenue(state,values,venueId) {
  const fields=trainingVenueValues(values);
  const venues=trainingVenues(state);
  const before=venueId&&venues.find(entry=>entry.id===venueId);
  if(venueId&&!before)throw Error('Место уже изменилось. Открой его заново.');
  if(before&&fields.kind!==before.kind)throw Error('Для другого типа площадки добавь отдельное место.');
  const key=nameKey(fields.name);
  const duplicate=venues.find(entry=>entry.id!==venueId&&[entry.name,...entry.aliases].some(name=>nameKey(name)===key));
  if(duplicate){
    if(!before&&duplicate.kind===fields.kind&&duplicate.mapUrl===fields.mapUrl&&nameKey(duplicate.name)===key)return duplicate;
    throw Error('Это название уже есть в списке мест. Выбери его или уточни название.');
  }
  if(before&&Object.keys(fields).every(field=>fields[field]===before[field]))return before;
  const aliases=(before?.aliases??[]).filter(name=>nameKey(name)!==key);
  if(before&&nameKey(before.name)!==key)aliases.push(before.name);
  const now=new Date().toISOString();
  const entry={...fields,id:before?.id??id(TRAINING_VENUE),type:TRAINING_VENUE,aliases,
    at:before?.at??now,updatedAt:now};
  if(before)state.events[state.events.indexOf(before)]=entry;
  else state.events.push(entry);
  return entry;
}

export function venueForLocation(state,location) {
  if(!location)return null;
  const prefix=location.match(/^(зал|улица)\s*·\s*/iu);
  const kind=prefix?.[1].toLowerCase()==='зал'?'gym':prefix?'outside':null;
  const rawName=prefix?location.slice(prefix[0].length):location;
  const name=nameKey(canonicalTrainingLocation(rawName));
  const matches=trainingVenues(state).filter(entry=>
    (!kind||entry.kind===kind)&&[entry.name,...entry.aliases].some(value=>nameKey(canonicalTrainingLocation(value))===name));
  return matches.length===1?matches[0]:null;
}

export const venueLocation=(venue,personal)=>personal?VENUE_KINDS[venue.kind]+' · '+venue.name:venue.name;

export function validateTrainingVenues(state) {
  for(const entry of trainingVenues(state)){
    if(!/^training-venue-[a-z0-9-]{1,160}$/u.test(entry.id)||!validName(entry.name)
      ||!Object.hasOwn(VENUE_KINDS,entry.kind)||!googleMapsLink(entry.mapUrl)
      ||!Array.isArray(entry.aliases)||!entry.aliases.every(validName)
      ||!Number.isFinite(Date.parse(entry.at))||!Number.isFinite(Date.parse(entry.updatedAt)))
      throw Error('Некорректное место тренировки.');
  }
}
