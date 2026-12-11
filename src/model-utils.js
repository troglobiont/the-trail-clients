export const TIMEZONE = 'Europe/Belgrade';
export const id = prefix => prefix + '-' + crypto.randomUUID();

export function normalizeSearch(text){const map={а:'a',б:'b',в:'v',г:'g',д:'d',е:'e',ё:'e',ж:'zh',з:'z',и:'i',й:'i',к:'k',л:'l',м:'m',н:'n',о:'o',п:'p',р:'r',с:'s',т:'t',у:'u',ф:'f',х:'h',ц:'ts',ч:'ch',ш:'sh',щ:'shch',ъ:'',ы:'y',ь:'',э:'e',ю:'yu',я:'ya'};return String(text||'').toLowerCase().replace(/[а-яё]/g,c=>map[c]).normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/kh/g,'h').replace(/ya|ia/g,'a').replace(/iy|ii|yi|y|j/g,'i').replace(/[^a-z0-9]/g,'');}

export function localDate(at = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(at);
  const value = type => parts.find(part => part.type === type).value;
  return `${value('year')}-${value('month')}-${value('day')}`;
}

export function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T12:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function addDays(day, count) {
  if (!validDate(day) || !Number.isInteger(count)) throw Error('Некорректная дата');
  const date = new Date(day + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}
