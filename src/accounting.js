import { addDays, id, localDate, validDate } from './model-utils.js';

export const SERVICES = {
  belgrade: 'Группа Белграда', online: 'Онлайн-ведение',
  coaching: 'Премиум онлайн', personal: 'Персональная тренировка'
};
export const PACKAGES = { ...SERVICES, gym:'План Gym', trainingpeaks:'TrainingPeaks' };
export const packageKind = key => key === 'gym' || key === 'trainingpeaks' ? 'coaching' : key;
export const servicePackage = service => service.package || service.kind;
export const TARIFF_LABELS = { belgrade:'Группа', 'personal-gym':'Зал', 'personal-outside':'Улица',
  online:'Онлайн', coaching:'Премиум', gym:'План Gym', trainingpeaks:'TrainingPeaks' };
export const tariffKey = service => service.kind === 'personal' ? service.place === 'Зал' ? 'personal-gym' : 'personal-outside' : servicePackage(service);
export const tariffLabel = service => TARIFF_LABELS[tariffKey(service)];
export function tariffTerms(key) {
  if (!Object.hasOwn(TARIFF_LABELS, key)) return null;
  const place = {'personal-gym':'Зал', 'personal-outside':'Улица'}[key] ?? null;
  const pack = place ? 'personal' : key;
  const block = place ? 'personal' : ['belgrade','gym'].includes(key) ? 'belgrade' : 'online';
  return {kind:packageKind(pack),package:pack,place,block,currency:block==='online'?'RUB':'RSD',
    rate:key==='belgrade'?800000:null};
}
export const BLOCKS = { belgrade: 'Белград', online: 'Онлайн', personal: 'Персональные' };
export const CURRENCIES = ['RSD', 'RUB', 'EUR', 'USD'];
export const PLACES = ['Зал', 'Улица'];
export const EXPENSES = ['Оплата тренеру', 'Налоги', 'Реклама', 'Прочее'];
export const MOVEMENT = { new: 'Новые', returned: 'Вернулись', paused: 'На паузе', ended: 'Завершили' };
export const DEFAULT_REMINDERS = { belgrade: 3, online: 0, personal: 0 };
const PAYMENT_GRACE_DAYS = 3;
const EMPTY = { services: {}, operations: {}, reminders: {} };
const MAX_AMOUNT = 100000000000;
const validMoney = value => Number.isSafeInteger(value) && value > 0 && value <= MAX_AMOUNT;
const validKey = key => typeof key === 'string' && /^[-a-zA-Z0-9_]{1,180}$/.test(key) && !['__proto__', 'constructor', 'prototype'].includes(key);
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const validNote = value => typeof value === 'string' && value.length <= 300;
const validReminder = days => Number.isInteger(days) && days >= 0 && days <= 30;
const validPaymentDay = day => Number.isInteger(day) && day >= 1 && day <= 31;
const validMonth = value => typeof value === 'string' && /^\d{4}-\d{2}$/.test(value) && validDate(value + '-01');
const objectMap = value => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length <= 50000;
export const DEBT_ADJUSTMENT = 'account-debt-adjustment';
export const REIMBURSEMENT = 'account-reimbursement';
export const REIMBURSEMENT_RECEIPT = 'account-reimbursement-receipt';
export const ADVANCE_SCOPES = {personal:'На персональные', any:'На любые услуги'};
export const DEBT_METHODS = { waive:'Списано', offset:'Зачтено' };
export const REIMBURSEMENT_STATUSES = { open:'К возмещению', billed:'Предъявлено', paid:'Возмещено', void:'Отменено' };
export const isAccountEvent = entry => [DEBT_ADJUSTMENT,REIMBURSEMENT,REIMBURSEMENT_RECEIPT].includes(entry?.type);

function validServicePauses(pauses) {
  return Array.isArray(pauses) && pauses.every((pause,i) => pause && validDate(pause.from) &&
    (pause.until === null || validDate(pause.until) && pause.until > pause.from) &&
    (pause.kind === undefined || pause.kind === 'freeze' && pause.until !== null) &&
    (i === 0 || pauses[i-1].until && pauses[i-1].until <= pause.from));
}

export function amountMinor(value) {
  const normalized = String(value ?? '').trim().replace(',', '.');
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) throw Error('Укажи сумму с точностью до двух знаков');
  const [units, decimals = ''] = normalized.split('.');
  const result = Number(units) * 100 + Number(decimals.padEnd(2, '0'));
  if (!validMoney(result)) throw Error('Проверь сумму');
  return result;
}

export function money(value, currency) {
  const units = (value / 100).toLocaleString('ru-RU', { maximumFractionDigits: 2 });
  const symbols = { RUB: '₽', EUR: '€', USD: '$', RSD: 'RSD' };
  return `${units}\u00a0${symbols[currency]}`;
}

export const accounting = state => state.accounting ?? EMPTY;
function writable(state) {
  return state.accounting ??= { services: {}, operations: {}, reminders: {} };
}

function checkService(state, service) {
  const { clientId, kind, block, startsOn, endsOn, currency, rate, day, reminder, place } = service;
  if (!validKey(clientId) || !has(state.clients, clientId) || !has(SERVICES, kind) || !has(BLOCKS, block)) throw Error('Выбери клиента, услугу и раздел учёта');
  if (!validDate(startsOn) || (endsOn !== null && (!validDate(endsOn) || endsOn < addDays(startsOn,-1)))) throw Error('Проверь период действия услуги');
  if (service.pauses !== undefined && (service.oneOff || !validServicePauses(service.pauses) ||
      kind === 'personal' && service.pauses.some(pause=>pause.kind==='freeze'))) throw Error('Проверь даты паузы услуги');
  if (service.returnState !== undefined) {
    const { from, previous } = service.returnState ?? {};
    if (kind !== 'personal' || service.oneOff || !validDate(from) || from < startsOn || (previous !== null &&
        (!previous || !validServicePauses(previous.pauses) || (previous.endsOn !== null &&
          (!validDate(previous.endsOn) || previous.endsOn < addDays(startsOn,-1)))))) throw Error('Проверь дату возврата услуги');
  }
  if (!CURRENCIES.includes(currency) || !validMoney(rate)) throw Error('Проверь тариф и валюту');
  const key = servicePackage(service);
  if (!has(PACKAGES, key) || packageKind(key) !== kind) throw Error('Проверь пакет');
  if (kind === 'personal') {
    if (day !== null || reminder !== false || !PLACES.includes(place)) throw Error('Выбери место занятия');
    if (service.openingCredit && (!validMoney(service.openingCredit.amount) || !validDate(service.openingCredit.date))) throw Error('Проверь остаток аванса');
  } else if (!validPaymentDay(day) || typeof reminder !== 'boolean' || place !== null) {
    throw Error('Укажи день оплаты от 1 до 31');
  } else if ([service.billingFrom, service.coveredThrough].some(month => month != null && !validMonth(month))) {
    throw Error('Проверь месяц начисления или предоплаты');
  }
  if (service.billingSwitch !== undefined) {
    const {month,mode} = service.billingSwitch ?? {};
    if (kind === 'personal' || !endsOn || !validMonth(month) || addDays(endsOn,1).slice(0,7) !== month ||
        !['replace','keep'].includes(mode)) throw Error('Проверь месяц смены тарифа');
  }
  if (service.paymentDays !== undefined && (kind === 'personal' || !objectMap(service.paymentDays) ||
      Object.entries(service.paymentDays).some(([period,value]) => !validMonth(period) || !objectMap(value) ||
        !Object.keys(value).length || Object.entries(value).some(([key,day]) => !['once','from'].includes(key) || !validPaymentDay(day))))) {
    throw Error('Проверь график оплаты');
  }
  if (service.billingReviews !== undefined && (kind === 'personal' || !objectMap(service.billingReviews) ||
      Object.entries(service.billingReviews).some(([period,review]) => !validMonth(period) || !review ||
        !['charge','skip'].includes(review.decision) || !validDate(review.date) ||
        !validNote(review.note) || !review.note.trim()))) throw Error('Проверь решение по месяцу начисления');
}

export function saveService(state, values, serviceId = id('service')) {
  const book = accounting(state);
  const before = book.services[serviceId];
  const service = { ...values, id: serviceId };
  checkService(state, service);
  if (!validKey(serviceId) || state.clients[service.clientId].role !== 'Клиент') throw Error('Услуги доступны в карточке клиента');
  if (before) {
    const history = Object.values(book.operations).filter(o => linked(o, serviceId));
    const hasAdjustments = state.events.some(entry=>entry.type===DEBT_ADJUSTMENT && entry.serviceId===serviceId);
    if ((history.length || hasAdjustments) && (servicePackage(before) !== servicePackage(service)
      || ['kind', 'clientId', 'currency', 'block', 'place'].some(key => before[key] !== service[key]))) {
      throw Error('У услуги есть операции. Для нового вида, места, раздела или валюты добавь отдельную услугу');
    }
    if ((history.length || hasAdjustments) && before.kind !== 'personal' && ['startsOn', 'rate', 'day'].some(key => before[key] !== service[key])) {
      throw Error('Для новых условий заверши текущую услугу и добавь новую с нужной даты');
    }
  }
  writable(state).services[serviceId] = service;
  return service;
}

export function assignTariff(state, values) {
  if (clientServices(state,values.clientId).some(service => !service.oneOff
      && tariffKey(service)===tariffKey(values) && service.currency===values.currency
      && (!service.endsOn || service.endsOn>=values.startsOn)
      && (!values.endsOn || service.startsOn<=values.endsOn))) {
    throw Error('На этот период уже назначен такой тариф в этой валюте. Открой его условия или выбери другой период.');
  }
  return saveService(state,values);
}

function checkOperation(book, operation) {
  const { kind, date, currency, amount, note, voided } = operation;
  if (!validDate(date) || !CURRENCIES.includes(currency) || !validMoney(amount) || !validNote(note) || typeof voided !== 'boolean') throw Error('Проверь дату, валюту и сумму операции');
  if (kind === 'payment') {
    const { payer, allocations, advance } = operation;
    if (operation.sessionId !== undefined && !validKey(operation.sessionId)) throw Error('Некорректная связь с занятием');
    if (operation.sourceReceipt !== undefined) {
      const source = operation.sourceReceipt;
      if (!source || !validKey(source.rowId) || !validDate(source.date) || !CURRENCIES.includes(source.currency) ||
          !validMoney(source.amount)) throw Error('Некорректная связь с платежом из бухгалтерии');
    }
    if (!validNote(payer) || !Array.isArray(allocations) || (!allocations.length&&!advance) || allocations.length > 120) throw Error('Укажи, что покрывает оплата');
    if (advance !== undefined && (!validKey(advance?.clientId) || !has(ADVANCE_SCOPES,advance.scope) ||
        !validMoney(advance.amount))) throw Error('Проверь сумму и назначение аванса');
    if (advance?.reconciled !== undefined && (!validMoney(advance.reconciled) ||
        advance.reconciled > advance.amount || !note.trim())) throw Error('Проверь сумму и основание сверки аванса');
    let allocated = advance?.amount ?? 0;
    const targets = new Set();
    for (const allocation of allocations) {
      const { serviceId, month, part, credit } = allocation ?? {};
      const service = has(book.services, serviceId) && book.services[serviceId];
      if (!service || advance && service.clientId!==advance.clientId || !validMoney(part) || !validMoney(credit) || (currency === service.currency && part !== credit)) throw Error('Проверь распределение оплаты');
      if (service.kind === 'personal' ? month !== null : !validMonth(month)) throw Error('Укажи месяц для каждой месячной услуги');
      const target = `${serviceId}/${month}`;
      if (targets.has(target)) throw Error('Объедини суммы за одну услугу и месяц в одной строке');
      targets.add(target);
      allocated += part;
    }
    if (allocated !== amount) throw Error('Сумма распределения должна совпадать с поступлением');
  } else if (kind === 'session') {
    const service = has(book.services, operation.serviceId) && book.services[operation.serviceId];
    if (service?.kind !== 'personal' || service.currency !== currency || !PLACES.includes(operation.place)) throw Error('Выбери персональную услугу и место занятия');
    if (operation.sourceLedgerRowId !== undefined && !validKey(operation.sourceLedgerRowId)) throw Error('Некорректная связь со строкой учёта');
    if (operation.usePersonalAdvance !== undefined && typeof operation.usePersonalAdvance !== 'boolean') throw Error('Проверь зачёт аванса');
  } else if (kind === 'expense') {
    if (!EXPENSES.includes(operation.category)) throw Error('Выбери статью расхода');
    if (operation.quantity !== null && (operation.category !== 'Оплата тренеру' || !Number.isInteger(operation.quantity) || operation.quantity < 1 || !validMoney(operation.rate) || operation.quantity * operation.rate !== amount)) throw Error('Проверь число занятий и ставку тренера');
    if (operation.quantity === null && operation.rate !== null) throw Error('Укажи число занятий для расчёта по ставке');
  } else throw Error('Неизвестный вид операции');
}

export function validateAccounting(state) {
  const ids = new Set();
  for (const entry of state.events.filter(isAccountEvent)) {
    checkAccountEvent(state,entry);
    if (ids.has(entry.id)) throw Error('Запись учёта продублирована');
    ids.add(entry.id);
  }
  if (state.accounting === undefined) return;
  const book = state.accounting;
  if (!book || !objectMap(book.services) || !objectMap(book.operations) || !objectMap(book.reminders)) throw Error('Некорректные данные учёта');
  for (const [key, value] of Object.entries(book.reminders)) {
    if (!has(BLOCKS, key) || !validReminder(value)) throw Error('Некорректные настройки напоминаний');
  }
  for (const [key, service] of Object.entries(book.services)) {
    if (!validKey(key) || !service || key !== service.id) throw Error('Некорректная услуга');
    checkService(state, service);
  }
  for (const [key, operation] of Object.entries(book.operations)) {
    if (!validKey(key) || !operation || key !== operation.id) throw Error('Некорректная операция');
    checkOperation(book, operation);
    if (operation.advance && state.clients[operation.advance.clientId]?.role!=='Клиент') throw Error('Клиент аванса не найден');
  }
}

