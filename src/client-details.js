import clubCalendar from './data/club-races-2027.json' with { type: 'json' };
import existingRaceDetails from './data/existing-race-details-2027.json' with { type: 'json' };
import { addDays, localDate, validDate } from './model-utils.js';

export const GOAL_TYPES = { race:'Старт', regularity:'Активность и привычки', fitness:'Здоровье и физическая форма', community:'Клуб и совместные тренировки', other:'Другое' };
export const goalType = value => ({ activity:'regularity', weight:'fitness', social:'community', camp:'community' }[value] || value);
export const RACE_STAGES = { choosing:'Подбираем старт', selected:'Старт выбран', registered:'Зарегистрирован' };
const optional = (v, limit) => typeof v === 'string' && v.length <= limit;
const idKey = value => typeof value === 'string' && /^race-[\p{L}\p{N}-]{1,130}$/u.test(value);
export const telegramUsername = value => /^[a-z][a-z0-9_]{4,31}$/i.test(value || '');
export const telegramPeer = value => /^[1-9]\d{0,18}$/.test(value || '');

export function telegramLink(binding) {
  return telegramUsername(binding?.username) ? 'https://t.me/' + binding.username : '';
}

export function normalizeTelegramUsername(value) {
  const username = String(value || '').trim()
    .replace(/^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/([^/?#]+)\/?(?:[?#].*)?$/i,'$1').replace(/^@/,'');
  return telegramUsername(username) && !/^(?:addemoji|addlist|addstickers|addtheme|auction|confirmphone|contact|giftcode|invite|joinchat|login|privacy|proxy|settings|share|socks)$/i.test(username)
    ? username : undefined;
}

export function profileTelegramUsername(client) {
  return [client.telegram?.username,client.profile?.telegram,client.telegramHint].map(normalizeTelegramUsername).find(Boolean);
}

export function profileContactValues(client) {
  const username=profileTelegramUsername(client);
  return {...client.profile,telegram:username?'@'+username:client.profile?.telegram||''};
}

export function instagramProfileLink(value) {
  const username = String(value || '').trim()
    .replace(/^(?:https?:\/\/)?(?:www\.)?instagram\.com\/([^/?#]+)\/?(?:[?#].*)?$/i,'$1').replace(/^@/,'');
  return /^[a-z0-9_][a-z0-9_.]{0,29}$/i.test(username) && !username.endsWith('.') &&
    !/^(p|reel|reels|stories|explore|accounts|direct|tv)$/i.test(username) ? 'https://www.instagram.com/' + username + '/' : '';
}

export function birthdayValid(birthday) {
  return !birthday || /^\d{2}-\d{2}$/.test(birthday) && validDate('2000-' + birthday)
    || /^\d{4}-\d{2}-\d{2}$/.test(birthday) && validDate(birthday);
}

export const REQUIRED_PROFILE_FIELDS = new Set(['phone', 'email', 'city', 'profession']);

export function normalizeClientCity(value) {
  const city = String(value || '').trim().replace(/\s+/g, ' ').normalize('NFC');
  return /^(?:белград|београд|beograd|belgrade?)$/iu.test(city) ? 'Белград' : city;
}

export function setProfile(client, values, { required = false } = {}) {
  const data = {};
  for (const [key,max] of Object.entries({ phone:40, secondPhone:40, email:180, telegram:40, instagram:80, city:120, profession:160, birthday:10 })) {
    const value = key === 'city' ? normalizeClientCity(values[key]) : String(values[key] || '').trim();
    if (!optional(value,max)) throw Error('Слишком длинное значение');
    if (value) data[key] = value;
  }
  for (const [key,label] of [['phone','основной местный телефон'],['secondPhone','дополнительный телефон']]) {
    const number = data[key];
    if (!number || number === '+') {
      delete data[key];
      continue;
    }
    if (!/^\+[1-9][\d ()-]*$/.test(number) || !/^\+[1-9]\d{5,14}$/.test(number.replace(/[ ()-]/g,''))) {
      throw Error('Укажи ' + label + ' с кодом страны, например +381');
    }
  }
  if (required) {
    if (!data.phone) throw Error('Укажи основной местный телефон');
    if (!data.email) throw Error('Укажи email');
    if (!data.city) throw Error('Укажи основной город');
    if (!data.profession) throw Error('Укажи профессию');
    if (!data.birthday) throw Error('Укажи день и месяц рождения');
  }
  if (data.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) throw Error('Проверь email');
  if (!birthdayValid(data.birthday) || data.birthday?.length === 10 && (data.birthday < '1900-01-01' || data.birthday > localDate())) {
    throw Error('Проверь дату рождения');
  }
  client.profile = data;
}

export function birthdayReminders(state, today = localDate(), days = 14, scope = 'active') {
  const horizon = addDays(today,days), output = [];
  const completed = new Set(state.events.filter(event=>event.type==='birthday-greeted').map(event=>event.clientId+'|'+event.day));
  for (const client of Object.values(state.clients)) {
    const birthday = client.profile?.birthday;
    const active = client.role === 'Клиент' && client.status === 'Активный';
    if (!birthday || !birthdayValid(birthday) || client.mergedInto || (scope === 'active') !== active) continue;
    const monthDay = birthday.slice(-5);
    for (let year = Number(today.slice(0,4)); year <= Number(horizon.slice(0,4)); year++) {
      const day = year + '-' + monthDay;
      if (validDate(day) && today <= day && day <= horizon && !completed.has(client.id+'|'+day)) output.push({ client, day });
    }
  }
  return output.sort((a,b) => a.day.localeCompare(b.day) || a.client.name.localeCompare(b.client.name,'ru'));
}

export function birthdayGreeting(client) {
  const username = profileTelegramUsername(client);
  const name = client.name.trim().split(/\s+/)[1] || client.name.trim();
  return [username&&'@'+username,name+', с днём рождения! 🎉\n\nПусть в новом году будет больше любимых маршрутов, хорошей компании и пробежек в удовольствие!']
    .filter(Boolean).join('\n');
}

export function pingActivity(client) {
  const contactAt = client.lastContact?.at;
  const openedAt = client.telegramOpenedAt;
  const contact = Date.parse(contactAt);
  const opened = Date.parse(openedAt);
  if (Number.isFinite(opened) && (!Number.isFinite(contact) || opened > contact)) {
    return {at:openedAt,time:opened,kind:'telegram-opened'};
  }
  return Number.isFinite(contact) ? {at:contactAt,time:contact,kind:'contact'} : null;
}

export function telegramReminders(state, today = localDate()) {
  return Object.values(state.clients).flatMap(client => {
    const { days, since } = client.telegramCheck || {};
    if (!Number.isInteger(days) || days < 1 || days > 365 || !validDate(since) || !client.telegram?.peerId
        || client.mergedInto || client.status !== 'Активный' || client.role !== 'Клиент') return [];
    const opened = client.telegramOpenedAt ? localDate(new Date(client.telegramOpenedAt)) : since;
    const day = addDays(opened > since ? opened : since,days);
    return day <= today ? [{ client, day }] : [];
  });
}

export function setTraining(client, values) {
  const data = {...client.training};
  const limits = { height:[30,300], weight:[10,500], maxHr:[30,250], restHr:[20,160], lthr:[30,250] };
  for (const [key,[min,max]] of Object.entries(limits)) {
    if (!Object.hasOwn(values,key)) continue;
    if (values[key] === '' || values[key] == null) {delete data[key];continue;}
    const value = Number(values[key]);
    if (!Number.isFinite(value) || value < min || value > max || (key.endsWith('Hr') || key === 'lthr') && !Number.isInteger(value)) throw Error('Проверь числовые данные тренировки');
    data[key] = value;
  }
  if (values.date && !validDate(values.date)) throw Error('Проверь дату');
  for(const key of ['date','status','source'])if(Object.hasOwn(values,key)){
    if(values[key])data[key]=String(values[key]).trim().slice(0,180);else delete data[key];
  }
  client.training = data;
}

const raceSlug = value => String(value || '').normalize('NFD').toLowerCase()
  .replace(/\p{M}+/gu,'').replace(/[^\p{L}\p{N}]+/gu,'-').replace(/^-|-$/g,'');
const clubRaces = clubCalendar.map(race => ({
  ...race, id:'race-club-'+race.date.slice(0,4)+'-'+raceSlug(race.name),
  recommended:race.recommended!==false, distances:race.distances||[]
}));
const raceDatesMatch = (a,b) => a.date.length===7 || b.date.length===7
  ? a.date.slice(0,7)===b.date.slice(0,7)
  : a.date<=(b.endDate||b.date) && b.date<=(a.endDate||a.date);
export function sameRace(a,b) {
  return raceSlug(a.name)===raceSlug(b.name) && raceDatesMatch(a,b)
    && (!a.place || !b.place || raceSlug(a.place)===raceSlug(b.place));
}

function sameClubEdition(club,race) {
  // OCC, CCC and TDS are distances at the same Mont-Blanc event.
  const name = /^\s*(?:OCC|CCC|TDS)(?:\s+20\d{2})?\s*$/i.test(race.name) ? 'UTMB Mont-Blanc' : race.name;
  return sameRace(club,{...race,name});
}

export function raceCategory(race) {
  const location = race.place || '';
  const name = raceSlug(race.name);
  const inSerbia = /\b(?:serbia|beograd|belgrade|novi-sad)\b/.test(raceSlug(location))
    || /сербия|белград|нови-сад/i.test(location) || /belgrade|beograd|белград/.test(name);
  const abroad = /хорватия|черногория|босния|испания|франция|таиланд|тайланд|croatia|montenegro|bosnia|spain|france|thailand/i.test(location)
    || /(?:utmb-nice|antalya|kackar|barcelona)/.test(name);
  const region = race.region || (inSerbia ? 'serbia' : abroad ? 'abroad' : '');
  const discipline = race.discipline || (/trail|utmb|тре[ий]л/.test(name) ? 'Трейл' : /marathon|maraton|марафон/.test(name) ? 'Шоссе' : '');
  return {region,discipline,significant:!!race.significant || /(?:^|-)utmb(?:-|$)/.test(name)};
}

export function raceCatalog(state,{ includeRecommended=false }={}) {
  const races = new Map(includeRecommended ? clubRaces.map(race=>[race.id,race]) : []);
  for (const event of state.events) {
    if (event.type !== 'race-defined' || !event.race) continue;
    const recorded = event.race;
    const details = existingRaceDetails[recorded.name]?.[recorded.date];
    const race = details ? {...recorded,...details,
      distances:[...new Set([...(details.distances||[]),...(recorded.distances||[])])]} : recorded;
    const club = includeRecommended && clubRaces.find(r=>r.id===race.id||sameClubEdition(r,race));
    if (club) {
      const entry = races.get(club.id);
      const knownDistances = [...new Set([...entry.distances,...(race.distances||[])])];
      races.set(club.id,{...entry, aliases:[...new Set([...(entry.aliases||[]),race.id])], distances:knownDistances});
    } else races.set(race.id,race);
  }
  const sortDate = race => race.date.length===7 ? race.date+'-99' : race.date;
  return [...races.values()].sort((a,b) => sortDate(a).localeCompare(sortDate(b)) || a.name.localeCompare(b.name,'ru'));
}

export function raceById(state,id) {
  return raceCatalog(state,{includeRecommended:true}).find(r=>r.id===id||r.aliases?.includes(id));
}

export function raceDefinition(values) {
  const name = String(values.name || '').trim().replace(/\s+/g,' ');
  const place = String(values.place || '').trim().replace(/\s+/g,' ');
  const date = values.date;
  const slug = raceSlug(name);
  if (!slug || name.length > 120 || place.length > 160 || !validDate(date)) throw Error('Укажи название и дату старта');
  const { region,discipline } = values;
  return { id:'race-' + date + '-' + [slug,raceSlug(place)].filter(Boolean).join('-').slice(0,115), name, date, ...(place ? {place} : {}),
    ...(['serbia','abroad'].includes(region) && {region}), ...(['Трейл','Шоссе'].includes(discipline) && {discipline}) };
}

export function raceGoal(state, values) {
  const type = goalType(values.type) || '';
  if (type && !Object.hasOwn(GOAL_TYPES,type)) throw Error('Проверь тип цели');
  if (type !== 'race') return { type:type || null, raceStage:null, raceId:null, distance:null };
  const raceStage = values.raceStage || 'choosing', raceId = values.raceId || null;
  const distance = String(values.distance || '').trim();
  if (!Object.hasOwn(RACE_STAGES,raceStage) || distance.length > 45) throw Error('Проверь параметры старта');
  if (raceId && (!idKey(raceId) || !raceById(state,raceId))) throw Error('Выбери старт из списка');
  if (!raceId && raceStage !== 'choosing') throw Error('Выбери конкретный старт');
  return { type, raceStage, raceId:raceId ? raceById(state,raceId).id : null, distance:distance || null };
}

export function raceParticipants(state, reference, distance = '') {
  const race = typeof reference === 'string' ? raceById(state,reference) : reference;
  const keys = new Set([typeof reference==='string'&&reference,race?.id,...(race?.aliases||[])].filter(Boolean));
  const byClient = new Map();
  for (const goal of Object.values(state.goals)) {
    const client = state.clients[goal.clientId];
    if (!client || client.mergedInto || goal.deletedAt || !keys.has(goal.raceId)
        || !['selected','registered'].includes(goal.raceStage)
        || !['Желание клиента','Согласовано'].includes(goal.status)
        || distance && goal.distance !== distance) continue;
    const existing = byClient.get(client.id);
    if (!existing || goal.raceStage === 'registered' && existing.raceStage !== 'registered') byClient.set(client.id, goal);
  }
  return [...byClient.values()].sort((a,b) => state.clients[a.clientId].name.localeCompare(state.clients[b.clientId].name,'ru'));
}
