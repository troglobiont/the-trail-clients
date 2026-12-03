import { CURRENCIES } from './accounting.js';
import { localDate, validDate } from './model-utils.js';

export const DEFAULT_RECEIPT_GOAL = 50000000;
const FOREIGN_CURRENCIES = CURRENCIES.filter(currency=>currency!=='RSD');
const CACHE_KEY = 'trail-nbs-rates-v1';
const CHECK_INTERVAL = 60 * 60 * 1000;

export function receiptGoal(settings, month) {
  const record = settings?.monthlyReceiptGoals?.[month];
  const goal = typeof record==='number' ? record : record?.amount;
  return Number.isSafeInteger(goal) && goal>0 ? goal : DEFAULT_RECEIPT_GOAL;
}

export function receiptProjection(previous, growth) {
  if (!Number.isFinite(previous) || previous<=0 || !Number.isFinite(growth) || growth<-100 || growth>1000) return null;
  return Math.round(previous*(1+growth/100)/100)*100;
}

function validRate(rate, currency, today) {
  return rate?.base===currency && rate.quote==='RSD' && validDate(rate.date) && rate.date<=today
    && Number.isFinite(rate.rate) && rate.rate>0;
}

export function receiptEquivalent(amounts, rates, goal) {
  const currencies = FOREIGN_CURRENCIES.filter(currency=>amounts[currency]);
  const missing = currencies.filter(currency=>!rates[currency]);
  if (missing.length) return { missing };
  const used = currencies.map(currency=>rates[currency]);
  const converted = currencies.reduce((total,currency)=>total+amounts[currency]*rates[currency].rate,amounts.RSD??0);
  const total = currencies.length ? Math.round(converted/100)*100 : converted;
  return { total, used, remaining:Math.max(0,goal-total), percent:Math.max(0,Math.floor(total/goal*100)) };
}

export function createReceiptRates({storage,request=globalThis.fetch,now=()=>new Date()}={}) {
  let cache = {};
  try {
    const stored = JSON.parse(storage?.getItem(CACHE_KEY) || '{}');
    if (stored && typeof stored==='object' && !Array.isArray(stored)) cache = stored;
  } catch {}
  const pending = new Map();
  const attempted = new Map();
  function read() {
    const today = localDate(now());
    return Object.fromEntries(FOREIGN_CURRENCIES.flatMap(currency=>{
      const rate = cache[currency];
      return validRate(rate,currency,today) ? [[currency,rate]] : [];
    }));
  }
  async function refresh(amounts) {
    const time = now(), today = localDate(time);
    await Promise.all(FOREIGN_CURRENCIES.filter(currency=>amounts[currency]).map(currency=>{
      if (pending.has(currency)) return pending.get(currency);
      const check = attempted.get(currency);
      if (check?.day===today && time-check.at<CHECK_INTERVAL) return null;
      attempted.set(currency,{day:today,at:time.getTime()});
      const lookup = async () => {
        try {
          const response = await request(`https://api.frankfurter.dev/v2/rate/${currency}/RSD?providers=nbs`,
            {signal:AbortSignal.timeout(8000),credentials:'omit'});
          if (!response.ok) return;
          const rate = await response.json();
          if (!validRate(rate,currency,today) || cache[currency]?.date>rate.date) return;
          cache[currency] = {base:currency,quote:'RSD',date:rate.date,rate:rate.rate};
          storage?.setItem(CACHE_KEY,JSON.stringify(cache));
        } catch {} // Keep the last published quote when the provider is unavailable.
      };
      const task = lookup().finally(()=>pending.delete(currency));
      pending.set(currency,task);
      return task;
    }));
    return read();
  }
  return {read,refresh};
}