function checkAccountEvent(state, entry) {
  const client = has(state.clients,entry.clientId) && state.clients[entry.clientId];
  if (client?.role !== 'Клиент' || !validKey(entry.id) || !validMoney(entry.amount)
      || !CURRENCIES.includes(entry.currency) || !validDate(entry.date) || !validNote(entry.note)
      || (entry.type!==REIMBURSEMENT_RECEIPT&&!entry.note.trim())
      || typeof entry.at !== 'string' || !Number.isFinite(Date.parse(entry.at))
      || typeof entry.updatedAt !== 'string' || !Number.isFinite(Date.parse(entry.updatedAt))) {
    throw Error('Проверь клиента, сумму, дату и описание');
  }
  if (entry.type === REIMBURSEMENT) {
    if (entry.sessionId !== undefined && !validKey(entry.sessionId)) throw Error('Проверь связь расхода с тренировкой');
    if (!has(REIMBURSEMENT_STATUSES,entry.status) || !validDate(entry.statusOn) || entry.statusOn < entry.date) throw Error('Проверь статус возмещения');
    return;
  }
  if (entry.type === REIMBURSEMENT_RECEIPT) {
    if(typeof entry.voided!=='boolean')throw Error('Проверь статус возмещения');
    return;
  }
  const book = accounting(state);
  const service = has(book.services,entry.serviceId) && book.services[entry.serviceId];
  const session = has(book.operations,entry.sessionId) && book.operations[entry.sessionId];
  if (!service || service.clientId !== entry.clientId || service.currency !== entry.currency
      || !has(DEBT_METHODS,entry.method) || typeof entry.voided !== 'boolean'
      || (service.kind === 'personal'
        ? entry.month !== null || session?.kind !== 'session' || session.serviceId !== service.id
        : entry.sessionId !== null || !validMonth(entry.month))) throw Error('Выбери начисление для корректировки');
}

function writeAccountEvent(state, entry, index = -1) {
  checkAccountEvent(state,entry);
  if (index < 0) state.events.push(entry);
  else state.events[index] = entry;
  return entry;
}

export function saveDebtAdjustment(state, {serviceId,month=null,sessionId=null,method,amount,note,expectedRemaining}, date=localDate()) {
  const service = accounting(state).services[serviceId];
  if (!service || state.clients[service.clientId]?.mergedInto) throw Error('Начисление не найдено');
  const at = new Date().toISOString();
  const entry = {id:id('debt-adjustment'),type:DEBT_ADJUSTMENT,at,updatedAt:at,date,clientId:service.clientId,
    serviceId,month,sessionId,method,amount,currency:service.currency,note:typeof note==='string'?note.trim():note,voided:false};
  checkAccountEvent(state,entry);
  const remaining = sessionId ? personalVisitSettlements(state,service.clientId,date).get(sessionId)?.remaining
    : monthlyCharge(state,service,month,date)?.remaining;
  if (expectedRemaining !== undefined && expectedRemaining !== remaining) throw Error('Остаток изменился. Открой начисление заново');
  if (!remaining || amount > remaining) throw Error('Сумма корректировки превышает открытый остаток');
  return writeAccountEvent(state,entry);
}

export function voidDebtAdjustment(state, adjustmentId) {
  const index = state.events.findIndex(entry=>entry.id===adjustmentId && entry.type===DEBT_ADJUSTMENT);
  if (index < 0) throw Error('Корректировка не найдена');
  const entry = state.events[index];
  return writeAccountEvent(state,{...entry,voided:true,updatedAt:new Date().toISOString()},index);
}

export function saveReimbursement(state, {clientId,date,currency,amount,note,sessionId}, today=localDate()) {
  if (date > today || state.clients[clientId]?.mergedInto) throw Error('Выбери клиента и дату фактического расхода');
  const at = new Date().toISOString();
  return writeAccountEvent(state,{id:id('reimbursement'),type:REIMBURSEMENT,at,updatedAt:at,
    ...(sessionId !== undefined && {sessionId}),
    clientId,date,currency,amount,note:typeof note==='string'?note.trim():note,status:'open',statusOn:today});
}

export function trainingDayExpenses(state, clientId, date) {
  return state.events.filter(entry=>entry.type===REIMBURSEMENT && entry.clientId===clientId &&
    entry.date===date && entry.status!=='void');
}

export function saveTrainingExpenses(state, {clientId,date,sessionId,expenses,previous}) {
  if (!expenses.length) return [];
  const current = trainingDayExpenses(state,clientId,date);
  if (current.length !== previous.length || current.some((entry,index)=>entry.id!==previous[index].id ||
      entry.updatedAt!==previous[index].updatedAt)) {
    throw Error('Расходы за этот день изменились. Открой тренировку заново');
  }
  const draft = {...state,events:[]};
  for (const {note,amount,currency} of expenses) {
    saveReimbursement(draft,{clientId,date,sessionId,note,amount,currency});
  }
  state.events.push(...draft.events);
  return draft.events;
}

export function correctReimbursement(state, expected, {date,currency,amount,note}, today=localDate()) {
  const index=state.events.findIndex(item=>item.type===REIMBURSEMENT&&item.id===expected.id);
  const entry=state.events[index];
  if(!entry||['clientId','date','currency','amount','note','status','statusOn','updatedAt'].some(key=>entry[key]!==expected[key]))
    throw Error('Расход изменился. Открой запись заново');
  if(date>today||state.clients[entry.clientId]?.mergedInto)throw Error('Проверь клиента и дату расхода');
  if(date>entry.statusOn&&entry.status==='paid')throw Error('Дата расхода позже даты возмещения');
  return writeAccountEvent(state,{...entry,date,currency,amount,note:typeof note==='string'?note.trim():note,
    statusOn:date>entry.statusOn?date:entry.statusOn,updatedAt:new Date().toISOString()},index);
}

export function setReimbursementStatus(state, reimbursementId, status, expectedStatus, date=localDate()) {
  const index = state.events.findIndex(entry=>entry.id===reimbursementId && entry.type===REIMBURSEMENT);
  const entry = state.events[index];
  if (!entry || entry.status !== expectedStatus) throw Error('Запись изменилась. Открой её заново');
  if (date < entry.date) throw Error('Проверь дату возмещения');
  return writeAccountEvent(state,{...entry,status,statusOn:date,updatedAt:new Date().toISOString()},index);
}

export function saveReimbursementReceipt(state,{clientId,date,currency,amount,expected},today=localDate()){
  if(date>today||state.clients[clientId]?.mergedInto)throw Error('Проверь клиента и дату получения');
  const atDate=reimbursementsByClient(state,clientId,date).people.get(clientId)?.outstanding[currency]??0;
  const current=reimbursementsByClient(state,clientId,today).people.get(clientId)?.outstanding[currency]??0;
  const balance=Math.min(atDate,current);
  if(expected!==undefined&&expected!==balance)throw Error('Остаток или дата изменились. Проверь сумму');
  if(amount>balance)throw Error('Сумма больше остатка к возмещению');
  const at=new Date().toISOString();
  return writeAccountEvent(state,{id:id('reimbursement-receipt'),type:REIMBURSEMENT_RECEIPT,clientId,date,currency,amount,
    at,updatedAt:at,note:'',voided:false});
}

export function voidReimbursementReceipt(state,id){
  const index=state.events.findIndex(entry=>entry.type===REIMBURSEMENT_RECEIPT&&entry.id===id);
  if(index<0)throw Error('Поступление не найдено');
  const entry=state.events[index];
  return writeAccountEvent(state,{...entry,voided:true,updatedAt:new Date().toISOString()},index);
}

export function reimbursementsByClient(state, clientId, through=localDate()) {
  const people = new Map();
  const entries = state.events.filter(entry=>[REIMBURSEMENT,REIMBURSEMENT_RECEIPT].includes(entry.type)
    && (!clientId || entry.clientId===clientId)&&entry.date<=through)
    .sort((a,b)=>a.date.localeCompare(b.date)||Number(a.type===REIMBURSEMENT_RECEIPT)-Number(b.type===REIMBURSEMENT_RECEIPT)||a.at.localeCompare(b.at));
  const outstanding = {};
  for (const entry of entries) {
    if (!people.has(entry.clientId)) people.set(entry.clientId,{entries:[],receipts:[],open:[],outstanding:{},unallocated:{}});
    const person = people.get(entry.clientId);
    if(entry.type===REIMBURSEMENT_RECEIPT){
      person.receipts.push(entry);
      if(entry.voided)continue;
      let amount=entry.amount;
      for(const item of person.open){
        if(item.entry.currency!==entry.currency||!item.remaining)continue;
        const applied=Math.min(item.remaining,amount);
        item.remaining-=applied;
        amount-=applied;
        if(applied&&!item.remaining)item.settledOn=entry.date;
        if(!amount)break;
      }
      if(amount)addTotal(person.unallocated,entry.currency,amount);
      continue;
    }
    person.entries.push(entry);
    if (entry.status !== 'open' && entry.status !== 'billed') continue;
    person.open.push({entry,remaining:entry.amount});
  }
  for(const person of people.values()){
    for(const {entry,remaining} of person.open){
      if(!remaining)continue;
      addTotal(person.outstanding,entry.currency,remaining);
      addTotal(outstanding,entry.currency,remaining);
    }
    person.entries.reverse();
    person.receipts.reverse();
    person.open.reverse();
  }
  return {people,outstanding};
}

const activeDebtAdjustments = (state,date) => state.events.filter(entry=>entry.type===DEBT_ADJUSTMENT && !entry.voided && entry.date<=date);

function checkPaymentSwitch(book, operation) {
  if (operation.kind !== 'payment') return;
  if (operation.allocations.some(({serviceId,month})=>{
    const change = book.services[serviceId].billingSwitch;
    return change && (month > change.month || month === change.month && change.mode === 'replace');
  })) throw Error('Начисление за этот месяц перенесено на новый тариф. Выбери новый тариф.');
}

function prepareOperation(state, values, operationId) {
  const book = accounting(state);
  const prior = book.operations[operationId];
  if (!validKey(operationId) || (prior && prior.kind !== values.kind)) throw Error('Некорректная операция');
  const operation = { ...values, id: operationId, voided: prior?.voided ?? false };
  if (prior?.sourceLedgerRowId && operation.kind === 'session') operation.sourceLedgerRowId ??= prior.sourceLedgerRowId;
  if (operation.kind === 'session' && (prior?.usePersonalAdvance || !prior && !operation.sourceLedgerRowId)) operation.usePersonalAdvance ??= true;
  checkOperation(book, operation);
  if (operation.advance && state.clients[operation.advance.clientId]?.role!=='Клиент') throw Error('Клиент аванса не найден');
  if (!operation.voided) checkPaymentSwitch(book,operation);
  if (operation.date > localDate()) throw Error('Укажи дату фактической операции');
  if (operation.kind === 'session' && (prior?.serviceId !== operation.serviceId || prior?.date !== operation.date)) {
    const service = book.services[operation.serviceId];
    const source = operation.sourceLedgerRowId && state.ledger?.rows.find(row=>row.id===operation.sourceLedgerRowId);
    if (service.oneOff ? Object.values(book.operations).some(o=>o.kind==='session' && o.serviceId===service.id && o.id!==operationId)
      : !activeService(service,operation.date) && !(operation.date < service.startsOn && source?.date===operation.date &&
        source.place===operation.place && matchesImportedVisit(source,operation,service))) {
      throw Error(service.oneOff ? 'Разовое занятие уже записано' : 'На эту дату услуга не действовала');
    }
  }
  return operation;
}

export function saveOperation(state, values, operationId = id('operation')) {
  const operation = prepareOperation(state, values, operationId);
  const book = accounting(state);
  const prior = book.operations[operationId];
  if (operation.kind === 'payment' && prior) {
    const source = prior.sourceReceipt ?? linkedReceiptForCorrection(state,book,prior,operation);
    if (source) operation.sourceReceipt = source;
  }
  if (operation.kind === 'payment' && state.events.some(entry=>entry.type===DEBT_ADJUSTMENT && !entry.voided && entry.month)) {
    const credits = monthlyCredits(state,localDate(),operationId);
    for (const {serviceId,month,credit} of operation.allocations) {
      const applied = month && credits.get(`${serviceId}/${month}`);
      if (applied?.adjusted && credit > Math.max(0,book.services[serviceId].rate-applied.amount-applied.adjusted)) {
        throw Error('По этому месяцу есть корректировка долга. Проверь остаток перед записью оплаты');
      }
    }
  }
  writable(state).operations[operationId] = operation;
  return operation;
}

export function savePaidSession(state, values, received, paymentDate = values.date, ids = {}) {
  const session = prepareOperation(state, { ...values, kind: 'session' }, ids.session ?? id('operation'));
  const payment = prepareOperation(state, {
    kind: 'payment', date: paymentDate, amount: received, currency: session.currency, note: '', payer: '',
    sessionId: session.id, allocations: [{ serviceId: session.serviceId, month: null, part: received, credit: received }]
  }, ids.payment ?? id('operation'));
  Object.assign(writable(state).operations, { [session.id]: session, [payment.id]: payment });
  return [session, payment];
}

export function importedPersonalVisit(row) {
  if (row?.kind !== 'session' || row.block !== 'personal' || row.owners.length !== 1 ||
      !/^1 зан\./.test(row.detail) || !validDate(row.date) || !PLACES.includes(row.place)) return null;
  const amounts = Object.entries(row.values).filter(([,amount])=>amount!==0);
  const [currency,amount] = amounts[0] ?? [];
  if (amounts.length!==1 || !CURRENCIES.includes(currency) || !validMoney(amount)) return null;
  return {clientId:row.owners[0], date:row.date,place:row.place,currency,amount};
}

function importVisitOperation(state, source, previous) {
  const values = importedPersonalVisit(source);
  if (!values || ['clientId','date','place','currency','amount'].some(key=>values[key]!==previous[key])) {
    throw Error('Занятие изменилось. Открой его заново');
  }
  const {clientId,date,place,currency,amount} = values;
  const client = state.clients[clientId];
  if (!client || client.role!=='Клиент' || client.mergedInto) throw Error('Карточка клиента изменилась');
  const book = accounting(state);
  const existing = Object.values(book.operations).find(o=>o.kind==='session' && !o.voided && o.sourceLedgerRowId===source.id);
  if (existing) {
    if (!matchesImportedVisit(source,existing,book.services[existing.serviceId])) throw Error('Занятие изменилось. Открой его заново');
    return existing;
  }
  const services = clientServices(state,clientId).filter(s=>s.kind==='personal' && s.currency===currency && s.place===place);
  const serviceIds = new Set(services.map(s=>s.id));
  const recorded = Object.values(book.operations).filter(o=>o.kind==='session' && !o.voided && !o.sourceLedgerRowId &&
    serviceIds.has(o.serviceId) && o.date===date && o.place===place && o.amount===amount);
  if (recorded.length) {
    const similar = state.ledger.rows.filter(row=>matchesImportedVisit(row,recorded[0],book.services[recorded[0].serviceId]));
    if (recorded.length!==1 || similar.length!==1) throw Error('На эту дату есть несколько занятий. Открой нужное занятие в истории');
    return saveOperation(state,{...recorded[0],sourceLedgerRowId:source.id},recorded[0].id);
  }
  const previouslyVoided = book.operations[source.id];
  if (previouslyVoided?.voided && previouslyVoided.sourceLedgerRowId===source.id &&
      matchesImportedVisit(source,previouslyVoided,book.services[previouslyVoided.serviceId])) {
    const restored = {...previouslyVoided,voided:false};
    book.operations[restored.id] = restored;
    return restored;
  }
  if (previouslyVoided) throw Error('Запись занятия уже существует. Открой историю заново');
  const active = services.filter(s=>!s.oneOff && activeService(s,date));
  const later = services.filter(s=>!s.oneOff && s.startsOn>date && s.rate===amount);
  let service = active.length===1 ? active[0] : !active.length && later.length===1 && later[0];
  if (!service) {
    if (book.services[source.id]) throw Error('Услуга из истории уже существует. Открой историю заново');
    service = saveService(state,{clientId,kind:'personal',block:'personal',place,currency,rate:amount,
      startsOn:date, endsOn:date,oneOff:true,day:null,reminder:false},source.id);
  }
  return saveOperation(state,{kind:'session',serviceId:service.id,date,place,currency,amount,
    note:source.detail.replace(/^1 зан\. × [\d.]+ \w+(?: · )?/u,'').slice(0,300),sourceLedgerRowId:source.id},source.id);
}

export function saveSessionPayment(state, visit, {date,amount,currency,credit=amount,paymentId,expectedRemaining}) {
  const book = accounting(state);
  const draft = {...state,accounting:{...book,services:{...book.services},operations:{...book.operations}}};
  const session = visit.sourceId
    ? importVisitOperation(draft,state.ledger?.rows.find(row=>row.id===visit.sourceId),visit)
    : book.operations[visit.id];
  const service = accounting(draft).services[session?.serviceId];
  if (session?.kind!=='session' || session.voided || service?.clientId!==visit.clientId ||
      ['date','place','currency','amount'].some(key=>session[key]!==visit[key])) throw Error('Занятие изменилось. Открой его заново');
  const settlement = personalVisitSettlements(draft,visit.clientId).get(session.id);
  if (!settlement?.remaining) {
    if (visit.sourceId && settlement && [...settlement.receiptIds].some(id=>{
      const payment = book.operations[id];
      return payment?.date===date && payment.currency===currency && payment.amount===amount;
    })) {
      state.accounting = draft.accounting;
      return {alreadyReceived:true};
    }
    throw Error('У занятия уже есть оплата. Открой историю заново');
  }
  if (!visit.sourceId && expectedRemaining!==undefined && settlement.remaining!==expectedRemaining) {
    throw Error('Остаток к оплате изменился. Открой занятие заново');
  }
  const receipt = {kind:'payment',date,amount,currency,payer:'',note:'',sessionId:session.id,
    allocations:[{serviceId:service.id,month:null,part:amount,credit}]};
  const reconciled = reconciledReceipts(book);
  const imported = (state.ledger?.rows || []).filter(row=>row.kind==='payment' && row.owners.length===1 &&
    row.owners[0]===visit.clientId && row.date===date && row.values[currency]===amount &&
    !reconciled.has(sourceReceiptKey(row,currency)));
  if (imported.length) {
    const [row] = imported;
    if (imported.length!==1 || row.block!=='personal' || Object.entries(row.values).some(([unit,value])=>unit!==currency && value!==0) ||
        Object.values(book.operations).some(o=>!o.voided && o.kind==='payment' &&
          operationReceiptKey(book.services,o)===receiptKey(row.owners,date,currency,amount))) {
      throw Error('В истории есть похожая оплата. Проверь поступления за эту дату');
    }
    receipt.sourceReceipt = {rowId:row.id,date,currency,amount};
  }
  if (paymentId && book.operations[paymentId] && !book.operations[paymentId].voided) {
    throw Error('Эта оплата уже записана. Открой историю заново');
  }
  const stored = saveOperation(draft,receipt,paymentId);
  stored.voided = false;
  state.accounting = draft.accounting;
  return {payment:stored};
}

export function hasManualSession(state, serviceId, date) {
  return Object.values(accounting(state).operations).some(operation => operation.kind === 'session' && !operation.voided
    && operation.serviceId === serviceId && operation.date === date && !operation.id.startsWith('calendar-session-'));
}

export function recordCalendarSession(state, { clientId, serviceId, date, currency, amount, place, sessionId, paymentId,
    received, receivedOn, separate, performed = true }) {
  const book = accounting(state);
  const service = book.services[serviceId];
  if (service?.clientId !== clientId || service.kind !== 'personal' || service.oneOff || !activeService(service,date)
      || service.rate !== amount || service.currency !== currency || service.place !== place) {
    throw Error('Тариф изменился. Открой тренировку заново');
  }
  if (performed && book.operations[sessionId] && !book.operations[sessionId].voided) throw Error('Эта тренировка уже записана');
  const priorPayment = book.operations[paymentId];
  if (priorPayment && !priorPayment.voided && (!performed || received || priorPayment.sessionId)) {
    throw Error('За эту тренировку уже есть оплата. Проверь историю занятий');
  }
  if (!performed) {
    if (!received) throw Error('Отметь занятие или оплату');
    const payment = saveOperation(state,{kind:'payment',date:receivedOn,amount:received,currency,note:'',payer:'',
      allocations:[{serviceId,month:null,part:received,credit:received}]},paymentId);
    payment.voided = false;
    return [payment];
  }
  if (!separate && hasManualSession(state,serviceId,date)) throw Error('На эту дату уже есть занятие. Подтверди, что записываешь другое');
  const values = { serviceId, date, currency, amount, place, note:'' };
  const saved = received
    ? savePaidSession(state,values,received,receivedOn,{session:sessionId,payment:paymentId})
    : [saveOperation(state,{...values,kind:'session'},sessionId)];
  for (const operation of saved) operation.voided = false;
  return saved;
}

export function savePersonalVisit(state, { clientId, serviceId, oneOff, place, currency, rate, date, payment, paymentOnly = false }) {
  const book = accounting(state);
  const draft = { ...state, accounting:{ ...book, services:{ ...book.services }, operations:{ ...book.operations } } };
  const client = state.clients[clientId];
  if (!client || client.role !== 'Клиент' || client.mergedInto) throw Error('Выбери действующую карточку клиента');
  let service = book.services[serviceId];
  if (serviceId) {
    if (service?.clientId !== clientId || service.kind !== 'personal' || service.currency !== currency) {
      throw Error('Условия услуги изменились. Выбери тариф заново');
    }
  } else {
    if (!oneOff && clientServices(state, clientId).some(s=>s.kind === 'personal' && !s.oneOff
        && s.place === place && (!s.endsOn || s.endsOn >= date))) {
      throw Error('На эту дату уже есть тариф для этого места. Выбери его из списка');
    }
    service = saveService(draft, { clientId, kind:'personal', package:'personal', block:'personal', startsOn:date,
      endsOn:oneOff ? date : null, ...(oneOff ? { oneOff:true } : {}), currency, rate, day:null, reminder:false, place });
  }
  const values = { serviceId:service.id, date, place, currency, amount:rate, note:'' };
  if (paymentOnly && (!payment || oneOff)) throw Error('Укажи полученную оплату');
  const operations = paymentOnly ? [saveOperation(draft,{kind:'payment', date:payment.date, currency, amount:payment.amount, payer:'', note:'',
    allocations:[{serviceId:service.id, month:null, part:payment.amount, credit:payment.amount}]})]
    : payment ? savePaidSession(draft,values,payment.amount,payment.date) : [saveOperation(draft,{ ...values, kind:'session' })];
  state.accounting = draft.accounting;
  return operations;
}

export function setVoided(state, operationId, voided) {
  const operation = accounting(state).operations[operationId];
  if (!operation) throw Error('Операция не найдена');
  if (!voided) checkPaymentSwitch(accounting(state),operation);
  operation.voided = voided;
}

export function saveReminders(state, values) {
  if (Object.keys(values).some(key => !has(BLOCKS, key) || !validReminder(values[key]))) throw Error('Укажи от 0 до 30 дней');
  writable(state).reminders = { ...values };
}

export function mergeAccounting(target, incoming) {
  if (!incoming.accounting) return;
  const existing = accounting(target);
  const copied = JSON.parse(JSON.stringify(incoming.accounting));
  target.accounting = {
    services: { ...copied.services, ...existing.services },
    operations: { ...copied.operations, ...existing.operations },
    reminders: { ...copied.reminders, ...existing.reminders }
  };
}

export const linked = (operation, serviceId) => operation.kind === 'payment'
  ? operation.allocations.some(item => item.serviceId === serviceId) : operation.serviceId === serviceId;

export function clientServices(state, clientId) {
  return Object.values(accounting(state).services).filter(s => s.clientId === clientId);
}

export function servicePause(service, date) {
  return service.pauses?.find(pause => pause.from <= date && (!pause.until || date < pause.until));
}

export function activeService(service, date) {
  return service.startsOn <= date && (!service.endsOn || service.endsOn >= date) && !servicePause(service,date);
}

export const PERSONAL_COMPLETION = 'personal-calendar-completed';
export const personalOutcomeSessionId=entry=>entry.sessionId||entry.id;
export function premiumService(state,clientId,date,serviceId=null){
  return clientServices(state,clientId).find(service=>!service.oneOff&&servicePackage(service)==='coaching'&&
    (!serviceId||service.id===serviceId)&&activeService(service,date));
}
export function premiumVisits(state,clientId,month=null){
  return state.events.filter(entry=>entry.type===PERSONAL_COMPLETION&&entry.clientId===clientId&&entry.includedServiceId&&
    !entry.outcome&&!entry.scheduleCancelled&&(!month||localDate(new Date(entry.start)).slice(0,7)===month));
}
export function recordPremiumVisit(state,{clientId,serviceId,sessionId,event,place},now=Date.now()){
  const client=state.clients[clientId],date=localDate(new Date(event.start));
  if(!client||client.role!=='Клиент'||client.mergedInto||!premiumService(state,clientId,date,serviceId)||
    event.clientId!==clientId||event.premiumServiceId!==serviceId||!PLACES.includes(place)||
    !Number.isFinite(Date.parse(event.end))||Date.parse(event.end)>now)throw Error('Проверь тариф Премиум и время тренировки');
  if(accounting(state).operations[sessionId]&&!accounting(state).operations[sessionId].voided)throw Error('Тренировка уже учтена в оплатах');
  const previous=state.events.find(entry=>entry.type===PERSONAL_COMPLETION&&personalOutcomeSessionId(entry)===sessionId);
  if(previous&&!previous.outcome&&previous.includedServiceId===serviceId&&previous.clientId===clientId&&
    previous.entityId===event.id&&Date.parse(previous.start)===Date.parse(event.start)&&Date.parse(previous.end)===Date.parse(event.end))return previous;
  if(premiumVisits(state,clientId,date.slice(0,7)).some(entry=>personalOutcomeSessionId(entry)!==sessionId))throw Error('В этом месяце включённая в Премиум тренировка уже использована');
  if(previous&&!previous.outcome&&previous.includedServiceId)throw Error('Отметка тренировки уже изменилась');
  const month=date.slice(0,7);
  let key=clientId;
  if(key.length>150){
    let hash=14695981039346656037n;
    for(const byte of new TextEncoder().encode(key))hash=BigInt.asUintN(64,(hash^BigInt(byte))*1099511628211n);
    key=hash.toString(16);
  }
  // Identical client/month keys also conflict on cloud sync if two owners mark different visits concurrently.
  const monthlyId='premium-visit-'+key+'-'+month;
  const priorMonth=state.events.find(entry=>entry.id===monthlyId);
  const at=new Date(now).toISOString(),entry={id:monthlyId,sessionId,type:PERSONAL_COMPLETION,entityId:event.id,clientId,
    start:event.start,end:event.end,place,location:event.location||'',includedServiceId:serviceId,at:previous?.at??at,updatedAt:at};
  state.events=state.events.filter(item=>item!==previous&&item!==priorMonth);state.events.push(entry);
  return entry;
}
export function undoPremiumVisit(state,sessionId,expectedUpdatedAt){
  const entry=state.events.find(entry=>entry.type===PERSONAL_COMPLETION&&entry.id===sessionId&&entry.includedServiceId&&!entry.outcome);
  if(!entry||entry.updatedAt!==expectedUpdatedAt)throw Error('Отметка уже изменилась');
  entry.outcome='pending';entry.updatedAt=new Date().toISOString();
}

export function stopService(state, serviceId, mode, from, today = localDate()) {
  const service = accounting(state).services[serviceId];
  if (!service || service.oneOff || !['pause','end'].includes(mode) || (service.endsOn && service.endsOn < today)) {
    throw Error('Выбери действующую услугу');
  }
  const pauses = service.pauses ?? [];
  const last = pauses.at(-1);
  if (!validDate(from) || from < service.startsOn || from > today) {
    throw Error('Проверь дату начала паузы или завершения');
  }
  if (mode === 'pause') {
    if (last && !last.until) throw Error('Услуга уже на паузе');
    if (last && from < last.until) throw Error('Проверь дату начала паузы');
    return saveService(state,{...service,pauses:[...pauses,{from,until:null}]},serviceId);
  }
  const completedPauses = pauses.filter(pause=>pause.from < from)
    .map(pause=>pause.until > from ? {...pause,until:from} : pause);
  return saveService(state,{...service,endsOn:addDays(from,-1),...(service.pauses && {pauses:completedPauses})},serviceId);
}

export function saveTariffPause(state, serviceId, {from, until = null, replaceFrom}, today = localDate()) {
  const service = accounting(state).services[serviceId];
  if (!service || service.oneOff || (service.endsOn && service.endsOn < today)) throw Error('Выбери действующий или приостановленный тариф');
  const pauses = service.pauses ?? [];
  if (replaceFrom && !pauses.some(item=>item.from === replaceFrom)) throw Error('Пауза изменилась. Открой тариф заново');
  if (!validDate(from) || (!replaceFrom && from < service.startsOn) || (service.endsOn && from > service.endsOn) ||
      (until !== null && (!validDate(until) || until <= from || service.kind === 'personal' || from < service.startsOn))) {
    throw Error('Проверь даты начала паузы и возобновления');
  }
  const other = pauses.filter(item=>item.from !== replaceFrom);
  const pause = {from,until,...(until && {kind:'freeze'})};
  const updated = [...other,pause].sort((a,b)=>a.from.localeCompare(b.from));
  if (!validServicePauses(updated)) throw Error('Этот период пересекается с другой паузой');
  if (until && !paidServicePeriodEnd(state,{...service,pauses:other},from,today)) {
    throw Error('Для заморозки укажи начало внутри оплаченного периода');
  }
  return saveService(state,{...service,pauses:updated},serviceId);
}

export function restoreService(state, serviceId, today = localDate()) {
  const service = accounting(state).services[serviceId];
  if (!service || service.oneOff || service.startsOn > today || activeService(service,today)) throw Error('Выбери услугу из истории');
  if (service.billingSwitch) {
    const {clientId,kind,package:pack,block,currency,rate,reminder,place,note} = service;
    return assignTariff(state,{clientId,kind,...(pack && {package:pack}),block,currency,rate,reminder,place,
      ...(note && {note}),day:paymentDay(service,today.slice(0,7)),startsOn:today,endsOn:null});
  }
  const current = servicePause(service,today);
  const from = current?.from ?? addDays(service.endsOn,1);
  if (clientServices(state,service.clientId).some(other => !other.oneOff && other.id !== serviceId &&
      tariffKey(other) === tariffKey(service) && (!other.endsOn || other.endsOn >= from))) {
    throw Error('У клиента уже есть другой период этого тарифа. Проверь список услуг');
  }
  const pauses = (service.pauses ?? []).filter(pause=>pause!==current);
  if (from < today) pauses.push({...current,from,until:today});
  pauses.sort((a,b)=>a.from.localeCompare(b.from));
  const returnState = {from:today,previous:{endsOn:service.endsOn,pauses:service.pauses ?? []}};
  return saveService(state,{...service,endsOn:service.endsOn >= today ? service.endsOn : null,pauses,
    ...(service.kind === 'personal' && {returnState})},serviceId);
}

export function restoreHistoricalVisitTariff(state, clientId, place, currency, rate, today = localDate()) {
  if (clientServices(state,clientId).some(service => !service.oneOff && service.kind === 'personal' && service.place === place &&
      (!service.endsOn || service.endsOn >= today))) throw Error('У клиента уже есть тариф для этого места');
  return saveService(state,{clientId,kind:'personal',package:'personal',block:'personal',place,currency,rate,
    startsOn:today,endsOn:null,day:null,reminder:false,returnState:{from:today,previous:null}});
}

export function canCancelServiceReturn(state, service, today = localDate()) {
  if (!service?.returnState || !activeService(service,today)) return false;
  const {from,previous} = service.returnState;
  if (!previous && service.openingCredit) return false;
  return !Object.values(accounting(state).operations).some(operation => linked(operation,service.id) &&
    (!previous || operation.date >= from || !activeService({...service,...previous},operation.date) && operation.kind === 'session'));
}

export function cancelServiceReturn(state, serviceId, today = localDate()) {
  const service = accounting(state).services[serviceId];
  if (!canCancelServiceReturn(state,service,today)) throw Error('Возврат уже нельзя отменить. Проверь занятия и оплаты');
  const {returnState,...rest} = service;
  if (returnState.previous) return saveService(state,{...rest,...returnState.previous},serviceId);
  delete accounting(state).services[serviceId];
}

export function matchingTariffClients(state, { packageFilter, tariffCurrency, paymentCurrency, paymentMonth }, today = localDate()) {
  const { services } = accounting(state);
  const matchesPackage = s => {
    const key = servicePackage(s);
    if (packageFilter === 'all') return true;
    if (packageFilter === 'all-online') return ['online', 'coaching'].includes(key);
    return key === packageFilter || tariffKey(s) === packageFilter;
  };
  const tariffs = packageFilter !== 'all' || tariffCurrency !== 'all'
    ? new Set(Object.values(services).filter(s => !s.oneOff && activeService(s, today) && matchesPackage(s)
      && (tariffCurrency === 'all' || s.currency === tariffCurrency)).map(s => s.clientId)) : null;
  if (paymentCurrency === 'all') return tariffs;

  const paid = new Set();
  for (const o of operations(state, { month:paymentMonth })) {
    if (o.kind !== 'payment' || o.currency !== paymentCurrency) continue;
    for (const owner of operationPayers(services,o)) paid.add(owner);
  }
  const reconciled = reconciledReceipts(accounting(state));
  for (const entry of state.ledger?.rows || []) {
    if (['payment','shared'].includes(entry.kind) && entry.date.startsWith(paymentMonth + '-') && entry.values[paymentCurrency] > 0 &&
        !reconciled.has(sourceReceiptKey(entry,paymentCurrency))) {
      for (const owner of entry.owners) paid.add(owner);
    }
  }
  return tariffs ? new Set([...tariffs].filter(id => paid.has(id))) : paid;
}

export function operations(state, { month, clientId, includeVoided = false } = {}) {
  const services = clientId ? clientServices(state, clientId) : [];
  return Object.values(accounting(state).operations).filter(o => (includeVoided || !o.voided)
    && (!month || o.date.startsWith(month + '-')) && (!clientId || o.advance?.clientId===clientId || services.some(s => linked(o, s.id))))
    .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
}

export function serviceBalance(state, serviceId, today = localDate()) {
  const service=accounting(state).services[serviceId];
  if(service?.kind==='personal')return personalBalance(personalSettlements(state,today,service.clientId).get(serviceId));
  let received = 0;
  let used = 0;
  for (const o of operations(state)) {
    if (o.date > today) continue;
    if (o.kind === 'session' && o.serviceId === serviceId) used += o.amount;
    if (o.kind === 'payment') for (const item of o.allocations) if (item.serviceId === serviceId) received += item.credit;
  }
  const opening = accounting(state).services[serviceId]?.openingCredit;
  const credit = opening && opening.date <= today ? opening.amount : 0;
  return { received, used, balance: credit + received - used };
}

export function personalOperationHistory(state, clientId) {
  const details=new Map();
  for(const {service,visits,credits} of personalSettlements(state,localDate(),clientId).values()){
    const {currency}=service,receiptsPerDay=new Map(),sessionsPerDay=new Map();
    for(const {date,receipt} of credits)if(receipt)receiptsPerDay.set(date,(receiptsPerDay.get(date)||0)+1);
    for(const {session:{date}} of visits.values())sessionsPerDay.set(date,(sessionsPerDay.get(date)||0)+1);
    for(const credit of credits){
      const {receipt,date,covered,amount}=credit;
      if(receipt&&!receipt.sessionId&&receipt.allocations.length===1&&receiptsPerDay.get(date)===1)
        details.set(receipt.id,{covered,advance:amount-covered,currency});
    }
    for(const {session,fromAdvance} of visits.values()){
      if(sessionsPerDay.get(session.date)===1&&!receiptsPerDay.has(session.date))
        details.set(session.id,{fromAdvance,due:session.amount-fromAdvance,currency});
    }
  }
  return details;
}

export function personalBalances(state, through = localDate()) {
  const result = { advance:{}, debt:{} };
  for (const account of personalSettlements(state,through).values()) {
    const { balance } = personalBalance(account);
    const {currency}=account.service;
    if (balance) addTotal(balance > 0 ? result.advance : result.debt,currency,Math.abs(balance));
  }
  return result;
}

function personalBalance({visits,credits}){
  const totals={received:0,used:0,balance:0};
  for(const credit of credits){
    if(credit.receipt)totals.received+=credit.amount;
    totals.balance+=credit.remaining;
  }
  for(const visit of visits.values()){
    totals.used+=visit.session.amount;
    totals.balance-=visit.remaining;
  }
  return totals;
}

const personalPoolKey=({clientId,currency})=>clientId+'/'+currency;
const canShareAdvance=({service},to,place)=>!service.oneOff&&service.id!==to.id&&service.place!==place&&
  personalPoolKey(service)===personalPoolKey(to);

export function availablePersonalAdvance(state,service,day=localDate(),place=service.place){
  const {accounts,wallets}=settleClientFunds(state,day,service.clientId);
  let total=(wallets.get(personalPoolKey(service))??[]).reduce((sum,entry)=>sum+entry.remaining,0);
  for(const account of accounts.values()){
    if(account.service.id===service.id)total+=Math.max(0,personalBalance(account).balance);
    else if(canShareAdvance(account,service,place))for(const credit of account.credits)if(!credit.receipt?.sessionId)total+=credit.remaining;
  }
  return total;
}

function personalSettlements(state,through,clientId) {
  return settleClientFunds(state,through,clientId).accounts;
}

function hasClientAdvance(state,day,clientId,scope,replacedId) {
  return Object.values(accounting(state).operations).some(o=>!o.voided&&o.id!==replacedId&&o.date<=day&&o.advance&&
    (!clientId||o.advance.clientId===clientId)&&(!scope||o.advance.scope===scope));
}

function settleClientFunds(state, through, clientId, {credits,replacedId,excludeRecurringId,asOf=through,plannedVisits,project=false}={}) {
  const accounts = new Map(),pools=new Map(),days=new Map(),wallets=new Map();
  const monthly=credits??(hasClientAdvance(state,through,clientId,'any',replacedId)
    ? directMonthlyCredits(state,through,replacedId,excludeRecurringId) : new Map());
  const onDay=day=>{
    if(!days.has(day))days.set(day,{accounts:new Set(),visits:[],adjustments:[],group:[]});
    return days.get(day);
  };
  const addCredit=(account,date,amount,receipt)=>{
    account.credits.push({date,amount,remaining:amount,covered:0,receipt});
    onDay(date).accounts.add(account);
  };
  for (const service of Object.values(accounting(state).services)) {
    if (service.kind !== 'personal' || (clientId && service.clientId !== clientId)) continue;
    const account={service,visits:new Map(),credits:[],pending:[],firstVisit:0,firstCredit:0};
    accounts.set(service.id,account);
    const key=personalPoolKey(service);
    if(!pools.has(key))pools.set(key,[]);
    pools.get(key).push(account);
    const opening=service.openingCredit;
    if(opening?.date<=asOf)addCredit(account,opening.date,opening.amount);
  }
  const entries = [...operations(state).filter(operation=>operation.date<=asOf),...(plannedVisits??[])]
    .sort((a,b)=>a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  for (const operation of entries) {
    if (operation.date > through) continue;
    if(operation.kind==='session'){
      const account=accounts.get(operation.serviceId);
      if(!account)continue;
      const visit={session:operation,remaining:operation.amount,fromAdvance:0,fromOtherAdvance:0,paidOn:null,receiptIds:new Set()};
      account.visits.set(operation.id,visit);
      const day=onDay(operation.date);
      day.accounts.add(account);day.visits.push({account,visit});
    }
    if (operation.kind !== 'payment' || operation.id===replacedId) continue;
    const {advance}=operation;
    if (advance && (!clientId || advance.clientId===clientId)) {
      const key=personalPoolKey({clientId:advance.clientId,currency:operation.currency});
      if (!wallets.has(key)) wallets.set(key,[]);
      // A settlement closes part of the receipt without booking a second payment or a fictitious visit.
      wallets.get(key).push({receipt:operation,date:operation.date,scope:advance.scope,
        remaining:advance.amount-(advance.reconciled??0),uses:[]});
    }
    for (const allocation of operation.allocations) {
      const account=accounts.get(allocation.serviceId);
      if(account)addCredit(account,operation.date,allocation.credit,operation);
    }
  }
  const adjustmentByVisit=new Map();
  for (const entry of activeDebtAdjustments(state,asOf)) {
    const visit = accounts.get(entry.serviceId)?.visits.get(entry.sessionId);
    if (visit) {
      onDay(entry.date).adjustments.push({visit,entry});
      if(entry.date>=visit.session.date)adjustmentByVisit.set(visit.session.id,(adjustmentByVisit.get(visit.session.id)??0)+entry.amount);
    }
  }
  for (const service of Object.values(accounting(state).services)) {
    if (service.kind!=='belgrade' || service.id===excludeRecurringId) continue;
    const firstDeposit=wallets.get(personalPoolKey(service))?.find(entry=>entry.scope==='any');
    if (!firstDeposit) continue;
    const movements=clientMovements(state,service.clientId),client=state.clients[service.clientId];
    for (let month=billingStart(service);month<=through.slice(0,7);month=nextMonth(month)) {
      if (service.endsOn && month>(service.billingSwitch?.month??service.endsOn.slice(0,7))) break;
      const charge=chargeFor(monthly,service,month);
      if (!charge?.remaining || charge.due<firstDeposit.date || charge.due>through) continue;
      if (project && charge.due>=asOf && client?.status==='Активный' && client.plannedPause?.from<=charge.due) continue;
      const active=movements.length ? activeOn(movements,charge.due) :
        charge.due<through.slice(0,7)+'-01' || client?.status==='Активный';
      if (active) onDay(charge.due).group.push({service,month});
    }
  }
  function spend(service,date,target,amount,scope) {
    let paid=0;
    const available=(wallets.get(personalPoolKey(service))??[])
      .filter(entry=>entry.remaining&&entry.date<=date&&(!scope||entry.scope===scope));
    // Keep the unrestricted balance available for the next group payment where possible.
    if (!scope) available.sort((a,b)=>Number(a.scope==='any')-Number(b.scope==='any')||a.date.localeCompare(b.date));
    for (const entry of available) {
      const part=Math.min(amount-paid,entry.remaining);
      if (!part) break;
      paid+=part;
      entry.remaining-=part;
      entry.uses.push({serviceId:service.id,date,amount:part,...target});
    }
    return paid;
  }
  const apply = (visit, credit, shared=false) => {
    const amount = Math.min(visit.remaining,credit.remaining);
    if (!amount) return;
    visit.remaining -= amount;
    credit.remaining -= amount;
    if(shared)visit.fromOtherAdvance+=amount;
    if(shared||credit.date<visit.session.date||!credit.receipt&&credit.date===visit.session.date)visit.fromAdvance+=amount;
    if(!shared&&visit.session.date<=credit.date)credit.covered+=amount;
    if (!visit.paidOn || credit.date > visit.paidOn) visit.paidOn = credit.date;
    if(credit.receipt)visit.receiptIds.add(credit.receipt.id);
  };
  for (const {visits,credits} of accounts.values()) {
    credits.sort((a,b)=>a.date.localeCompare(b.date));
    for (const credit of credits) {
      const targeted = visits.get(credit.receipt?.sessionId);
      if (targeted) apply(targeted,credit);
    }
  }
  // Settle each day within each tariff first. Only then spend free advance at another venue.
  for(const date of [...days.keys()].sort()){
    const day=days.get(date);
    for (const {service,month} of day.group.sort((a,b)=>a.service.id.localeCompare(b.service.id))) {
      const charge=chargeFor(monthly,service,month);
      const paid=spend(service,date,{month},charge.remaining,'any');
      if (paid) {
        const key=service.id+'/'+month,prior=monthly.get(key);
        monthly.set(key,{...prior,amount:(prior?.amount??0)+paid,fromClientAdvance:paid,
          lastPaidOn:prior?.lastPaidOn>date?prior.lastPaidOn:date});
      }
    }
    for(const {account,visit} of day.visits)account.pending.push(visit);
    for(const account of day.accounts){
      while(account.firstVisit<account.pending.length){
        const visit=account.pending[account.firstVisit];
        if(!visit.remaining){account.firstVisit++;continue;}
        const credit=account.credits[account.firstCredit];
        if(!credit||credit.date>date)break;
        if(!credit.remaining){account.firstCredit++;continue;}
        apply(visit,credit);
      }
    }
    for(const {account,visit} of day.visits){
      if(!visit.session.usePersonalAdvance||!visit.remaining)continue;
      const credits=pools.get(personalPoolKey(account.service)).filter(donor=>canShareAdvance(donor,account.service,visit.session.place))
        .flatMap(donor=>donor.credits.filter(c=>c.remaining&&c.date<=date&&!c.receipt?.sessionId))
        .sort((a,b)=>a.date.localeCompare(b.date));
      for(const credit of credits){
        if(!visit.remaining)break;
        apply(visit,credit,true);
      }
      // Known write-offs dated on the visit or later leave only the payable part to use from this balance.
      const adjusted=adjustmentByVisit.get(visit.session.id)??0;
      const paid=spend(account.service,date,{sessionId:visit.session.id},Math.max(0,visit.remaining-adjusted));
      if (paid) {
        visit.remaining-=paid;
        visit.fromAdvance+=paid;
        visit.fromClientAdvance=paid;
        if(!visit.paidOn||visit.paidOn<date)visit.paidOn=date;
      }
    }
    for (const {visit,entry} of day.adjustments.sort((a,b)=>a.entry.at.localeCompare(b.entry.at)||a.entry.id.localeCompare(b.entry.id))) {
      const adjusted = Math.min(visit.remaining,entry.amount);
      visit.remaining -= adjusted;
      visit.adjusted = (visit.adjusted ?? 0) + adjusted;
    }
  }
  return {accounts,wallets,monthly};
}

export function projectScheduledPayments(state, asOf, through, sessions) {
  const plannedVisits = sessions.map(({key,date,service})=>({id:key,kind:'session',date,serviceId:service.id,
    amount:service.rate,place:service.place,usePersonalAdvance:true}));
  const credits = directMonthlyCredits(state,asOf);
  const {accounts,monthly} = settleClientFunds(state,through,undefined,{credits,asOf,plannedVisits,project:true});
  return {
    subscription:(service,month)=>chargeFor(monthly,service,month)?.remaining??0,
    personal:(service,key)=>accounts.get(service.id)?.visits.get(key)?.remaining??0
  };
}

export function clientAdvanceSummary(state, clientId, through=localDate()) {
  const totals={},scopes={},receipts=new Map();
  if (!hasClientAdvance(state,through,clientId)) return {totals,scopes,receipts};
  for(const entries of settleClientFunds(state,through,clientId).wallets.values()){
    for(const entry of entries){
      receipts.set(entry.receipt.id,entry);
      if(entry.remaining){
        addTotal(totals,entry.receipt.currency,entry.remaining);
        addTotal(scopes[entry.scope]??={},entry.receipt.currency,entry.remaining);
      }
    }
  }
  return {totals,scopes,receipts};
}

export function advanceDebtOptions(state, clientId, currency, through=localDate(), replacedId) {
  const book=accounting(state),options=[];
  // Exclude an edited receipt from both its direct allocation and spendable balance.
  const draft=replacedId ? {...state,accounting:{...book,operations:Object.fromEntries(Object.entries(book.operations)
    .filter(([id])=>id!==replacedId))}} : state;
  const credits=monthlyCredits(draft,through),movements=clientMovements(draft,clientId);
  for (const service of clientServices(draft,clientId)) {
    if(service.kind==='personal'||service.currency!==currency)continue;
    for (let month=billingStart(service);month<=through.slice(0,7);month=nextMonth(month)) {
      if(service.endsOn&&month>(service.billingSwitch?.month??service.endsOn.slice(0,7)))break;
      const charge=chargeFor(credits,service,month);
      if(charge?.remaining&&charge.due<=through&&activeOn(movements,charge.due))
        options.push({key:service.id+'/'+month,service,month,due:charge.due,remaining:charge.remaining});
    }
  }
  for (const entry of personalReceivables(draft,through,clientId)) {
    if (entry.service.currency!==currency)continue;
    for(const {session,remaining} of entry.unpaid)options.push({key:session.id,service:entry.service,month:null,
      sessionId:session.id,due:session.date,remaining});
  }
  return options.sort((a,b)=>a.due.localeCompare(b.due)||a.key.localeCompare(b.key));
}

export function saveClientAdvance(state,{clientId,date,currency,amount,scope,note='',debt,expected},today=localDate()) {
  const book=accounting(state),client=state.clients[clientId],current=expected&&book.operations[expected.id];
  if(current?.advance?.reconciled)throw Error('Поступление закрыто по сверке. Для изменения сначала отмени его.');
  if (client?.role!=='Клиент'||client.mergedInto||!validDate(date)||date>today||!validMoney(amount)||
      !CURRENCIES.includes(currency)||!has(ADVANCE_SCOPES,scope)) throw Error('Проверь клиента, дату, валюту и назначение аванса');
  if(expected&&(!current?.advance||current.advance.clientId!==clientId||JSON.stringify(current)!==JSON.stringify(expected)))
    throw Error('Поступление изменилось. Открой его заново');
  const duplicate=receiptKey([clientId],date,currency,amount);
  if(Object.values(book.operations).some(o=>o.kind==='payment'&&!o.voided&&o.id!==current?.id&&
      operationReceiptKey(book.services,o)===duplicate))
    throw Error('Такое поступление уже записано в карточке клиента');
  if(!current&&(state.ledger?.rows??[]).some(row=>row.kind==='payment'&&
      receiptKey(row.owners,row.date,currency,row.values[currency])===duplicate))
    throw Error('Такое поступление уже есть в бухгалтерии. Проверь запись перед внесением аванса');
  const allocations=[];
  let sessionId,applied=0;
  if(debt) {
    const selected=advanceDebtOptions(state,clientId,currency,today,current?.id).find(entry=>entry.key===debt.key);
    if(!selected||selected.remaining!==debt.expectedRemaining||selected.due>date)
      throw Error('Проверь сумму долга и дату его начисления');
    if(!validMoney(debt.amount)||debt.amount>selected.remaining||debt.amount>=amount)
      throw Error('Укажи сумму зачёта меньше поступления и в пределах остатка долга');
    applied=debt.amount;
    allocations.push({serviceId:selected.service.id,month:selected.month,part:applied,credit:applied});
    sessionId=selected.sessionId;
  }
  return saveOperation(state,{kind:'payment',date,currency,amount,note:note.trim(),payer:current?.payer??'',allocations,
    ...(sessionId&&{sessionId}),advance:{clientId,scope,amount:amount-applied}},current?.id);
}

export function personalVisitSettlements(state, clientId, through = localDate()) {
  return new Map([...personalSettlements(state,through,clientId).values()].flatMap(({visits})=>[...visits]));
}

export function personalReceivables(state, through = localDate(), clientId) {
  const result = [];
  for (const {service,visits} of personalSettlements(state,through,clientId).values()) {
    const unpaid = [...visits.values()].filter(item=>item.remaining>0).map(({session,remaining})=>({session,remaining}));
    if (unpaid.length) result.push({service,unpaid,remaining:unpaid.reduce((sum,item) => sum + item.remaining,0)});
  }
  return result.sort((a,b) => a.unpaid[0].session.date.localeCompare(b.unpaid[0].session.date));
}

function addTotal(totals, currency, amount) {
  totals[currency] = (totals[currency] ?? 0) + amount;
}

export function summarize(state, month) {
  const book = accounting(state);
  const result = { receipts: {}, expenses: {}, localBalance: {}, blocks: {}, services: {}, sessions: {}, count: 0 };
  for (const operation of operations(state, { month })) {
    const { kind, amount, currency } = operation;
    if (kind === 'payment') {
      addTotal(result.receipts, currency, amount);
      if (operation.advance) {
        addTotal(result.blocks.advance ??= {},currency,operation.advance.amount);
        addTotal(result.localBalance,currency,operation.advance.amount);
      }
      for (const item of operation.allocations) {
        const service = book.services[item.serviceId];
        addTotal(result.blocks[service.block] ??= {}, currency, item.part);
        addTotal(result.services[servicePackage(service)] ??= {}, currency, item.part);
        if (service.block !== 'online') addTotal(result.localBalance, currency, item.part);
      }
    } else if (kind === 'expense') {
      addTotal(result.expenses, currency, amount);
      addTotal(result.localBalance, currency, -amount);
    } else {
      addTotal(result.sessions, currency, amount);
      result.count++;
    }
  }
  return result;
}

function receiptKey(owners,date,currency,amount) {
  return date && owners.length ? JSON.stringify([[...new Set(owners)].sort(),date,currency,amount]) : null;
}

const operationPayers = (services,operation) => [
  ...operation.allocations.map(item=>services[item.serviceId].clientId),
  ...(operation.advance ? [operation.advance.clientId] : [])
];
const operationReceiptKey = (services, operation) => receiptKey(
  operationPayers(services,operation),
  operation.date,operation.currency,operation.amount);

const sourceReceiptKey = (row,currency) => JSON.stringify([row.id,row.date,currency,row.values[currency]]);

function reconciledReceipts(book) {
  return new Set(Object.values(book.operations).flatMap(({sourceReceipt}) => sourceReceipt ?
    [JSON.stringify([sourceReceipt.rowId,sourceReceipt.date,sourceReceipt.currency,sourceReceipt.amount])] : []));
}

function linkedReceiptForCorrection(state, book, prior, operation) {
  if (prior.voided) return null;
  const key = operationReceiptKey(book.services,prior);
  if (key === operationReceiptKey(book.services,operation)) return null;
  const {date,currency,amount} = prior;
  const matching = (state.ledger?.rows || []).filter(row => ['payment','shared'].includes(row.kind) &&
    receiptKey(row.owners,row.date,currency,row.values[currency]) === key);
  if (matching.length !== 1 || Object.values(book.operations).some(item => item.id !== prior.id && item.kind === 'payment' &&
      !item.voided && operationReceiptKey(book.services,item) === key)) return null;
  return {rowId:matching[0].id,date,currency,amount};
}

function matchesImportedVisit(row, session, service) {
  return row?.kind === 'session' && /^1 зан\./.test(row.detail) && row.owners.length === 1 && row.owners[0] === service.clientId
    && (!row.date || row.date === session.date) && session.date.slice(0,7) === row.month && row.values[session.currency] === session.amount
    && Object.entries(row.values).every(([currency,value])=>currency===session.currency || !value);
}

function reconciledSessionRows(state, operations, rows) {
  const services = accounting(state).services;
  const sources = new Map(operations.filter(o => o.kind === 'session' && !o.voided && o.sourceLedgerRowId)
    .map(o => [o.sourceLedgerRowId,o]));
  return new Set(rows.filter(row => {
    const session = sources.get(row.id);
    return session && matchesImportedVisit(row,session,services[session.serviceId]);
  }).map(row=>row.id));
}

export function accountingMonth(state, month) {
  const result = summarize(state,month), book = accounting(state);
  const entries = [], review = [];
  result.imported = { receipts:0, expenses:0, sessionRows:0, skippedDuplicates:0, review:0 };
  const nativeByKey = new Map();
  const historicalServices = new Map();
  const ledgerByKey = new Map();
  const payments = [];
  for (const service of Object.values(book.services)) {
    const services = historicalServices.get(service.clientId) || [];
    services.push(service);
    historicalServices.set(service.clientId,services);
  }
  const recorded = operations(state,{month,includeVoided:true});
  const imported = state.ledger?.rows || [];
  const reconciled = reconciledSessionRows(state,recorded,imported);
  const correctedReceipts = reconciledReceipts(book);
  for (const operation of recorded) {
    const list = operation.voided ? review : entries;
    list.push({kind:operation.kind,date:operation.date,operation});
    if (operation.kind !== 'payment' || operation.voided) continue;
    const key = operationReceiptKey(book.services,operation);
    nativeByKey.set(key,(nativeByKey.get(key)||0)+1);
  }
  for (const row of imported) {
    if (row.kind === 'review') {
      if (row.month === month) {
        result.imported.review++;
        review.push({kind:row.kind,date:row.date,row});
      }
      continue;
    }
    if (row.kind === 'payment' || row.kind === 'shared') {
      if (!validDate(row.date)) {
        if (row.month === month) review.push({kind:row.kind,date:row.date,row});
        continue;
      }
      if (!row.date.startsWith(month+'-')) continue;
      for (const [currency,amount] of Object.entries(row.values)) if (amount > 0) {
        if (correctedReceipts.has(sourceReceiptKey(row,currency))) {
          result.imported.skippedDuplicates++;
          continue;
        }
        const key = receiptKey(row.owners,row.date,currency,amount);
        if (key) ledgerByKey.set(key,(ledgerByKey.get(key)||0)+1);
        payments.push({row,currency,amount,key});
      }
      continue;
    }
    if (row.month !== month) continue;
    if (row.kind === 'repeat') review.push({kind:row.kind,date:row.date,row});
    if (row.kind === 'expense') {
      for (const [currency,amount] of Object.entries(row.values)) {
        addTotal(result.expenses,currency,amount);
        addTotal(result.localBalance,currency,-amount);
      }
      result.imported.expenses++;
      entries.push({kind:row.kind,date:row.date,row});
    } else if (row.kind === 'session') {
      if (reconciled.has(row.id)) {
        result.imported.skippedDuplicates++;
        continue;
      }
      for (const [currency,amount] of Object.entries(row.values)) addTotal(result.sessions,currency,amount);
      const sessions = Number(/^([\d.]+) зан\./.exec(row.detail || '')?.[1]);
      if (Number.isInteger(sessions) && sessions > 0) result.count += sessions;
      result.imported.sessionRows++;
      entries.push({kind:row.kind,date:row.date,row});
    }
  }
  const received = new Map();
  for (const {row,currency,amount,key} of payments) {
    if (key && nativeByKey.get(key) === 1 && ledgerByKey.get(key) === 1) {
      result.imported.skippedDuplicates++;
      continue;
    }
    const candidates = row.owners.length === 1
      ? (historicalServices.get(row.owners[0])||[]).filter(s=>s.block===row.block&&activeService(s,row.date))
      : [];
    const packageId = Object.hasOwn(PACKAGES,row.package) ? row.package
      : candidates.length===1 ? servicePackage(candidates[0])
      : row.block==='personal' ? 'personal'
      : row.block==='online' ? 'unclassified-online'
      : row.block==='belgrade' ? 'unclassified-belgrade' : 'unclassified';
    addTotal(result.receipts,currency,amount);
    addTotal(result.blocks[row.block]??={},currency,amount);
    const splits = row.packageParts?.[currency];
    if (splits && Object.values(splits).reduce((sum,value)=>sum+value,0)===amount) {
      for (const [service, part] of Object.entries(splits)) addTotal(result.services[service]??={},currency,part);
    } else addTotal(result.services[packageId]??={},currency,amount);
    if (row.block !== 'online') addTotal(result.localBalance,currency,amount);
    result.imported.receipts++;
    if (!received.has(row)) received.set(row,{});
    received.get(row)[currency] = amount;
  }
  for (const [row,values] of received) entries.push({kind:'payment',date:row.date,row,values});
  return {summary:result,entries,review};
}

export function combinedSummary(state, month) {
  return accountingMonth(state,month).summary;
}

export function nextMonth(month, delta = 1) {
  const date = new Date(month + '-01T12:00:00Z');
  date.setUTCMonth(date.getUTCMonth() + delta);
  return date.toISOString().slice(0, 7);
}

export function paymentDay(service, month) {
  const schedule = service.paymentDays ?? {};
  if (schedule[month]?.once) return schedule[month].once;
  const latest = Object.keys(schedule).filter(period => period <= month && schedule[period].from).sort().pop();
  return latest ? schedule[latest].from : service.day;
}

export function movePaymentDay(state, serviceId, month, day, mode) {
  const service = accounting(state).services[serviceId];
  if (!service || service.kind === 'personal') throw Error('Выбери месячный тариф');
  if (!validMonth(month) || month < service.startsOn.slice(0,7) || (service.endsOn && month > service.endsOn.slice(0,7))) {
    throw Error('Выбери месяц действия тарифа');
  }
  if (!validPaymentDay(day) || !['once','from'].includes(mode)) throw Error('Укажи день оплаты от 1 до 31');
  const paymentDays = { ...service.paymentDays, [month]:{ ...service.paymentDays?.[month], [mode]:day } };
  if (mode === 'from') delete paymentDays[month].once;
  return saveService(state,{...service,paymentDays},serviceId);
}

export function dueDate(service, month) {
  const last = new Date(month + '-01T12:00:00Z');
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  const day = String(Math.min(paymentDay(service,month), last.getUTCDate())).padStart(2, '0');
  let due = `${month}-${day}`;
  if (due < service.startsOn && !service.paymentDays?.[month]) due = service.startsOn;
  for (const pause of service.pauses ?? []) {
    if (pause.kind === 'freeze' && pause.from <= due) {
      due = addDays(due,(Date.parse(pause.until)-Date.parse(pause.from))/86400000);
    }
  }
  return due;
}

function directMonthlyCredits(state, today, replacedId, excludeRecurringId) {
  const book = accounting(state);
  const correctedReceipts = reconciledReceipts(book);
  const credits = new Map();
  const receipts = new Set();
  const add = (serviceId, month, amount, date) => {
    const key = `${serviceId}/${month}`;
    const previous = credits.get(key);
    credits.set(key, { amount:(previous?.amount ?? 0) + amount,
      lastPaidOn:previous?.lastPaidOn > date ? previous.lastPaidOn : date });
  };
  for (const o of Object.values(book.operations)) {
    if (o.kind !== 'payment' || o.voided || o.date > today) continue;
    for (const item of o.id === replacedId ? [] : o.allocations) {
      if (item.month) add(item.serviceId, item.month, item.credit, o.date);
    }
    receipts.add(operationReceiptKey(book.services,o));
  }
  const recurring = new Map();
  for (const service of Object.values(book.services)) {
    if (service.kind === 'personal' || service.id === excludeRecurringId) continue;
    const key = `${service.clientId}/${service.block}`;
    if (!recurring.has(key)) recurring.set(key, []);
    recurring.get(key).push(service);
  }
  for (const row of state.ledger?.rows || []) {
    if (row.kind !== 'payment' || row.owners.length !== 1 || !validDate(row.date) || row.date > today) continue;
    const candidates = (recurring.get(`${row.owners[0]}/${row.block}`) || []).filter(service => monthlyDue(service,row.month) && dueDate(service,row.month) >= service.startsOn);
    for (const [currency, amount] of Object.entries(row.values)) {
      if (amount <= 0 || correctedReceipts.has(sourceReceiptKey(row,currency))) continue;
      const receipt = receiptKey(row.owners,row.date,currency,amount);
      if (receipts.has(receipt)) continue;
      receipts.add(receipt);
      const parts = row.packageParts?.[currency];
      for (const [pkg, part] of parts ? Object.entries(parts) : [[row.package,amount]]) {
        const services = candidates.filter(s => !pkg || servicePackage(s) === pkg);
        const matches = services.filter(s => s.currency === currency);
        if (matches.length === 1) {
          add(matches[0].id,row.month,part,row.date);
        } else if (!matches.length && row.paymentCredits?.[currency]) {
          const credit = row.paymentCredits[currency];
          const previous = services.filter(s=>s.currency === credit.currency);
          const credited = parts ? credit.parts?.[pkg] : credit.amount;
          if (previous.length === 1 && credited) add(previous[0].id,row.month,credited,row.date);
        }
      }
    }
  }
  for (const entry of activeDebtAdjustments(state,today)) {
    if (!entry.month) continue;
    const key = `${entry.serviceId}/${entry.month}`;
    const previous = credits.get(key);
    credits.set(key,{...previous,amount:previous?.amount ?? 0,adjusted:(previous?.adjusted ?? 0)+entry.amount});
  }
  return credits;
}

function monthlyCredits(state,today,replacedId,excludeRecurringId) {
  const direct=directMonthlyCredits(state,today,replacedId,excludeRecurringId);
  return hasClientAdvance(state,today,undefined,'any',replacedId)
    ? settleClientFunds(state,today,undefined,{credits:direct,replacedId,excludeRecurringId}).monthly : direct;
}

function monthlyDue(service, month) {
  if (!validMonth(month) || service.kind === 'personal' || month < service.startsOn.slice(0,7)) return null;
  const due = dueDate(service,month);
  const transition = service.billingSwitch;
  const ended = transition ? month > transition.month || month === transition.month && transition.mode === 'replace'
    : service.endsOn && due > service.endsOn;
  return ended || servicePause(service,due) ? null : due;
}

function chargeFor(credits, service, month, { settle = false, recordCovered = false } = {}) {
  const due = monthlyDue(service,month);
  if (!due) return null;
  const payment = credits.get(`${service.id}/${month}`);
  const covered = Boolean(service.coveredThrough && month <= service.coveredThrough);
  const cash = payment?.amount ?? 0;
  const received = cash >= service.rate;
  const advance = payment?.fromClientAdvance ? {fromClientAdvance:payment.fromClientAdvance} : {};
  if ((!recordCovered && covered) || received) {
    return { due, remaining:0, lastPaidOn:payment?.lastPaidOn, coverageOnly:!received,...advance };
  }
  const decision = service.billingReviews?.[month]?.decision;
  if (!settle && (decision === 'skip' ||
      decision !== 'charge' && service.billingFrom && month < service.billingFrom)) return null;
  const adjusted = Math.min(service.rate - cash,payment?.adjusted ?? 0);
  return { due, remaining:service.rate - cash - adjusted, lastPaidOn:payment?.lastPaidOn,...advance, ...(adjusted && {adjusted}) };
}

export function monthlyCharge(state, service, month, today = localDate()) {
  return chargeFor(monthlyCredits(state, today), service, month);
}

export function monthlyBillingGaps(state, today = localDate(), clientId) {
  const services = Object.values(accounting(state).services).filter(service => {
    const client = state.clients[service.clientId];
    return service.kind !== 'personal' && (!clientId || service.clientId === clientId) &&
      client?.role === 'Клиент' && !client.mergedInto && service.billingFrom > service.startsOn.slice(0,7);
  });
  if (!services.length) return [];
  const credits = monthlyCredits(state,today), movements = new Map(), result = [];
  for (const service of services) {
    if (!movements.has(service.clientId)) movements.set(service.clientId,clientMovements(state,service.clientId));
    for (let month=service.startsOn.slice(0,7); month<service.billingFrom && month<=today.slice(0,7); month=nextMonth(month)) {
      if (service.billingReviews?.[month]) continue;
      const charge = chargeFor(credits,service,month,{settle:true});
      if (charge?.remaining && charge.due<=today && activeOn(movements.get(service.clientId),charge.due)) {
        result.push({client:state.clients[service.clientId],service,month,charge});
      }
    }
  }
  return result.sort((a,b)=>a.client.name.localeCompare(b.client.name,'ru') || b.month.localeCompare(a.month));
}

export function reviewMonthlyBillingGap(state, {serviceId,month,decision,note,expectedDue,expectedRemaining}, today = localDate()) {
  const service = accounting(state).services[serviceId];
  const gap = service && monthlyBillingGaps(state,today,service.clientId)
    .find(item=>item.service.id===serviceId && item.month===month);
  if (!gap || gap.charge.due!==expectedDue || gap.charge.remaining!==expectedRemaining) {
    throw Error('Данные месяца изменились. Открой сверку заново');
  }
  const review = {decision,date:today,note:String(note??'').trim()};
  saveService(state,{...service,billingReviews:{...service.billingReviews,[month]:review}},serviceId);
  return review;
}

export function undoMonthlyBillingReview(state, serviceId, month, expected, today = localDate()) {
  const service = accounting(state).services[serviceId];
  const review = service?.billingReviews?.[month];
  if (!review || ['decision','date','note'].some(key=>review[key]!==expected[key])) {
    throw Error('Решение по месяцу изменилось. Открой историю заново');
  }
  if (review.decision==='charge' && (activeDebtAdjustments(state,today).some(entry=>entry.serviceId===serviceId && entry.month===month) ||
      monthlyCharge(state,service,month,today)?.fromClientAdvance)) {
    throw Error('По начислению уже есть корректировка или зачёт аванса');
  }
  const billingReviews = {...service.billingReviews};
  delete billingReviews[month];
  return saveService(state,{...service,billingReviews},serviceId);
}

export function tariffSwitchReceipts(state, source, terms, month) {
  const book = accounting(state);
  const receipts = Object.values(book.operations).filter(op=>op.kind==='payment'&&!op.voided);
  const taken = new Set(receipts.map(op=>operationReceiptKey(book.services,op)));
  const reconciled = reconciledReceipts(book);
  const recorded = receipts.filter(op=>!op.advance&&op.allocations.length===1 &&
    op.allocations[0].serviceId===source.id && op.allocations[0].month===month)
    .map(op=>({key:'payment:'+op.id,date:op.date,currency:op.currency,amount:op.amount,operation:op}));
  const imported = (state.ledger?.rows ?? []).flatMap(row=>{
    if (row.kind!=='payment' || row.owners.length!==1 || row.owners[0]!==source.clientId || row.month!==month ||
        !validDate(row.date) || Object.values(row.values).some(amount=>amount<0) ||
        ![source,terms].some(service=>service.block===row.block && (!row.package || servicePackage(service)===row.package))) return [];
    const positive = Object.entries(row.values).filter(([,amount])=>amount>0);
    if (positive.length!==1) return [];
    const [[currency,amount]] = positive;
    if (Object.keys(row.packageParts?.[currency] ?? {}).length>1 ||
        reconciled.has(sourceReceiptKey(row,currency)) || taken.has(receiptKey(row.owners,row.date,currency,amount))) return [];
    return [{key:'ledger:'+row.id,date:row.date,currency,amount,sourceReceipt:{rowId:row.id,date:row.date,currency,amount}}];
  });
  return [...recorded,...imported].sort((a,b)=>b.date.localeCompare(a.date) || a.key.localeCompare(b.key));
}

export function previewMonthlyTariffSwitch(state, {serviceId, tariff, from, day, currency, rate, mode, receipt}, today=localDate()) {
  const book = accounting(state),source = book.services[serviceId],terms = tariffTerms(tariff);
  const client = source && state.clients[source.clientId];
  if (!source || source.kind==='personal' || source.billingSwitch || client?.status!=='Активный' || client.mergedInto ||
      !validDate(from) || !activeService(source,from) || from>today) throw Error('Выбери действующий месячный тариф и дату перехода до сегодняшнего дня включительно');
  if (!terms || terms.kind==='personal' || tariffKey(source)===tariff) throw Error('Выбери другой месячный тариф');
  if (!['replace','keep'].includes(mode)) throw Error('Укажи, что сделать с начислением прежнего тарифа');
  const month = from.slice(0,7);
  if (clientServices(state,source.clientId).some(service=>tariffKey(service)===tariff && (!service.endsOn||service.endsOn>=from))) {
    throw Error('У клиента уже есть этот тариф на дату перехода или позже');
  }
  const draft = {...state,accounting:{...book,services:{...book.services},operations:{...book.operations}}};
  const next = assignTariff(draft,{...terms,clientId:source.clientId,currency,rate,day,startsOn:from,endsOn:null,reminder:source.reminder});
  let payment;
  if (receipt) {
    const match = receipt.key ? tariffSwitchReceipts(state,source,terms,month).find(item=>item.key===receipt.key) : null;
    if (receipt.key && (!match || JSON.stringify(match)!==JSON.stringify(receipt.expected))) {
      throw Error('Запись платежа изменилась. Выбери её снова');
    }
    const {date,amount,currency:paidIn} = match ?? receipt;
    if (!validDate(date) || date>today || !validMoney(amount) || !CURRENCIES.includes(paidIn))
      throw Error('Укажи фактическую дату, сумму и валюту получения');
    if (!match) {
      if (Object.values(book.operations).some(op=>op.kind==='payment'&&!op.voided&&op.date===date&&op.currency===paidIn&&op.amount===amount&&
          operationPayers(book.services,op).includes(source.clientId)) ||
          (state.ledger?.rows ?? []).some(row=>['payment','shared'].includes(row.kind)&&row.date===date&&row.owners.includes(source.clientId)&&
            row.values[paidIn]===amount)) {
        throw Error('Такое поступление уже есть в истории. Выбери его или проверь распределение');
      }
    }
    const credited = paidIn===currency ? amount : receipt.credit;
    if (!validMoney(credited)) throw Error('Укажи, сколько покрывает платёж в валюте тарифа');
    const prior = match?.operation;
    payment = saveOperation(draft,{...prior,kind:'payment',date,currency:paidIn,amount,payer:prior?.payer ?? '',note:prior?.note ?? '',
      ...(match?.sourceReceipt && {sourceReceipt:match.sourceReceipt}),
      allocations:[{serviceId:next.id,month,part:amount,credit:credited}]},prior?.id);
  }
  const sourceCredits = monthlyCredits(draft,today,undefined,next.id);
  const prefix = source.id+'/';
  const oldCredits = sourceCredits.get(prefix+month);
  if (source.coveredThrough > month || [...sourceCredits].some(([key,credit])=>
      key.startsWith(prefix) && key.slice(prefix.length)>month && (credit.amount || credit.adjusted))) {
    throw Error('По прежнему тарифу есть оплата или корректировка за следующий месяц. Сначала проверь этот период');
  }
  if (mode==='replace' && (oldCredits?.amount || oldCredits?.adjusted || source.coveredThrough>=month)) {
    throw Error('По прежнему тарифу уже есть оплата или корректировка за этот месяц. Перенеси подходящий платёж или сохрани начисление');
  }
  const ended = stopService(draft,source.id,'end',from,today);
  const previous = saveService(draft,{...ended,billingSwitch:{month,mode}},source.id);
  const credits = monthlyCredits(draft,today);
  const oldCharge = chargeFor(credits,previous,month);
  const newCharge = chargeFor(credits,next,month);
  const nextDue = dueDate(next,nextMonth(month));
  return {accounting:draft.accounting,previous,next,month,oldCharge,newCharge,nextDue,payment};
}

export function switchMonthlyTariff(state, request, today=localDate()) {
  const {accounting:book,...result} = previewMonthlyTariffSwitch(state,request,today);
  state.accounting=book;
  return result;
}

export function monthlyPaymentRegister(state, month, today = localDate(), tariff = 'all') {
  const credits = monthlyCredits(state,today);
  const people = new Map();
  const movements = new Map();
  const priority = {paid:1, upcoming:2, due:3, overdue:4};
  const expected = {}, covered = {}, remaining = {}, adjustments = {};
  for (const service of Object.values(accounting(state).services)) {
    const client = state.clients[service.clientId];
    if (service.kind === 'personal' || client?.role !== 'Клиент' || client.mergedInto
        || tariff !== 'all' && tariffKey(service) !== tariff) continue;
    const charge = chargeFor(credits,service,month);
    if (!charge) continue;
    if (!movements.has(client.id)) movements.set(client.id,clientMovements(state,client.id));
    const history = movements.get(client.id);
    const active = history.length ? activeOn(history,charge.due)
      : charge.due < today.slice(0,7)+'-01' || client.status === 'Активный';
    if (!active && charge.remaining) continue;
    const person = people.get(client.id) ?? {client,status:'paid',charges:[]};
    if (!people.has(client.id)) people.set(client.id,person);
    const timing = paymentTiming(charge.due,today);
    const status = !charge.remaining ? 'paid' : timing === 'upcoming' || timing === 'overdue' ? timing : 'due';
    person.charges.push({service,charge,status});
    if (priority[status] > priority[person.status]) person.status = status;
    addTotal(expected,service.currency,service.rate);
    if (charge.remaining) addTotal(remaining,service.currency,charge.remaining);
    if (charge.remaining < service.rate) addTotal(covered,service.currency,service.rate-charge.remaining);
    if (charge.adjusted) addTotal(adjustments,service.currency,charge.adjusted);
  }
  const clients = [...people.values()].sort((a,b)=>a.client.name.localeCompare(b.client.name,'ru'));
  return {clients,expected,covered,remaining,adjustments,paid:clients.filter(person=>person.status==='paid').length};
}

export function monthlySubscriptionForecast(state,month,today=localDate()) {
  const expected={}, excluded={}, paused=[];
  for(const {client,charges} of monthlyPaymentRegister(state,month,today).clients){
    for(const {service,charge} of charges){
      if(!charge.remaining)continue;
      if(client.status==='Активный'&&client.plannedPause?.from<=charge.due){
        paused.push({client,service,charge});
        addTotal(excluded,service.currency,charge.remaining);
      } else if(charge.due>=today)addTotal(expected,service.currency,charge.remaining);
    }
  }
  return {expected,excluded,paused};
}

export function openMonthlyPayments(state,month,today=localDate(),tariff='all'){
  const current=monthlyPaymentRegister(state,month,today,tariff);
  const clients=new Map(current.clients.map(({client,charges})=>[client.id,{
    client,charges:charges.filter(({charge})=>charge.remaining).map(entry=>({...entry,month})),prior:[]
  }]));
  const credits=monthlyCredits(state,today), movements=new Map();
  for(const service of Object.values(accounting(state).services)){
    const client=state.clients[service.clientId];
    if(service.kind==='personal'||client?.role!=='Клиент'||client.mergedInto||tariff!=='all'&&tariffKey(service)!==tariff)continue;
    const first=billingStart(service);
    const start=service.coveredThrough>=first?nextMonth(service.coveredThrough):first;
    if(!movements.has(client.id))movements.set(client.id,clientMovements(state,client.id));
    for(let period=start;period<month&&period<=today.slice(0,7);period=nextMonth(period)){
      if(service.endsOn&&period>(service.billingSwitch?.month ?? service.endsOn.slice(0,7)))break;
      const charge=chargeFor(credits,service,period);
      if(!charge?.remaining||charge.due>today||!activeOn(movements.get(client.id),charge.due))continue;
      if(!clients.has(client.id))clients.set(client.id,{client,charges:[],prior:[]});
      clients.get(client.id).prior.push({service,charge,month:period,
        status:paymentTiming(charge.due,today)==='overdue'?'overdue':'due'});
    }
  }
  return [...clients.values()].filter(({charges,prior})=>charges.length||prior.length)
    .sort((a,b)=>a.client.name.localeCompare(b.client.name,'ru'));
}

export function overdueMonthlyPayments(state,today=localDate()) {
  return openMonthlyPayments(state,today.slice(0,7),today).flatMap(({prior,charges})=>
    [...prior,...charges].filter(({charge})=>charge.due<today));
}

export function outstandingClientDebts(state,today=localDate()) {
  const people=new Map(),totals={};
  const add=(service,amount,kind,entry)=>{
    const client=state.clients[service.clientId];
    if(client?.role!=='Клиент'||client.mergedInto)return;
    const person=people.get(client.id)??{client,monthly:[],personal:[],totals:{}};
    person[kind].push(entry);
    addTotal(person.totals,service.currency,amount);
    addTotal(totals,service.currency,amount);
    people.set(client.id,person);
  };
  for(const entry of overdueMonthlyPayments(state,today))add(entry.service,entry.charge.remaining,'monthly',entry);
  for(const entry of personalReceivables(state,today))add(entry.service,entry.remaining,'personal',entry);
  return {totals,people:[...people.values()].sort((a,b)=>a.client.name.localeCompare(b.client.name,'ru'))};
}

export function paidServicePeriodEnd(state, service, date = localDate(), today = localDate()) {
  if (!validDate(date) || !activeService(service,date)) return null;
  const credits = monthlyCredits(state,today);
  const first = service.startsOn.slice(0,7);
  let period = date.slice(0,7);
  while (period >= first && dueDate(service,period) > date) period = nextMonth(period,-1);
  if (chargeFor(credits,service,period)?.remaining !== 0) return null;
  do period = nextMonth(period); while (chargeFor(credits,service,period)?.remaining === 0);
  return dueDate(service,period);
}

export function settleMonths(state, { serviceId, firstMonth, lastMonth = firstMonth, part, recordCovered = false }, replacedId, today = localDate()) {
  const service = accounting(state).services[serviceId];
  if (!service || service.kind === 'personal') throw Error('Выбери месячный тариф');
  if (!validMonth(firstMonth) || !validMonth(lastMonth) || firstMonth > lastMonth) throw Error('Проверь месяцы оплаты');
  if (!validMoney(part)) throw Error('Проверь сумму поступления');
  if (recordCovered && (lastMonth !== firstMonth || !(firstMonth <= service.coveredThrough))) {
    throw Error('Выбери закрытый месяц, за который поступили деньги');
  }
  const credits = monthlyCredits(state,today,replacedId);
  const open = [];
  for (let month = firstMonth, count = 0; ; month = nextMonth(month)) {
    if (++count > 120) throw Error('Слишком много месяцев в одной оплате');
    const charge = chargeFor(credits,service,month,{settle:true,recordCovered});
    if (!charge) throw Error('Выбранный месяц вне срока действия тарифа');
    if (charge.remaining > 0) open.push({ serviceId, month, credit:charge.remaining });
    if (month === lastMonth) break;
  }
  if (!open.length) throw Error(recordCovered ? 'За этот месяц уже записана полная оплата' : 'Выбранный период уже оплачен');
  const totalCredit = open.reduce((total, item) => total + BigInt(item.credit),0n);
  let apportioned = 0;
  let creditSoFar = 0n;
  return open.map(item => {
    creditSoFar += BigInt(item.credit);
    const upto = Number(BigInt(part) * creditSoFar / totalCredit);
    const share = upto - apportioned;
    if (!share) throw Error('Сумма слишком мала для распределения по этим месяцам');
    apportioned = upto;
    return { ...item, part:share };
  });
}

export function clientAccountHistory(state, clientId, today = localDate()) {
  const book = accounting(state);
  const {services} = book;
  const correctedReceipts = reconciledReceipts(book);
  const recorded = operations(state,{clientId,includeVoided:true});
  const history = recorded.map(operation => ({ type:'operation', date:operation.date, operation }));
  for (const entry of state.events) {
    if (entry.type === DEBT_ADJUSTMENT && entry.clientId === clientId)
      history.push({type:'debt-adjustment',date:entry.date,entry});
  }
  for(const entry of premiumVisits(state,clientId))history.push({type:'premium-visit',date:localDate(new Date(entry.start)),entry});
  const nativeReceipts = new Map();
  for (const operation of recorded) {
    if (operation.kind !== 'payment' || operation.voided) continue;
    const key = operationReceiptKey(services,operation);
    nativeReceipts.set(key,(nativeReceipts.get(key) ?? 0) + 1);
  }
  const imports = (state.ledger?.rows || []).filter(row => row.owners.includes(clientId) && ['payment','shared','session'].includes(row.kind));
  const reconciled = reconciledSessionRows(state,recorded,imports);
  const importedReceipts = new Map();
  for (const row of imports) {
    if (row.kind === 'session') continue;
    for (const [currency,amount] of Object.entries(row.values)) {
      if (correctedReceipts.has(sourceReceiptKey(row,currency))) continue;
      const key = receiptKey(row.owners,row.date,currency,amount);
      if (key && amount > 0) importedReceipts.set(key,(importedReceipts.get(key) ?? 0) + 1);
    }
  }
  for (const row of imports) {
    if (reconciled.has(row.id)) continue;
    const values = row.kind === 'session' ? row.values : Object.fromEntries(Object.entries(row.values).filter(([currency,amount]) => {
      const key = receiptKey(row.owners,row.date,currency,amount);
      return amount > 0 && !correctedReceipts.has(sourceReceiptKey(row,currency)) &&
        !(nativeReceipts.get(key) === 1 && importedReceipts.get(key) === 1);
    }));
    if (!Object.keys(values).length && row.kind !== 'session') continue;
    history.push({ type:'ledger',date:row.date || row.month+'-31',row:{...row,values} });
  }
  const credits = monthlyCredits(state,today);
  for (const service of clientServices(state,clientId)) {
    for (const [month,review] of Object.entries(service.billingReviews??{})) {
      if (review.date<=today) history.push({ type:'billing-review',date:review.date,service,month,review });
    }
    const through = service.coveredThrough;
    if (!through || (credits.get(`${service.id}/${through}`)?.amount ?? 0) >= service.rate) continue;
    const period = today.slice(0,7);
    history.push({ type:'coverage',date:through < period ? through+'-31' : today,service });
  }
  // Inferred coverage has no receipt date. Order it by period without showing an invented date.
  return history.sort((a,b) => b.date.localeCompare(a.date) || Number(a.type === 'coverage') - Number(b.type === 'coverage'));
}

export function filterClientAccountHistory(state, history, clientId, tariff = 'all') {
  if (tariff === 'all') return history;
  const services = accounting(state).services;
  const own = clientServices(state,clientId);
  const matches = service => service?.clientId === clientId && tariffKey(service) === tariff;
  const isPersonal = tariff === 'personal-gym' || tariff === 'personal-outside';
  return history.flatMap(item => {
    if (item.type === 'coverage' || item.type === 'billing-review') return matches(item.service) ? [item] : [];
    if (item.type === 'debt-adjustment') return matches(services[item.entry.serviceId]) ? [item] : [];
    if(item.type==='premium-visit')return tariff==='coaching'||tariff===tariffKey({kind:'personal',place:item.entry.place})?[item]:[];
    if (item.type === 'operation') {
      const operation = item.operation;
      if (operation.kind === 'session') return matches(services[operation.serviceId]) ? [item] : [];
      return operation.allocations.some(a => matches(services[a.serviceId])) ? [item] : [];
    }
    const source = item.row;
    const candidates = [...new Set(own.filter(s => s.block === source.block).map(servicePackage))];
    const fallback = source.kind === 'session' ? 'personal' : source.package ??
      (candidates.length === 1 ? candidates[0] : candidates.length ? null : source.block);
    const pkg = isPersonal ? 'personal' : tariff;
    if (isPersonal && source.place) {
      if (tariffKey({kind:'personal',place:source.place}) !== tariff) return [];
    } else if (isPersonal) {
      const personal = own.filter(s => s.kind === 'personal');
      const atPeriod = personal.filter(s => s.startsOn.slice(0,7) <= source.month && (!s.endsOn || s.endsOn.slice(0,7) >= source.month));
      const keys = new Set((atPeriod.length ? atPeriod : personal).map(tariffKey));
      if (keys.size !== 1 || !keys.has(tariff)) return [];
    }
    const values = Object.fromEntries(Object.entries(source.values).flatMap(([currency,amount]) => {
      const parts = source.packageParts?.[currency];
      const matched = parts ? parts[pkg] : fallback === pkg ? amount : 0;
      return matched > 0 ? [[currency,matched]] : [];
    }));
    return Object.keys(values).length ? [{...item,row:{...source,values}}] : [];
  });
}

export function clientHistoryByTariff(state, history, clientId) {
  const result = new Map();
  for (const tariff of Object.keys(TARIFF_LABELS)) {
    const entries = filterClientAccountHistory(state, history, clientId, tariff);
    if (entries.length) result.set(tariff, entries);
  }
  return result;
}

export function paymentTiming(due, today) {
  if (today < due) return 'upcoming';
  if (today === due) return 'today';
  return today <= addDays(due, PAYMENT_GRACE_DAYS) ? 'grace' : 'overdue';
}

function billingStart(service) {
  const starts = service.startsOn.slice(0,7);
  const first = service.billingFrom > starts ? service.billingFrom : starts;
  return Object.entries(service.billingReviews??{}).reduce((earliest,[month,review])=>
    review.decision==='charge' && month>=starts && month<earliest ? month : earliest,first);
}

function clientMovements(state, clientId) {
  return state.events.filter(event => event.type === 'client-movement' && event.clientId === clientId)
    .reverse().sort((a,b) => b.day.localeCompare(a.day) || b.at.localeCompare(a.at));
}

function activeOn(movements, date) {
  const event = movements.find(item => item.day <= date);
  return !event || event.status === 'Активный';
}

export function firstPastCharge(state, services, today = localDate()) {
  if (!services.length) return null;
  const credits = monthlyCredits(state,today);
  const events = clientMovements(state,services[0].clientId);
  for (const service of services) {
    for (let month = billingStart(service); month <= today.slice(0,7); month = nextMonth(month)) {
      const charge = chargeFor(credits,service,month);
      if (charge?.remaining && charge.due <= today && activeOn(events,charge.due)) return { ...charge, month, service };
    }
  }
  return null;
}

export function currentPaymentStatuses(state, today = localDate(), clientId) {
  const calendarMonth = today.slice(0,7);
  const credits = monthlyCredits(state,today);
  const result = new Map();
  const movements = new Map();
  const personal=personalSettlements(state,today,clientId);
  for (const service of Object.values(accounting(state).services)) {
    const client = state.clients[service.clientId];
    if ((clientId && clientId !== service.clientId) || client?.status !== 'Активный' || client.mergedInto) continue;
    const active = activeService(service,today);
    if (service.kind === 'personal') {
      if (!service.oneOff && !active) continue;
      const { balance, used } = personalBalance(personal.get(service.id));
      if (service.oneOff && balance >= 0) continue;
      result.set(service.id, { type:balance < 0 ? 'pending' : balance > 0 || used ? 'paid' : 'none', balance, used });
      continue;
    }
    if (!active) continue;
    if (!movements.has(service.clientId)) movements.set(service.clientId,clientMovements(state,service.clientId));
    const events = movements.get(service.clientId);
    let previous;
    const first = billingStart(service);
    let month = calendarMonth;
    if (service.pauses?.some(pause=>pause.kind==='freeze')) {
      for (let prior = nextMonth(month,-1); prior >= first && dueDate(service,prior) >= calendarMonth+'-01'; prior = nextMonth(month,-1)) {
        month = prior;
      }
    }
    const earliest = service.coveredThrough >= first ? nextMonth(service.coveredThrough) : first;
    for (let period = earliest; period < month; period = nextMonth(period)) {
      const bill = chargeFor(credits,service,period);
      if (!bill?.remaining || !activeOn(events,bill.due)) continue;
      previous ??= { month:period, due:bill.due, remaining:0, timing:paymentTiming(bill.due,today) };
      previous.remaining += bill.remaining;
    }
    const charge = chargeFor(credits,service,month);
    const next = service.billingFrom > month ? service.billingFrom : nextMonth(month);
    if (!charge || !charge.remaining || !activeOn(events,charge.due)) {
      let nextPeriod = service.coveredThrough >= next ? nextMonth(service.coveredThrough) : next;
      let nextCharge = chargeFor(credits,service,nextPeriod);
      while (nextCharge && !nextCharge.remaining) {
        nextPeriod = nextMonth(nextPeriod);
        nextCharge = chargeFor(credits,service,nextPeriod);
      }
      result.set(service.id,{ ...charge, month, type:charge?.remaining === 0 ? 'paid' : 'none', nextDue:nextCharge?.due,
        ...(nextCharge && {nextPeriod}), previous });
      continue;
    }
    const timing = paymentTiming(charge.due,today);
    result.set(service.id,{ ...charge, month, timing, type:timing === 'overdue' ? 'overdue' : 'pending', previous });
  }
  return result;
}

export function clientPaymentStatuses(state, today = localDate()) {
  const services = accounting(state).services;
  const result = new Map();
  const priority = { paid:1, pending:2, overdue:3 };
  for (const [serviceId, { type:current, previous }] of currentPaymentStatuses(state,today)) {
    const older = previous?.timing === 'overdue' ? 'overdue' : previous ? 'pending' : 'none';
    const type = (priority[older] ?? 0) > (priority[current] ?? 0) ? older : current;
    if (type === 'none') continue;
    const { clientId } = services[serviceId];
    if (priority[type] > (priority[result.get(clientId)] ?? 0)) result.set(clientId,type);
  }
  return result;
}

export function paymentReminders(state, today = localDate(), days, {clientId, requireReminder=true}={}) {
  const book = accounting(state);
  const credits = monthlyCredits(state, today);
  const next = [];
  for (const service of Object.values(book.services)) {
    const client = state.clients[service.clientId];
    if (service.kind === 'personal' || (clientId && service.clientId !== clientId) || (requireReminder && !service.reminder) || client?.role !== 'Клиент' || client.mergedInto || client.status !== 'Активный') continue;
    const horizon = addDays(today, days ?? book.reminders[service.block] ?? DEFAULT_REMINDERS[service.block]);
    const events = clientMovements(state,service.clientId);
    const first = billingStart(service);
    for (let month = first; month <= horizon.slice(0, 7); month = nextMonth(month)) {
      const due = dueDate(service, month);
      if (service.endsOn && due > service.endsOn) break;
      if (due > horizon || (service.coveredThrough && month <= service.coveredThrough)) continue;
      if (!activeOn(events,due)) continue;
      const remaining = chargeFor(credits,service,month)?.remaining ?? 0;
      if (remaining > 0) next.push({ service, month, due, remaining });
    }
  }
  return next.sort((a, b) => a.due.localeCompare(b.due) || a.service.id.localeCompare(b.service.id));
}

export function movementFor(state, month) {
  return state.events.filter(e => e.type === 'client-movement' && e.movement && e.day.startsWith(month + '-'))
    .sort((a, b) => b.day.localeCompare(a.day) || b.at.localeCompare(a.at));
}
