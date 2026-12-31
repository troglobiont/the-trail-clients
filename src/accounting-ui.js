import * as A from './accounting.js';
import { addDays, localDate, validDate } from './model-utils.js';
import { changeImportedPayment, editableImportedPayment, importedPaymentOriginal, ledgerRows } from './ledger-import.js';
import { teamMonthFinance } from './team.js';
import { inlineSelect } from './inline-select.js';
import { createReceiptRates, receiptEquivalent, receiptGoal, receiptProjection } from './receipt-equivalent.js';
import { financeDifference, saveWeeklyFinanceCheckpoint, weeklyFinance } from './weekly-finance.js';

const today = () => localDate();
const currencyOptions = A.CURRENCIES.map(c => [c, ({ RSD: 'RSD · динары', RUB: 'RUB · рубли', EUR: 'EUR · евро', USD: 'USD · доллары' })[c]]);
const statementLabels = {belgrade:'Групповые · Белград', online:'Онлайн', personal:'Персональные'};
const totals = amounts => A.CURRENCIES.filter(c => c in amounts).map(c => A.money(amounts[c], c)).join(' · ') || '—';
const monthFormat = new Intl.DateTimeFormat('ru-RU', { month:'long',year:'numeric',timeZone:'UTC' });
const monthLabel = month => monthFormat.format(new Date(month + '-15T12:00:00Z')).replace(/\s*г\.$/, '');
const monthName = month => monthLabel(month).replace(/\s\d{4}$/, '');
const capitalize = value => value[0].toUpperCase() + value.slice(1);
const longDateFormat = new Intl.DateTimeFormat('ru-RU', {day:'numeric',month:'long',timeZone:'UTC'});
const longDate = date => longDateFormat.format(new Date(date + 'T12:00:00Z'));
const monthList = new Intl.ListFormat('ru-RU', {type:'conjunction'});
const isMonthly = service => service.kind !== 'personal';
const paymentLabels = {paid:'Закрыто',upcoming:'Срок впереди',due:'К оплате',overdue:'Просрочено'};
const tariffOptions = Object.entries(A.TARIFF_LABELS).map(([key,label])=>[key,
  key==='gym'?'План Gym · тренировочный план':label]);

export function createAccountingUI({ state, el, append, button, row, field, input, select, text, section, modal, commit, render, formatDate, openClient, navigate, message, importLedger, searchClients, activateClient, pauseClientTariff, canManageTeam, readAccountingSchedule }) {
  let month = today().slice(0, 7);
  let tab = 'summary';
  let operationFilter = 'all';
  let registerFilter = 'all';
  let openScope = 'all';
  let adminTariff = 'belgrade';
  let includeOtherTariffs = false;
  const operationBatches = new Map();
  const historyFilters = new Map();
  let billingReviewLimit = 6;
  const rates = createReceiptRates({storage:globalThis.localStorage});
  const book = () => A.accounting(state());
  const findService = id => book().services[id];
  const serviceTitle = A.tariffLabel;
  const clientName = id => state().clients[id]?.name || 'Клиент';

  function totalDisplay(amounts) {
    const unit = currency=>el('span',A.money(amounts[currency],currency),'money-amount');
    const extra = A.CURRENCIES.filter(c=>c!=='RSD'&&c in amounts);
    const rsd = 'RSD' in amounts && append(el('span',null,'account-currency-line'),unit('RSD'),extra.length&&' ·');
    const rest = extra.length&&append(el('span',null,'account-currency-line'),...extra.flatMap((c,i)=>i?[' · ',unit(c)]:[unit(c)]));
    return append(el('h2',null,'account-total'),rsd,rest,!(rsd||rest)&&'—');
  }

  function editReceiptGoal(period, goal) {
    const saved = state().settings.monthlyReceiptGoals?.[period];
    const previous = A.nextMonth(period,-1);
    const receipts = A.combinedSummary(state(),previous).receipts;
    modal('Финансовая цель',form=>{
      const amount = moneyInput(goal);
      const growth = numberInput(saved?.growth??0,-100,1000);
      growth.step = '0.1';
      const note = el('textarea');
      note.rows = 2;
      note.maxLength = 300;
      note.value = saved?.note??'';
      const calculation = el('div',null,'stack');
      let quotes = rates.read(), loading = true;
      const update = () => {
        const result = receiptEquivalent(receipts,quotes,goal);
        const forecast = receiptProjection(result.total,growth.value.trim()===''?NaN:Number(growth.value));
        calculation.replaceChildren(line('Поступления за '+monthLabel(previous),'',
          result.total==null ? totals(receipts) : (result.used?.length?'≈ ':'')+A.money(result.total,'RSD')));
        if (result.missing) calculation.append(text(loading?'Загружаю курс для расчёта':'Курс недоступен для '+result.missing.join(', ')));
        else if (result.total===0) calculation.append(text('За прошлый месяц поступлений нет.'));
        else if (forecast!=null) calculation.append(line('Ориентир на '+monthLabel(period),'Предыдущий месяц с учётом ожидаемого изменения',A.money(forecast,'RSD')),
          ...(forecast>0?[button('Использовать ориентир',()=>{amount.value=String(forecast/100);},'subtle')]:[]));
      };
      growth.addEventListener('input',update);
      append(form,text(monthLabel(period)),calculation,field('Ожидаемое изменение, %',growth),
        field('Цель за месяц, RSD',amount),field('Почему такая цель',note),
        typeof saved==='undefined' && text('Начальная цель — 500 000 RSD. Можно изменить вручную или взять ориентир.'));
      update();
      void rates.refresh(receipts).then(result=>{quotes=result;loading=false;if(form.isConnected)update();});
      return () => {
        const fraction = Number(growth.value);
        if (growth.value.trim()===''||!Number.isFinite(fraction)||fraction<-100||fraction>1000) throw Error('Укажи изменение от −100% до 1 000%');
        return commit(snapshot=>{
          (snapshot.settings.monthlyReceiptGoals??={})[period] = {amount:A.amountMinor(amount.value),growth:fraction,note:note.value.trim()};
        });
      };
    });
  }

  function receiptPanel(amounts) {
    const period = month;
    const goal = receiptGoal(state().settings,period);
    const panel = el('div',null,'panel stack account-receipt-target');
    const rateFormat = new Intl.NumberFormat('ru-RS',{maximumFractionDigits:4});
    const draw = (quotes, loading=false) => {
      const result = receiptEquivalent(amounts,quotes,goal);
      const {total,used=[],percent,remaining,missing} = result;
      const quoteDays = [...new Set(used.map(rate=>rate.date))];
      const quoteLabels = used.map(rate=>rate.base+' '+rateFormat.format(rate.rate)+
        (quoteDays.length>1?' ('+formatDate(rate.date)+')':''));
      const caption = quoteLabels.length && [
        quoteDays.length===1?'Курс на '+formatDate(quoteDays[0]):'Курсы',
        quoteLabels.join(' · '),'НБС'
      ].join(' · ');
      const bar = total!=null && el('progress',null,'receipt-progress');
      if (bar) {
        bar.max = 100;
        bar.value = Math.min(100,percent);
        bar.setAttribute('aria-label','Выполнение месячной цели');
      }
      panel.replaceChildren(text('Получено за месяц'),
        total!=null ? el('h2',(used.length?'≈ ':'')+A.money(total,'RSD'),'account-total') : totalDisplay(amounts),
        ...(caption?[text(caption,'receipt-quote small')]:[]),
        ...(missing?[text(loading?'Загружаю курс для пересчёта':'Курс недоступен · '+missing.join(', '),'receipt-quote small')]:[]),
        append(el('div',null,'row between receipt-goal'),button('Финансовая цель · '+A.money(goal,'RSD'),()=>editReceiptGoal(period,goal),'subtle'),
          total!=null&&el('strong',percent+'%')),
        ...(bar?[bar,text(remaining>0?'Осталось до цели '+A.money(remaining,'RSD'):'Цель достигнута')]:[]));
    };
    draw(rates.read(),true);
    void rates.refresh(amounts).then(quotes=>{if(panel.isConnected)draw(quotes);});
    return panel;
  }

  function line(title, detail = '', value = '', action) {
    const item = action ? button('', action, 'account-line account-link') : el('div', null, 'account-line');
    const heading = append(el('span', null, 'account-label'), el('span', title), detail && el('small', detail));
    const amounts = value && (typeof value === 'object' ? value : append(el('span',null,'account-value'),...String(value).split(' · ')
      .flatMap((part,i)=>i?[' · ',el('span',part,'money-amount')]:[el('span',part,'money-amount')])));
    return append(item, heading, amounts);
  }

  function group(title, ...items) {
    return append(el('section', null, 'account-section'), el('h2', title), ...items);
  }

  function summaryFold(title, key, items) {
    const fold = section(title,key,items);
    fold.classList.add('account-summary-fold');
    return fold;
  }

  function moneyInput(value) {
    const control = input('text', value == null ? '' : String(value / 100));
    control.inputMode = 'decimal';
    control.maxLength = 16;
    return control;
  }

  function dateInput(value = today(), past = true) {
    const control = input('date', value);
    if (past) control.max = today();
    return control;
  }

  function recordedDate(control) {
    if (control.value > today()) throw Error('Укажи дату фактической операции');
    return control.value;
  }

  const activeServices = () => Object.values(book().services).filter(s =>
    !s.oneOff && state().clients[s.clientId].status === 'Активный' && A.activeService(s, today()));
  const activeClientIds = () => new Set(activeServices().map(s => s.clientId));
  const serviceCaption = s => s.oneOff ? 'Разово · ' + serviceTitle(s) : serviceTitle(s);

  function tariffButtons(options, selected, onSelect, label='Тариф') {
    const controls = el('div',null,'row catalog-quick');
    controls.setAttribute('role','group');
    controls.setAttribute('aria-label',label);
    for (const [value,label] of options) {
      const control = button(label,()=>{
        selected = onSelect(value);
        for (const item of controls.children) item.setAttribute('aria-pressed',String(item.dataset.tariff === selected));
      });
      control.dataset.tariff = value;
      control.setAttribute('aria-pressed',String(value === selected));
      controls.append(control);
    }
    return controls;
  }

  function quickOptions(clientId, services = activeServices().filter(s => s.clientId === clientId),
      statuses = A.currentPaymentStatuses(state(),today(),clientId)) {
    const order = Object.keys(A.TARIFF_LABELS);
    return services.slice().sort((a,b) => order.indexOf(A.tariffKey(a)) - order.indexOf(A.tariffKey(b))).map(service => {
      const status = statuses.get(service.id);
      const next = service.pauses?.length && status?.type === 'none' ? status.nextPeriod : null;
      return {kind:'payment',service,label:'Принять оплату',
        period:isMonthly(service) ? status?.previous?.month ?? next ?? status?.month ?? today().slice(0,7) : null};
    });
  }

  function quickClientPicker(confirmation) {
    modal('Быстрая запись', form => {
      const search = input('search', '', 'Поиск (фамилия имя)');
      search.setAttribute('aria-label', 'Поиск (фамилия имя)');
      search.autofocus = true;
      const list = el('div', null, 'stack account-picker');
      const eligible = activeClientIds();
      const update = () => {
        const matches = searchClients(search.value).filter(client => eligible.has(client.id));
        list.replaceChildren(...matches.slice(0, 10).map(client => line(client.name, '', '›', () =>
          quickEntry(client.id, null, true))));
        if (!matches.length) list.append(text('Клиенты с действующими тарифами не найдены'));
        if (matches.length > 10) list.append(text('Уточни имя, чтобы увидеть остальные результаты'));
      };
      search.addEventListener('input', update);
      form.addEventListener('submit', e => {
        e.preventDefault();
        if (list.querySelectorAll('button').length === 1) list.querySelector('button').click();
      });
      const saved = confirmation && append(el('div', null, 'row between account-confirmation'), el('span', confirmation.label),
        confirmation.undo && button('Отменить запись', async () => { await confirmation.undo(); saved.remove(); }, 'subtle'));
      if (saved) saved.setAttribute('role', 'status');
      append(form, saved, search, list);
      update();
    }, { saveLabel:null });
  }

  function editClientAdvance(clientId,existing) {
    if(existing?.advance?.reconciled){
      message('Поступление закрыто по сверке. Для изменения сначала отмени его.');
      return;
    }
    modal(existing?'Изменить аванс':'Внести аванс',(form,enable)=>{
      const doc=form.ownerDocument;
      const date=dateInput(existing?.date),amount=moneyInput(existing?.amount);
      const defaultCurrency=existing?.currency??A.clientServices(state(),clientId)
        .find(service=>A.activeService(service,today())&&service.kind==='personal')?.currency??'RSD';
      const currency=inlineSelect(doc,currencyOptions,defaultCurrency,'Валюта');
      const scope=inlineSelect(doc,Object.entries(A.ADVANCE_SCOPES),existing?.advance.scope??'personal','Назначение');
      const note=el('textarea');
      note.maxLength=300;
      note.rows=2;
      note.value=existing?.note??'';
      const debtField=el('div'),part=moneyInput(existing?.allocations[0]?.part);
      const partField=field('Сколько зачесть в долг',part);
      const preview=text(''),scopeHint=text('');
      preview.setAttribute('role','status');
      let debts=[],debtSelection;
      const previous=existing?.allocations[0];
      const initialDebt=existing?.sessionId??(previous&&previous.serviceId+'/'+previous.month);
      function selectedDebt(){
        return debts.find(item=>item.key===debtSelection.value);
      }
      function show(){
        const debt=selectedDebt();
        partField.hidden=!debt;
        scopeHint.textContent=scope.value==='any'?'Группа в день оплаты и проведённые персональные.':'Зал и улица после проведения занятия.';
        enable(false);
        preview.textContent='';
        if(!amount.value.trim())return;
        try{
          const total=A.amountMinor(amount.value);
          const applied=debt?A.amountMinor(part.value):0;
          if(!validDate(date.value)||date.value>today())throw Error('Укажи фактическую дату получения');
          if(debt&&applied>debt.remaining)throw Error('Зачёт больше остатка долга');
          if(applied>=total)throw Error('Если вся сумма идёт в долг, запиши обычную оплату');
          preview.textContent=[applied>0&&'В погашение '+A.money(applied,currency.value),
            'В аванс '+A.money(total-applied,currency.value)].filter(Boolean).join(' · ');
          enable(true);
        }catch(error){preview.textContent=error.message;}
      }
      function loadDebts(){
        const selected=debtSelection?.value??initialDebt??'';
        debts=A.advanceDebtOptions(state(),clientId,currency.value,today(),existing?.id)
          .filter(item=>item.due<=date.value);
        debtSelection=inlineSelect(doc,[['','Без погашения долга'],...debts.map(item=>
          [item.key,serviceTitle(item.service)+' · '+(item.month?monthLabel(item.month):formatDate(item.due))+
            ' · '+A.money(item.remaining,currency.value)])],selected,'Зачесть в долг');
        debtSelection.element.addEventListener('change',()=>{
          const debt=selectedDebt();
          part.value=debt?String(debt.remaining/100):'';
          show();
        });
        debtField.replaceChildren(debtSelection.field);
        show();
      }
      for(const control of [amount,part])control.addEventListener('input',show);
      date.addEventListener('input',loadDebts);
      currency.element.addEventListener('change',loadDebts);
      scope.element.addEventListener('change',show);
      append(form,text(clientName(clientId),'account-form-client'),field('Дата получения',date),
        append(el('div',null,'account-fields'),field('Получено',amount),currency.field),
        scope.field,scopeHint,debtField,partField,field('Комментарий',note),preview);
      if(existing)correction(form,existing);
      loadDebts();
      return async()=>{
        const selected=selectedDebt();
        await commit(s=>A.saveClientAdvance(s,{clientId,date:recordedDate(date),amount:A.amountMinor(amount.value),currency:currency.value,
          scope:scope.value,note:note.value,expected:existing,
          debt:selected&&{key:selected.key,amount:A.amountMinor(part.value),expectedRemaining:selected.remaining}}));
        message(existing?'Аванс обновлён':'Аванс внесён');
      };
    },{saveLabel:existing?'Сохранить':'Внести аванс'});
  }

  function quickEntry(clientId, selection, fromAccount = false, {tariffs, scheduled} = {}) {
    const options = tariffs ?? (selection ? [selection] : quickOptions(clientId));
    if (!options.length) return noService(clientId);
    const title = scheduled ? 'Запись по тренировке' : selection?.label ?? 'Быстрая оплата';
    let confirmation;
    modal(title, (form, setSaveEnabled) => {
      const details = el('div',null,'stack');
      const expenses = scheduled && trainingExpenses(form,clientId,scheduled);
      let selected = options[0];
      let selectedDate = scheduled?.date || selection?.date || today();
      let save;
      const show = () => {
        const {service,period:paidPeriod,amount:providedAmount} = selected;
        const monthly = isMonthly(service);
        const canRecordSession = !monthly && !selection;
        const date = dateInput(selectedDate);
        date.addEventListener('change',()=>{if(date.value)selectedDate=date.value;});
        const place = select(A.PLACES,service.place || 'Зал');
        const rate = moneyInput(service.rate);
        const period = input('month',paidPeriod || today().slice(0,7));
        const received = moneyInput();
        const receivedOn = scheduled && dateInput(selectedDate);
        const receivedOnField = scheduled && append(el('details',null,'fold'),
          el('summary','Дата оплаты'),append(el('div',null,'fold-body'),field('Дата получения',receivedOn)));
        const recordSession = input('checkbox');
        recordSession.checked = Boolean(scheduled);
        const paid = input('checkbox');
        const priorPayment = scheduled && book().operations[scheduled.paymentId];
        paid.disabled = Boolean(priorPayment && !priorPayment.voided);
        const separate = input('checkbox');
        const alreadyRecorded = scheduled && A.hasManualSession(state(),service.id,scheduled.date);
        const sessionField = append(el('label',null,'checkbox'),recordSession,el('span','Занятие проведено'));
        const paidField = append(el('label',null,'checkbox'),paid,el('span',scheduled ? 'Получены новые деньги' : 'Оплата получена'));
        const receivedField = field('Получено, ' + service.currency,received);
        const dateLabel = el('span');
        const placeField = field('Место',place);
        const rateField = field('Стоимость занятия, ' + service.currency,rate);
        const note = text('');
        const changes = append(el('details',null,'fold'),el('summary','Дата и детали'),
          append(el('div',null,'stack fold-body'),append(el('label'),dateLabel,date),
            canRecordSession && placeField,canRecordSession && rateField));
        const advanced = button('Другая валюта или распределение',()=>{
          const suggested = received.value.trim() ? A.amountMinor(received.value) : undefined;
          editPayment({clientId,serviceId:service.id,period:period.value,suggested,fromAccount,paymentDate:date.value,
            onSaved:fromAccount ? () => quickClientPicker({label:'Оплата записана'}) : undefined});
        },'subtle');
        const recalc = () => {
          const session = recordSession.checked;
          if (expenses) expenses.field.hidden = !session;
          const payment = !canRecordSession || paid.checked;
          setSaveEnabled(session || payment);
          receivedField.hidden = !payment;
          if (receivedOnField) receivedOnField.hidden = !paid.checked || selectedDate === today();
          dateLabel.textContent = session ? payment ? 'Дата занятия и оплаты' : 'Дата занятия' : 'Дата получения';
          placeField.hidden = rateField.hidden = !session;
          advanced.hidden = !payment || session;
          changes.hidden = !session && !payment;
          note.textContent = '';
          if (session) {
            if (!received.dataset.edited) received.value = rate.value;
            const balance = A.availablePersonalAdvance(state(),service,date.value||today(),scheduled?service.place:place.value);
            if (scheduled) {
              const covered = Math.min(service.rate,Math.max(0,balance));
              const value = amount => A.money(amount,service.currency);
              if (!payment) note.textContent = covered === service.rate
                ? 'Из аванса '+value(covered)+' · останется '+value(balance-covered)
                : [covered && 'Из аванса '+value(covered),'К оплате '+value(service.rate-covered)].filter(Boolean).join(' · ');
            } else if (!payment && balance > 0) note.textContent = 'Занятие будет учтено в остатке аванса';
          } else if (monthly) {
            const charge = A.monthlyCharge(state(),service,period.value);
            const remaining = charge?.remaining ?? service.rate;
            received.value = remaining ? String(remaining/100) : '';
            if (charge && !charge.remaining) note.textContent = charge.coverageOnly
              ? 'Месяц закрыт. Здесь можно записать полученные деньги.' : 'Этот месяц уже оплачен';
            else if (ledgerRows(state(),{clientId,period:period.value})
              .some(entry => entry.block === service.block && ['review','shared'].includes(entry.kind))) {
              note.textContent = 'Есть запись из бухгалтерии для сверки';
            }
          } else if (!received.dataset.edited) {
            const {balance} = A.serviceBalance(state(),service.id);
            received.value = String((balance < 0 ? -balance : service.rate)/100);
          }
        };
        period.addEventListener('change',recalc);
        date.addEventListener('change',recalc);
        place.addEventListener('change',recalc);
        recordSession.addEventListener('change',recalc);
        paid.addEventListener('change',recalc);
        rate.addEventListener('input',recalc);
        received.addEventListener('input',()=>{received.dataset.edited='true';});
        recalc();
        if (providedAmount != null) received.value = String(providedAmount/100);
        details.replaceChildren(...[
          selection && text(serviceCaption(service)),
          scheduled && text([formatDate(scheduled.date),A.money(service.rate,service.currency)].join(' · ')),
          alreadyRecorded && text('На эту дату уже записано занятие по этому тарифу. Проверь историю клиента.','warning-text small'),
          alreadyRecorded && append(el('label',null,'checkbox'),separate,el('span','Это другое занятие')),
          canRecordSession && sessionField, canRecordSession && paidField,
          paid.disabled && text('Поступление по этой записи уже внесено'),
          receivedField,receivedOnField,monthly && field('Оплаченный месяц',period),note,!scheduled && changes,!scheduled && advanced
        ].filter(Boolean));
        save = async () => {
          const actualDate = recordedDate(date);
          const session = recordSession.checked;
          const payment = !canRecordSession || paid.checked;
          if (!session && !payment) throw Error('Отметь занятие или оплату');
          const amount = payment && A.amountMinor(received.value);
          const costs = session && expenses ? expenses.read() : null;
          let added = [];
          const saved = await commit(s => {
            if (scheduled) {
              const operations = A.recordCalendarSession(s,{...scheduled,clientId,serviceId:service.id,
                currency:service.currency,amount:service.rate,place:service.place,received:amount,
                receivedOn:payment&&recordedDate(receivedOn),separate:separate.checked,performed:session});
              if (costs) added = A.saveTrainingExpenses(s,costs);
              return operations;
            }
            const fresh = A.accounting(s).services[service.id];
            if (!fresh || fresh.clientId !== clientId || fresh.kind !== service.kind || fresh.currency !== service.currency) {
              throw Error('Условия услуги изменились. Открой запись заново');
            }
            if (session) {
              const values = {serviceId:service.id,date:actualDate,place:place.value,currency:service.currency,
                amount:A.amountMinor(rate.value),note:''};
              return payment ? A.savePaidSession(s,values,amount) : [A.saveOperation(s,{...values,kind:'session'})];
            }
            return [A.saveOperation(s,{kind:'payment',date:actualDate,amount,currency:service.currency,payer:'',note:'',
              allocations:[{serviceId:service.id,month:monthly ? period.value : null,part:amount,credit:amount}]})];
          });
          const label = added.length ? 'Занятие и расходы к возмещению записаны' :
            session ? payment ? 'Занятие и оплата записаны' : 'Занятие записано' : 'Оплата записана';
          const undo = () => commit(s => {
            for (const item of saved) {
              if (JSON.stringify(A.accounting(s).operations[item.id]) !== JSON.stringify(item)) throw Error('Запись уже изменилась. Открой историю для исправления');
            }
            if (added.length) {
              const open = A.reimbursementsByClient(s,clientId).people.get(clientId)?.open ?? [];
              for (const entry of added) {
                const current = open.find(item=>item.entry.id===entry.id);
                if (!current || current.remaining!==entry.amount || current.entry.status!=='open' ||
                    current.entry.updatedAt!==entry.updatedAt) throw Error('Расход уже изменён или возмещён. Проверь историю');
                A.setReimbursementStatus(s,entry.id,'void','open');
              }
            }
            for (const item of saved) A.setVoided(s,item.id,true);
          });
          if (fromAccount) confirmation = {label,undo};
          else message(label,false,{label:'Отменить запись',run:undo});
        };
      };
      const labels = options.map(({service}) => {
        const same = options.filter(item => serviceTitle(item.service) === serviceTitle(service));
        const name = same.length === 1 ? serviceTitle(service)
          : serviceTitle(service) + ' · ' + A.money(service.rate,service.currency) + ' · ' + formatDate(service.startsOn);
        return [service.id,name];
      });
      append(form,text(clientName(clientId),'account-form-client'),
        !selection&&!scheduled&&button('Внести аванс',()=>editClientAdvance(clientId),'subtle'),
        (!selection && (!scheduled || options.length>1)) && tariffButtons(labels,selected.service.id,id=>{
          if (selected.service.id === id) return id;
          selected = options.find(option => option.service.id === id);
          show();
          return id;
        }),details,expenses?.field);
      show();
      return () => save();
    },{onSaved:fromAccount ? () => quickClientPicker(confirmation) : selection?.onSaved});
  }

  function scheduledSession(clientId, scheduled, services) {
    quickEntry(clientId,null,false,{scheduled,tariffs:services.map(service=>({service}))});
  }

  function numberInput(value, min, max) {
    const control = input('number', value);
    control.min = min;
    control.max = max;
    control.step = '1';
    return control;
  }

  function assistantVisit({ clientId, transcript, day, place, amount, currency, services, checkPayment, paymentOnly, draftKey, onSaved }) {
    modal(paymentOnly?'Записать оплату за персональную тренировку':'Записать персональное занятие', (form, setSaveEnabled) => {
      const missing = !services.length;
      const selected = select(services.map(s=>[s.id, serviceCaption(s)+' · '+A.money(s.rate,s.currency)]),services[0]?.id);
      const date = dateInput(day);
      const location = select(A.PLACES,place||services[0]?.place||'Зал');
      const rate = moneyInput();
      const moneyUnit = select(currencyOptions,currency||'RSD');
      const rateLabel = el('span','Стоимость занятия');
      const paid = select([['','Выбери статус'],['pending','К оплате'],['received','Оплачено']],checkPayment?'':'pending');
      const dateLabel = el('span','Дата занятия');
      const paidField = field('Статус оплаты',paid);
      const receivedOn = dateInput();
      const received = moneyInput(amount);
      const receivedLabel = el('span');
      const moneyFields = append(el('div',null,'stack'),field('Дата получения',receivedOn),append(el('label'),receivedLabel,received));
      const body = el('div',null,'stack');
      const actions = row();
      const warning = missing && text('У клиента нет подходящего тарифа на персональную тренировку'+(place?' · '+place:''),'warning-text small');
      let mode = missing ? '' : 'existing';
      let receivedEdited = amount != null;
      const sync = () => {
        const unit = selected.value ? findService(selected.value)?.currency : moneyUnit.value;
        const onlyPayment = paymentOnly && mode==='tariff';
        dateLabel.textContent = onlyPayment ? 'Тариф действует с' : 'Дата занятия';
        rateLabel.textContent = (onlyPayment ? 'Ставка за занятие, ' : 'Стоимость занятия, ')+unit;
        receivedLabel.textContent = 'Получено, '+unit;
        paidField.hidden = onlyPayment;
        moneyFields.hidden = !onlyPayment && paid.value !== 'received';
        if (!receivedEdited) received.value = rate.value;
        setSaveEnabled(!!mode&&(onlyPayment||!!paid.value));
      };
      function establishMode(next) {
        mode = next;
        for (const control of actions.children) control.setAttribute('aria-pressed',String(control.dataset.mode===mode));
        body.hidden = false;
        sync();
      }
      if (missing) for (const [key,label] of [['once','Разовое занятие'],['tariff','Добавить тариф']]) {
        const control=button(label,()=>establishMode(key));
        control.dataset.mode=key;
        control.setAttribute('aria-pressed','false');
        actions.append(control);
      }
      actions.classList.add('catalog-quick');
      const updateService = () => {
        const service=findService(selected.value);
        if (service) {
          location.value=place||service.place;
          rate.value=String(service.rate/100);
        } else {
          const rates = new Set(activeServices().filter(s=>s.kind==='personal'&&s.place===location.value&&s.currency===moneyUnit.value).map(s=>s.rate));
          const suggested=amount ?? (rates.size===1?[...rates][0]:null);
          rate.value=suggested==null?'':String(suggested/100);
        }
        sync();
      };
      selected.addEventListener('change',updateService);
      rate.addEventListener('input',sync);
      moneyUnit.addEventListener('change',sync);
      paid.addEventListener('change',sync);
      received.addEventListener('input',()=>{receivedEdited=true;});
      append(body,!missing&&field('Тариф',selected),append(el('label'),dateLabel,date),field('Место',location),
        append(el('div',null,'account-fields'),append(el('label'),rateLabel,rate),missing&&field('Валюта',moneyUnit)),
        paidField,moneyFields);
      body.hidden=missing;
      const context=[place,formatDate(day)].filter(Boolean).join(' · ');
      append(form,text(clientName(clientId),'account-form-client'),text(transcript),text(context),warning,missing&&actions,body);
      updateService();
      return async () => {
        const sessionDate=recordedDate(date);
        const onlyPayment=paymentOnly&&mode==='tariff';
        const payment=onlyPayment||paid.value==='received'?{amount:A.amountMinor(received.value),date:recordedDate(receivedOn)}:null;
        const values={clientId,serviceId:selected.value||null,oneOff:mode==='once',place:location.value,
          currency:selected.value ? findService(selected.value)?.currency : moneyUnit.value,
          rate:A.amountMinor(rate.value),date:sessionDate,payment,paymentOnly:onlyPayment};
        await commit(s=>{
          A.savePersonalVisit(s,values);
          delete s.settings.drafts?.[draftKey];
        });
        message(onlyPayment?'Тариф и оплата записаны':payment?'Занятие и оплата записаны':'Занятие записано');
      };
    }, {onSaved});
  }

  function memo(label, value = '') {
    const control = input('text', value);
    control.maxLength = 300;
    return [field(label, control), control];
  }

  function editPaymentDay(service, initialMonth) {
    modal('Перенести срок оплаты', form => {
      const period = input('month',initialMonth);
      period.min = service.startsOn.slice(0,7);
      if (service.endsOn) period.max = service.endsOn.slice(0,7);
      const day = numberInput(A.paymentDay(service,period.value),1,31);
      const mode = select([['from','Начиная с этого месяца'],['once','Только в этом месяце']],'from');
      period.addEventListener('change',() => { day.value = A.paymentDay(service,period.value); });
      append(form,text(serviceTitle(service)),field('Месяц',period),field('Новый день оплаты',day),field('Применить',mode),
        text('Меняется срок оплаты. Даты и суммы полученных платежей сохраняются.'));
      return async () => {
        await commit(s => A.movePaymentDay(s,service.id,period.value,Number(day.value),mode.value));
        message('Срок оплаты изменён');
      };
    });
  }

  function monthlyDebtPeriods(clientId, through = today().slice(0,7)) {
    const date = today();
    const period = date.slice(0,7);
    const client = A.openMonthlyPayments(state(),through > period ? through : period,date)
      .find(entry=>entry.client.id===clientId);
    return client ? [...client.charges,...client.prior].sort((a,b)=>b.month.localeCompare(a.month)) : [];
  }

  function editMonthlyDebt(clientId, preferred) {
    const periods = monthlyDebtPeriods(clientId,preferred?.month);
    if (!periods.length) return message('Открытых начислений по месячным тарифам нет',true);
    const targets = periods.map(({service,month,charge})=>({service,month,remaining:charge.remaining,due:charge.due}));
    const initial = targets.findIndex(target=>target.month===preferred?.month && target.service.id===preferred.serviceId);
    editDebtAdjustment(targets,Math.max(0,initial));
  }

  function editDebtAdjustment(targets, initial = 0) {
    let target = targets[initial];
    modal('Урегулировать долг', form => {
      const period = target.month && inlineSelect(form.ownerDocument,targets.map(({month,service,remaining},index)=>
        [String(index),[monthLabel(month),serviceTitle(service),A.money(remaining,service.currency)].join(' · ')]),
      String(initial),'Месяц');
      const amount = moneyInput(target.remaining);
      const method = inlineSelect(form.ownerDocument,[['waive','Списать долг'],['offset','Зачесть расходы']],'waive','Как закрыть долг');
      const [reasonField,reason] = memo('Причина или договорённость');
      const after = text(''), balance = el('div');
      const currency = el('span');
      const update = () => {
        try {
          const left = target.remaining - A.amountMinor(amount.value);
          after.textContent = left >= 0 ? 'После корректировки к оплате '+A.money(left,target.service.currency) : 'Сумма больше открытого остатка';
        } catch { after.textContent = ''; }
      };
      const drawTarget = () => {
        amount.value = String(target.remaining / 100);
        currency.textContent = 'Сумма, '+target.service.currency;
        balance.replaceChildren(line('К оплате',target.due ? 'Срок '+formatDate(target.due) :
          [formatDate(target.session.date),target.session.place].join(' · '),A.money(target.remaining,target.service.currency)));
        update();
      };
      if (period) period.element.addEventListener('change',()=>{
        target = targets[Number(period.value)];
        drawTarget();
      });
      amount.addEventListener('input',update);
      drawTarget();
      append(form,text(clientName(target.service.clientId)+(period ? '' : ' · '+serviceTitle(target.service))),
        period&&period.field,balance,method.field,append(el('label'),currency,amount),reasonField,after,
        period&&button('Перенести срок оплаты',()=>editPaymentDay(target.service,target.month),'subtle'));
      return async () => {
        const request = {serviceId:target.service.id,month:target.month,sessionId:target.session?.id,
          method:method.value,amount:A.amountMinor(amount.value),note:reason.value,expectedRemaining:target.remaining};
        const saved = await commit(s=>A.saveDebtAdjustment(s,request));
        message(request.month ? 'Долг за '+monthLabel(request.month)+' скорректирован' : 'Долг скорректирован',
          false,{label:'Отменить',run:()=>commit(s=>A.voidDebtAdjustment(s,saved.id))});
      };
    });
  }

  function editBillingGap({client,service,month:period,charge}) {
    modal('Проверить начисление',(form,enable)=>{
      const decision=inlineSelect(form.ownerDocument,[['','Выбрать решение'],
        ['skip','Не начислять'],['charge','Начислить']],'','Решение');
      const [reasonField,reason]=memo('Причина');
      const imported=ledgerRows(state(),{clientId:client.id,period})
        .some(entry=>entry.block===service.block&&['payment','shared','review'].includes(entry.kind));
      const update=()=>enable(Boolean(decision.value&&reason.value.trim()));
      decision.element.addEventListener('change',update);
      reason.addEventListener('input',update);
      append(form,text(client.name),line(serviceTitle(service)+' · '+monthLabel(period),'Начисление не создано'),
        text('Первый месяц начислений · '+monthLabel(service.billingFrom)),
        imported&&text('За этот месяц есть строка из бухгалтерии. Проверь её перед решением.','warning-text small'),
        line('Если начислить','Срок '+formatDate(charge.due),A.money(charge.remaining,service.currency)),
        decision.field,reasonField);
      update();
      return async ()=>{
        const review=await commit(s=>A.reviewMonthlyBillingGap(s,{serviceId:service.id,month:period,decision:decision.value,
          note:reason.value,expectedDue:charge.due,expectedRemaining:charge.remaining}));
        message((review.decision==='charge'?'Начисление восстановлено · ':'Без начисления · ')+monthLabel(period),
          false,{label:'Отменить',run:()=>commit(s=>A.undoMonthlyBillingReview(s,service.id,period,review))});
      };
    });
  }

  function billingGapLine(gap, showClient) {
    const caption=serviceTitle(gap.service)+' · '+monthLabel(gap.month);
    return line(showClient?gap.client.name:caption,showClient?caption:'Начисление не создано','›',()=>editBillingGap(gap));
  }

  function billingGapReview() {
    const gaps=A.monthlyBillingGaps(state(),today()).filter(gap=>gap.month<=month);
    if (!gaps.length) return null;
    const list=el('div',null,'stack');
    const more=button('',()=>{billingReviewLimit+=6;show();},'subtle');
    const show=()=>{
      list.replaceChildren(...gaps.slice(0,billingReviewLimit).map(gap=>billingGapLine(gap,true)));
      more.hidden=gaps.length<=billingReviewLimit;
      more.textContent='Показать ещё · '+(gaps.length-billingReviewLimit);
    };
    show();
    return summaryFold('Начисления к проверке · '+gaps.length,'account-billing-review',[
      text('Месяцы действия тарифа до начала начислений.'),list,more]);
  }

  function reimbursementClientPicker() {
    modal('Расход за клиента', form => {
      const query = input('search','','Найти по имени или фамилии');
      query.setAttribute('aria-label','Поиск клиента');
      query.autofocus = true;
      const list = el('div',null,'stack account-picker');
      const people = A.reimbursementsByClient(state()).people;
      const recent = searchClients('').map(client => ({
        client,
        expense: people.get(client.id)?.entries.find(entry => entry.status !== 'void')
      })).filter(item => item.expense)
        .sort((a,b) => b.expense.date.localeCompare(a.expense.date) || b.expense.at.localeCompare(a.expense.at));
      const update = () => {
        if (!query.value.trim()) {
          list.replaceChildren(...recent.slice(0,5).map(({client,expense}) =>
            line(client.name,formatDate(expense.date)+' · '+expense.note,'›',()=>addReimbursement(client.id))));
          if (!recent.length) list.append(text('Введи имя или фамилию клиента'));
          return;
        }
        const matches = searchClients(query.value);
        list.replaceChildren(...matches.slice(0,10).map(client=>line(client.name,'','›',()=>addReimbursement(client.id))));
        if (!matches.length) list.append(text('Клиенты не найдены'));
        if (matches.length > 10) list.append(text('Уточни имя или фамилию'));
      };
      query.addEventListener('input',update);
      append(form,query,list);
      update();
    },{saveLabel:null});
  }

  function reimbursementReason(form, clientId, existing, amount, currency) {
    const entries = A.reimbursementsByClient(state(),clientId).people.get(clientId)?.entries ?? [];
    const reasons = new Map();
    for (const entry of entries) {
      if (entry.status === 'void' && entry.id !== existing?.id) continue;
      const key = entry.note.trim().toLocaleLowerCase('ru');
      if (!reasons.has(key)) reasons.set(key,entry.note.trim());
    }
    const [noteField,note] = memo(reasons.size ? 'Новый расход' : 'За что',existing?.note);
    note.placeholder = 'Например, вода';
    if (!reasons.size) return {field:noteField, value:()=>note.value};

    const options = [['','Выбрать расход'], ...[...reasons.values()].map(reason=>[reason,reason]), [null,'+ Добавить новое']];
    const choice = inlineSelect(form.ownerDocument,options,existing?.note.trim(),'За что');
    noteField.hidden = true;
    let suggested = false;
    amount.addEventListener('input',()=>{ suggested = false; });
    const suggestAmount = () => {
      if (existing) return;
      const last = entries.find(entry => entry.status !== 'void' &&
        entry.currency === currency.value && entry.note.trim() === choice.value);
      if (last || suggested) amount.value = last ? String(last.amount / 100) : '';
      suggested = Boolean(last);
    };
    currency.element.addEventListener('change',suggestAmount);
    choice.element.addEventListener('change',()=>{
      suggestAmount();
      noteField.hidden = choice.value !== null;
      if (!noteField.hidden) {
        note.value = '';
        note.focus();
      }
    });
    return {
      field:append(el('div',null,'stack'),choice.field,noteField),
      value:()=>choice.value === null ? note.value : choice.value
    };
  }

  function expenseFields(form, clientId, existing) {
    const amount = moneyInput(existing?.amount);
    const currency = inlineSelect(form.ownerDocument,currencyOptions,existing?.currency??'RSD','Валюта');
    const reason = reimbursementReason(form,clientId,existing,amount,currency);
    return {
      field:append(el('div',null,'stack'),reason.field,
        append(el('div',null,'account-fields'),field('Сумма',amount),currency.field)),
      read(){
        const note = reason.value().trim();
        if (!note) throw Error('Выбери расход или добавь новый');
        return {amount:A.amountMinor(amount.value),currency:currency.value,note};
      }
    };
  }

  function trainingExpenses(form, clientId, {date,sessionId}) {
    const previous = A.trainingDayExpenses(state(),clientId,date);
    const required = input('checkbox');
    const rows = el('div',null,'stack');
    const expenses = new Set();
    const add = () => {
      const expense = expenseFields(form,clientId);
      expenses.add(expense);
      const remove = button('Убрать расход',()=>{
        expense.field.remove();
        expenses.delete(expense);
        if (!expenses.size && !previous.length) {
          required.checked = false;
          body.hidden = true;
        }
      },'subtle');
      rows.append(append(expense.field,remove));
    };
    const body = append(el('div',null,'stack'),
      previous.length && text('Уже записано за '+formatDate(date)),
      ...previous.map(entry=>line(entry.note,'',A.money(entry.amount,entry.currency))),
      rows,button(previous.length?'+ Добавить ещё расход':'+ Ещё расход',add,'subtle'));
    body.hidden = true;
    required.addEventListener('change',()=>{
      body.hidden = !required.checked;
      if (required.checked && !previous.length && !expenses.size) add();
    });
    return {
      field:append(el('div',null,'stack'),
        append(el('label',null,'checkbox'),required,el('span','Требуется возмещение')),body),
      read:()=>({clientId,date,sessionId,previous,expenses:required.checked ? [...expenses].map(item=>item.read()) : []})
    };
  }

  function addReimbursement(clientId, existing) {
    modal(existing?'Изменить расход':'Расход за клиента', form => {
      const date = dateInput(existing?.date);
      const expense = expenseFields(form,clientId,existing);
      append(form,text(clientName(clientId),'account-form-client'),field('Дата расхода',date),expense.field);
      return async () => {
        const values={date:recordedDate(date),...expense.read()};
        await commit(s=>existing?A.correctReimbursement(s,existing,values):A.saveReimbursement(s,{clientId,...values}));
        message(existing?'Расход изменён':'Расход записан к возмещению');
      };
    });
  }

  function editReimbursement(entry) {
    modal('Расход за клиента',form=>{
      const status = inlineSelect(form.ownerDocument,Object.entries(A.REIMBURSEMENT_STATUSES),entry.status,'Статус');
      const day = dateInput();
      day.min = entry.date;
      append(form,text(clientName(entry.clientId)),
        line(entry.note,formatDate(entry.date),A.money(entry.amount,entry.currency)),status.field,
        field('Дата изменения статуса',day),
        text(A.REIMBURSEMENT_STATUSES[entry.status]+' · '+formatDate(entry.statusOn)),
        button('Изменить расход',()=>addReimbursement(entry.clientId,entry),'subtle'));
      return async () => {
        if (status.value === entry.status) return;
        await commit(s=>A.setReimbursementStatus(s,entry.id,status.value,entry.status,recordedDate(day)));
        message('Статус возмещения обновлён');
      };
    });
  }

  function receiveReimbursement(clientId, person) {
    modal('Получено возмещение',form=>{
      const day = dateInput();
      const currencies = currencyOptions.filter(([code])=>person.outstanding[code]>0);
      const currency = inlineSelect(form.ownerDocument,currencies,currencies[0][0],'Валюта');
      const amount=moneyInput(), balance=text('');
      let expected=0;
      const refresh = () => {
        const atDate=A.reimbursementsByClient(state(),clientId,day.value).people.get(clientId)?.outstanding[currency.value]??0;
        expected=Math.min(atDate,person.outstanding[currency.value]??0);
        amount.value=expected?String(expected/100):'';
        balance.textContent='К возмещению на эту дату '+A.money(expected,currency.value);
      };
      day.addEventListener('change',refresh);
      currency.element.addEventListener('change',refresh);
      refresh();
      append(form,text(clientName(clientId)),field('Дата получения',day),currencies.length>1&&currency.field,
        balance,field('Получено',amount),button('Скопировать список расходов',async()=>{
          const parts=person.open.filter(item=>item.remaining).map(({entry,remaining})=>
            formatDate(entry.date)+' · '+entry.note+' · '+A.money(remaining,entry.currency));
          await navigator.clipboard.writeText([...parts,'Итого · '+totals(person.outstanding)].join('\n'));
          message('Список скопирован');
        },'subtle'));
      return async () => {
        const saved=await commit(s=>A.saveReimbursementReceipt(s,{clientId,date:recordedDate(day),currency:currency.value,
          amount:A.amountMinor(amount.value),expected}));
        message('Возмещение записано',false,{label:'Отменить',run:()=>commit(s=>A.voidReimbursementReceipt(s,saved.id))});
      };
    },{saveLabel:'Записать возмещение'});
  }

  function reimbursementReceiptLine(entry) {
    return line(entry.voided?'Возмещение отменено':'Получено возмещение',formatDate(entry.date),
      A.money(entry.amount,entry.currency),entry.voided?null:()=>modal('Получено возмещение',form=>{
        append(form,line(clientName(entry.clientId),formatDate(entry.date),A.money(entry.amount,entry.currency)));
        return ()=>commit(s=>A.voidReimbursementReceipt(s,entry.id));
      },{saveLabel:'Отменить запись',saveClass:'danger'}));
  }

  function reimbursementsPanel({manage=false,clientId,period}={}) {
    const {people,outstanding} = A.reimbursementsByClient(state(),clientId);
    const eligible = new Set(manage && !clientId ? searchClients('').map(client => client.id) : []);
    const entryLine = entry=>line(entry.note,[formatDate(entry.date),A.REIMBURSEMENT_STATUSES[entry.status],
      entry.status==='paid'&&formatDate(entry.statusOn)].filter(Boolean).join(' · '),A.money(entry.amount,entry.currency),()=>editReimbursement(entry));
    const sorted = [...people].sort(([a],[b])=>clientName(a).localeCompare(clientName(b),'ru'));
    const closed = [];
    const open = [];
    for (const [id,person] of sorted) {
      const entries = person.open.filter(item=>item.remaining>0);
      const past = person.entries.filter(entry=>(entry.status==='paid'||entry.status==='void')&&(!period||entry.statusOn.slice(0,7)===period));
      const receipts = person.receipts.filter(entry=>!period||entry.date.slice(0,7)===period);
      const settled = person.open.filter(item=>item.settledOn&&(!period||item.settledOn.slice(0,7)===period));
      if (entries.length) {
        const list = append(el('div',null,'account-history-list'),...entries.map(({entry,remaining})=>line(entry.note,
          [formatDate(entry.date),remaining<entry.amount&&'Остаток из '+A.money(entry.amount,entry.currency)].filter(Boolean).join(' · '),
          A.money(remaining,entry.currency),()=>addReimbursement(id,entry))));
        const actions = el('div',null,'row');
        if (eligible.has(id)) {
          actions.append(button('+ Записать расход',()=>addReimbursement(id),'subtle'));
        }
        actions.append(button('Возместить',()=>receiveReimbursement(id,person),'subtle'));
        const children = [list,actions];
        open.push(clientId ? append(el('div',null,'stack'),...children)
          : summaryFold(clientName(id)+' · '+totals(person.outstanding),'account-reimbursement-'+id,children));
      }
      if (receipts.length||past.length||settled.length) {
        const children=[...receipts.map(reimbursementReceiptLine),...past.map(entryLine)];
        if(settled.length)children.push(summaryFold('Возмещённые расходы','account-reimbursement-settled-'+id,
          settled.map(({entry})=>line(entry.note,formatDate(entry.date),A.money(entry.amount,entry.currency),()=>addReimbursement(id,entry)))));
        if(Object.keys(person.unallocated).length)children.push(text('Получено сверх расходов · '+totals(person.unallocated)));
        if (eligible.has(id) && !entries.length) {
          children.push(button('+ Записать расход',()=>addReimbursement(id),'subtle'));
        }
        closed.push(clientId?append(el('div',null,'stack'),...children)
          :summaryFold(clientName(id),'account-reimbursement-past-'+id,children));
      }
    }
    return append(el('div',null,'stack'),
      manage&&button('+ Записать расход',clientId?()=>addReimbursement(clientId):reimbursementClientPicker,'primary'),
      open.length ? line('Всего к возмещению','',totals(outstanding)) : text('Открытых возмещений нет'),...open,
      (period||closed.length>0)&&summaryFold(period?'История возмещений · '+monthLabel(period):'История возмещений',
        'account-reimbursements-history-'+(clientId||'all'),closed.length?closed:[text('За этот месяц записей нет')]));
  }

  function activateWithTariff(snapshot, clientId, serviceId, date) {
    for (const other of A.clientServices(snapshot,clientId)) {
      if (!other.oneOff && other.id !== serviceId && A.activeService(other,date)) {
        A.stopService(snapshot,other.id,'pause',date,date);
      }
    }
    return activateClient(snapshot,clientId,date);
  }

  function editService(clientId, existing, { resume = false, scheduled, restoreKey, tariff } = {}) {
    const client = state().clients[clientId];
    const scheduledKey = {'Зал':'personal-gym','Улица':'personal-outside'}[scheduled?.place];
    const existingKey = existing && A.tariffKey(existing);
    modal(resume ? 'Возобновить сотрудничество' : restoreKey ? 'Вернуть тариф' : existing ? 'Условия тарифа' : 'Добавить тариф', (form,enable) => {
      const initial = existingKey || restoreKey || scheduledKey || tariff || '';
      const locked = restoreKey || scheduledKey || tariff || !resume && existing?.id && A.operations(state(),{includeVoided:true}).some(op=>
        op.serviceId===existing.id || op.allocations?.some(allocation=>allocation.serviceId===existing.id));
      const options = [...((!existing && !locked) || resume ? [['',resume?'Без тарифа':'Выбери тариф']] : []),...tariffOptions];
      const kind = inlineSelect(form.ownerDocument,options,initial,'Тариф');
      const initialTerms = A.tariffTerms(kind.value);
      const tariffControl = locked ? line('Тариф','',A.TARIFF_LABELS[initial]) : kind.field;
      const block = select(Object.entries(A.BLOCKS), existing?.block || initialTerms?.block || 'online');
      const starts = dateInput(resume ? today() : existing?.startsOn || scheduled?.date || today(), resume);
      const ends = dateInput(resume ? '' : existing?.endsOn || '', false);
      const currency = select(currencyOptions, existing?.currency || initialTerms?.currency || 'RSD');
      const rate = moneyInput(existing?.rate ?? initialTerms?.rate);
      const managesSchedule = existing?.id && isMonthly(existing) && !resume;
      const thisMonth = today().slice(0,7);
      const period = existing?.endsOn && existing.endsOn.slice(0,7) < thisMonth ? existing.endsOn.slice(0,7)
        : starts.value.slice(0,7) > thisMonth ? starts.value.slice(0,7) : thisMonth;
      const day = numberInput(managesSchedule ? A.paymentDay(existing,period) : existing?.day ?? Number(starts.value.slice(-2)), 1, 31);
      const reminder = input('checkbox');
      reminder.checked = existing?.reminder ?? true;
      const monthlyFields = append(el('div', null, 'stack'), field('День оплаты', day), append(el('label', null, 'checkbox'), reminder, el('span', 'Напоминать в ToDo')));
      const move = managesSchedule && button('Перенести срок',()=>editPaymentDay(existing,period),'subtle account-move-date');
      if (move) monthlyFields.append(move);
      const rateLabel = el('span');
      const billingStart = input('month', resume ? '' : existing?.billingFrom || '');
      const cover = input('month', existing?.coveredThrough || '');
      const advancedMonthly = append(el('div',null,'stack'),field('Начислять с месяца', billingStart),
        field('Оплачено по месяц включительно', cover));
      const advanced = append(el('details',null,'fold'),el('summary','Дополнительные условия'),
        append(el('div',null,'fold-body stack'),field('Раздел учёта', block),field('Последний день', ends),advancedMonthly));
      const tariffFields = append(el('div', null, 'stack'),
        append(el('div', null, 'account-fields'), append(el('label'), rateLabel, rate), field('Валюта тарифа', currency)),
        monthlyFields,advanced);
      const usesSchedule = () => managesSchedule && kind.value===existingKey;
      let customDay=false;
      day.addEventListener('input',()=>{customDay=true;});
      const sync = () => {
        const personal = A.tariffTerms(kind.value)?.kind === 'personal';
        tariffFields.hidden = !kind.value;
        monthlyFields.hidden = advancedMonthly.hidden = personal;
        day.readOnly = Boolean(usesSchedule());
        if (move) move.hidden = !usesSchedule();
        rateLabel.textContent = personal ? 'Ставка за занятие' : 'Тариф за месяц';
        enable(Boolean(resume || kind.value));
      };
      kind.element.addEventListener('change', () => {
        const terms = A.tariffTerms(kind.value);
        const original = kind.value === existingKey;
        block.value = original ? existing.block : terms?.block || 'online';
        currency.value = original ? existing.currency : terms?.currency || 'RSD';
        const nextRate = original ? existing.rate : terms?.rate;
        rate.value = nextRate == null ? '' : String(nextRate/100);
        day.value = usesSchedule() ? String(A.paymentDay(existing,period)) : original && existing.day ? existing.day : Number(starts.value.slice(-2)) || '';
        customDay=false;
        sync();
      });
      starts.addEventListener('input',()=>{
        if (!existing && !customDay) day.value=Number(starts.value.slice(-2)) || '';
      });
      queueMicrotask(sync);
      append(form, text(client.name,'account-form-client'),tariffControl,field('Действует с', starts),tariffFields,existing?.note && text(existing.note));
      return async () => {
        if (resume && !kind.value) return commit(s => activateClient(s, clientId, starts.value));
        const terms = A.tariffTerms(kind.value);
        if (!terms) throw Error('Выбери тариф');
        const activate = (s, service) => restoreKey ? activateWithTariff(s,clientId,service.id,starts.value) : activateClient(s,clientId,starts.value);
        const personal = terms.kind === 'personal';
        if (!personal && !day.value) throw Error('Укажи день оплаты');
        if (!personal && billingStart.value && billingStart.value < starts.value.slice(0,7)) {
          throw Error('Месяц начисления должен быть не раньше начала действия тарифа');
        }
        const values = {
          clientId, kind:terms.kind, package:terms.package, block:block.value, startsOn:starts.value, endsOn:ends.value || null,
          currency:currency.value, rate:A.amountMinor(rate.value), day:personal ? null : usesSchedule() ? existing.day : Number(day.value),
          reminder:!personal && reminder.checked, place:terms.place,
          ...(!resume && !personal && existing?.paymentDays ? {paymentDays:existing.paymentDays} : {}),
          ...(!resume && !personal && existing?.billingReviews ? {billingReviews:existing.billingReviews} : {}),
          ...(!resume && existing?.pauses ? {pauses:existing.pauses} : {}),
          ...(!resume && existing?.billingSwitch ? {billingSwitch:existing.billingSwitch} : {}),
          ...(personal && (restoreKey || !resume && existing?.returnState) ? {
            returnState:existing?.returnState?.previous ? existing.returnState : {from:starts.value,previous:null}
          } : {}),
          ...(!personal && cover.value ? { coveredThrough:cover.value } : {}),
          ...(!personal && billingStart.value ? { billingFrom:billingStart.value } : {}),
          ...(!resume && personal && existing?.openingCredit ? { openingCredit:existing.openingCredit } : {}),
          ...(!resume && existing?.note ? { note:existing.note } : {})
        };
        await commit(s => {
          if (!resume) {
            if (restoreKey && A.clientServices(s,clientId).some(service => !service.oneOff && A.tariffKey(service) === A.tariffKey(values) &&
                (!service.endsOn || service.endsOn >= values.startsOn))) throw Error('У клиента уже есть этот тариф');
            return existing?.id || restoreKey ? A.saveService(s,values,existing?.id) : A.assignTariff(s,values);
          }
          const current = A.clientServices(s, clientId).find(service => !service.oneOff && A.servicePackage(service) === values.package
            && service.place === values.place && service.startsOn <= values.startsOn && (!service.endsOn || service.endsOn >= values.startsOn));
          if (current) {
            const sameTerms = ['block','currency','rate','day'].every(key => current[key] === values[key]);
            if (sameTerms || personal && current.block === values.block && current.currency === values.currency) {
              const restored = A.servicePause(current,values.startsOn) ? A.restoreService(s,current.id,values.startsOn) : current;
              const saved = A.saveService(s, { ...restored, rate:values.rate, endsOn:values.endsOn, reminder:values.reminder,
                billingFrom:values.billingFrom ?? current.billingFrom, coveredThrough:values.coveredThrough ?? null }, current.id);
              return activate(s,saved);
            }
            if (current.startsOn >= values.startsOn) throw Error('На эту дату уже действует этот пакет. Проверь дату или открой условия тарифа.');
            A.saveService(s, { ...current, endsOn:addDays(values.startsOn,-1) }, current.id);
          }
          return activate(s,A.saveService(s,values));
        },!tariff);
        if (tariff) {
          includeOtherTariffs ||= client.status!=='Активный' || values.startsOn>today() || Boolean(values.endsOn&&values.endsOn<today());
          render();
        }
      };
    },{saveLabel:resume?'Возобновить':existing?'Сохранить':'Назначить тариф',
      onSaved:()=>{if(!resume)message(existing?'Условия тарифа сохранены':'Тариф назначен');}});
  }

  function editTariffPause(service, existing) {
    const monthly = isMonthly(service);
    const paidEnd = monthly && A.paidServicePeriodEnd(state(),service);
    modal(existing ? 'Изменить паузу' : 'Поставить на паузу', form => {
      const mode = select([['open','После оплаченного периода'],['freeze','Заморозка на срок']],existing?.until ? 'freeze' : 'open');
      const from = dateInput(existing?.from || paidEnd || today(),false);
      if (!existing) from.min = service.startsOn;
      const until = dateInput(existing?.until || '',false);
      const untilField = field('Возобновить с',until);
      const hint = text('');
      const sync = () => {
        const freeze = monthly && mode.value === 'freeze';
        untilField.hidden = !freeze;
        until.min = from.value ? addDays(from.value,1) : '';
        hint.textContent = freeze ? 'Дни заморозки продлят оплаченный период и сдвинут следующий срок оплаты.'
          : paidEnd ? 'При действующем абонементе паузу можно начать с '+formatDate(paidEnd)+'.' : '';
        hint.hidden = !hint.textContent;
      };
      mode.addEventListener('change',()=>{
        if (!existing && paidEnd && mode.value==='freeze' && from.value===paidEnd) from.value = today();
        else if (!existing && paidEnd && mode.value==='open' && from.value===today()) from.value = paidEnd;
        sync();
      });
      from.addEventListener('change',sync);
      sync();
      append(form,text(serviceTitle(service)),monthly&&field('Вид паузы',mode),field('Пауза с',from),monthly&&untilField,hint);
      return async () => {
        const resumes = monthly && mode.value==='freeze' ? until.value : null;
        if (resumes === '') throw Error('Укажи дату возобновления после заморозки');
        const updatedClient = await commit(s=>{
          if (!existing) return pauseClientTariff(s,service.id,from.value,today(),resumes);
          A.saveTariffPause(s,service.id,{from:from.value,until:resumes,replaceFrom:existing.from});
          return false;
        });
        message(existing ? 'Пауза обновлена' : updatedClient ? 'Клиент и тариф на паузе' :
          from.value > today() ? 'Пауза запланирована' : resumes ? 'Тариф заморожен' : 'Тариф на паузе');
      };
    },{saveLabel:existing ? 'Сохранить' : 'На паузу'});
  }

  function endTariff(service) {
    modal('Завершить тариф', form => {
      const date = dateInput();
      date.min = service.startsOn;
      append(form,text(serviceTitle(service)),field('Завершить с',date));
      return async () => {
        await commit(s=>A.stopService(s,service.id,'end',date.value));
        message('Тариф завершён');
      };
    },{saveLabel:'Завершить'});
  }

  function editTariffSwitch(service) {
    modal('Сменить тариф',(form,enable)=>{
      const doc=form.ownerDocument,options=tariffOptions.filter(([key])=>key!==A.tariffKey(service)&&A.tariffTerms(key)?.kind!=='personal');
      const initial=service.block==='online'?'belgrade':'online';
      const tariff=inlineSelect(doc,options,initial,'Новый тариф');
      const from=dateInput(),rate=moneyInput(),currency=inlineSelect(doc,currencyOptions,'RSD','Валюта тарифа');
      const day=numberInput(A.paymentDay(service,today().slice(0,7)),1,31);
      const mode=inlineSelect(doc,[['','Выбери действие'],['replace','Заменить прежнее начисление'],
        ['keep','Сохранить прежнее начисление']],'','Начисление прежнего тарифа');
      const receiptField=el('div'),details=el('div',null,'stack'),creditField=el('div');
      const receivedOn=dateInput(),received=moneyInput(),credit=moneyInput();
      const paidIn=inlineSelect(doc,currencyOptions,'RSD','Валюта поступления');
      const preview=el('div',null,'stack');
      preview.setAttribute('aria-live','polite');
      let candidates=[],receiptSelect,receiptSignature,busy=false,previewSignature;
      from.min=service.startsOn;
      const current=(snapshot=state())=>{
        const value=A.accounting(snapshot).services[service.id];
        if(JSON.stringify(value)!==JSON.stringify(service))throw Error('Прежний тариф изменился. Открой форму заново');
        return value;
      };
      const settings=()=>{
        const selected=receiptSelect?.value;
        let receipt;
        if(selected==='new')receipt={date:receivedOn.value,amount:A.amountMinor(received.value),currency:paidIn.value};
        const candidate=candidates.find(item=>item.key===selected);
        if(candidate)receipt={key:candidate.key,expected:candidate};
        const paymentCurrency=candidate?.currency ?? receipt?.currency;
        if(receipt&&paymentCurrency!==currency.value)receipt.credit=A.amountMinor(credit.value);
        return {serviceId:service.id,tariff:tariff.value,from:from.value,rate:A.amountMinor(rate.value),currency:currency.value,
          day:Number(day.value),mode:mode.value,receipt};
      };
      const signature=plan=>JSON.stringify([plan.month,plan.oldCharge,plan.newCharge,plan.nextDue]);
      function refresh() {
        const terms=A.tariffTerms(tariff.value);
        const month=from.value.slice(0,7);
        candidates=validDate(from.value)&&terms?A.tariffSwitchReceipts(state(),service,terms,month):[];
        const listKey=JSON.stringify(candidates);
        if(!receiptSelect||listKey!==receiptSignature){
          const selected=receiptSelect?.value ?? '';
          receiptSignature=listKey;
          receiptSelect=inlineSelect(doc,[['','Без записи оплаты'],['new','Записать полученную оплату'],
            ...candidates.map(item=>[item.key,formatDate(item.date)+' · '+A.money(item.amount,item.currency)+
              (item.sourceReceipt?' · из бухгалтерии':' · записанный платёж')])], selected,'Платёж за новый тариф');
          receiptSelect.element.addEventListener('change',()=>{
            const candidate=candidates.find(item=>item.key===receiptSelect.value);
            if(candidate&&candidate.currency!==currency.value)credit.value=rate.value;
            refresh();
          });
          receiptField.replaceChildren(receiptSelect.field);
        }
        const candidate=candidates.find(item=>item.key===receiptSelect.value);
        const paymentCurrency=receiptSelect.value==='new'?paidIn.value:candidate?.currency;
        details.hidden=receiptSelect.value!=='new';
        creditField.hidden=!paymentCurrency||paymentCurrency===currency.value;
        enable(false);
        previewSignature=null;
        preview.replaceChildren();
        if(!mode.value||!validDate(from.value)||!rate.value)return;
        try{
          current();
          const plan=A.previewMonthlyTariffSwitch(state(),settings(),today());
          previewSignature=signature(plan);
          const old=plan.oldCharge, next=plan.newCharge;
          const oldDetail=mode.value==='replace'?'Начисление заменяется':!old?'Начисления нет':old.remaining?'К оплате по прежнему тарифу':'Начисление закрыто';
          append(preview,append(el('div',null,'panel stack'),
            line(serviceTitle(service)+' · до '+formatDate(plan.previous.endsOn),oldDetail,old?.remaining?A.money(old.remaining,service.currency):''),
            line(serviceTitle(plan.next)+' · с '+formatDate(plan.next.startsOn),
              monthLabel(plan.month)+' · '+(next.remaining?'Осталось оплатить':'Оплачено'),A.money(next.remaining || plan.next.rate,plan.next.currency)),
            plan.payment && line('Поступление',formatDate(plan.payment.date)+' · '+(candidate?'Из существующей записи':'Новая запись'),A.money(plan.payment.amount,plan.payment.currency)),
            line('Следующий срок','',formatDate(plan.nextDue)),
            text('Начисления за предыдущие месяцы сохраняются.')));
          enable(!busy);
        }catch(error){preview.append(text(error.message,'form-error'));}
      }
      function tariffDefaults(){
        const terms=A.tariffTerms(tariff.value);
        const prior=A.clientServices(state(),service.clientId).filter(item=>A.tariffKey(item)===tariff.value)
          .sort((a,b)=>b.startsOn.localeCompare(a.startsOn))[0];
        rate.value=(prior?.rate ?? terms.rate)==null?'':String((prior?.rate ?? terms.rate)/100);
        currency.set(prior?.currency ?? terms.currency);
        paidIn.set(currency.value);
        received.value=rate.value;
        credit.value=rate.value;
        refresh();
      }
      tariff.element.addEventListener('change',tariffDefaults);
      for(const control of [from,day,rate,receivedOn,received,credit])control.addEventListener('input',refresh);
      for(const control of [currency,mode,paidIn])control.element.addEventListener('change',refresh);
      append(details,field('Дата получения',receivedOn),field('Получено',received),paidIn.field);
      creditField.append(field('Покрывает в валюте тарифа',credit));
      append(form,text(clientName(service.clientId),'account-form-client'),text('Текущий тариф · '+serviceTitle(service)),
        tariff.field,field('Переход с',from),append(el('div',null,'account-fields'),field('Новая ставка за месяц',rate),currency.field),
        field('День оплаты',day),mode.field,receiptField,details,creditField,preview);
      tariffDefaults();
      return async()=>{
        const expected=previewSignature;
        if(!expected||busy)throw Error('Сначала проверь условия перехода');
        const request=settings();
        busy=true;enable(false);
        try{
          await commit(s=>{
            current(s);
            const plan=A.switchMonthlyTariff(s,request,today());
            if(signature(plan)!==expected)throw Error('Начисления изменились. Проверь условия перехода');
          });
          message('Тариф изменён');
        }finally{busy=false;refresh();}
      };
    },{saveLabel:'Подтвердить переход'});
  }

  const activeSwitchSource = service => !service.billingSwitch && A.activeService(service,today()) &&
    state().clients[service.clientId]?.status==='Активный';
  function serviceActions(service,{fromCatalog=false}={}) {
    const canCancel = A.canCancelServiceReturn(state(),service,today());
    const pause = A.servicePause(service,today()) || service.pauses?.find(item=>item.from>today());
    const canPauseOrEnd = !canCancel && service.startsOn<=today() && (!service.endsOn || service.endsOn>=today());
    modal(serviceTitle(service), form => {
      const rate = A.money(service.rate,service.currency) + (isMonthly(service) ? ' / мес.' : ' / зан.');
      append(form,fromCatalog&&text(clientName(service.clientId),'account-form-client'),text(rate),append(el('div',null,'stack'),
        button('Условия тарифа',()=>editService(service.clientId,service),'subtle'),
        isMonthly(service) && activeSwitchSource(service) && button('Сменить тариф',()=>editTariffSwitch(service),'subtle'),
        canCancel && button('Отменить возврат',async()=>{
          await commit(s=>A.cancelServiceReturn(s,service.id));
          form.closest('dialog').close();
          message('Возврат отменён');
        },'subtle'),
        canPauseOrEnd && pause && button('Изменить паузу',()=>editTariffPause(service,pause),'subtle'),
        canPauseOrEnd && !pause && button('Поставить на паузу',()=>editTariffPause(service),'subtle'),
        canPauseOrEnd && button('Завершить тариф',()=>endTariff(service),'subtle'),
        fromCatalog && button('Открыть карточку клиента',()=>{
          form.closest('dialog').close();
          openClient(service.clientId,{tariffs:true});
        },'subtle')));
    },{saveLabel:null,cancelLabel:'Закрыть'});
  }

  function chooseTariffClient(tariff) {
    modal('Назначить тариф «'+A.TARIFF_LABELS[tariff]+'»',form=>{
      const query=input('search','','Фамилия или имя клиента'), list=el('div',null,'stack');
      const draw=()=>{
        const matches=searchClients(query.value);
        list.replaceChildren(...matches.slice(0,8).map(client=>line(client.name,client.status,'',
          ()=>editService(client.id,undefined,{tariff}))),
          ...(!matches.length?[text('Клиенты не найдены.')]:matches.length>8?[text('Уточни имя или фамилию клиента.')]:[]));
      };
      query.addEventListener('input',draw);draw();
      append(form,field('Клиент',query),list);
    },{saveLabel:null});
  }

  function tariffsPanel() {
    const available = Object.values(book().services).filter(service=>!service.oneOff
      && state().clients[service.clientId]?.role==='Клиент'&&!state().clients[service.clientId].mergedInto);
    const current = today();
    const running = service=>state().clients[service.clientId].status==='Активный'&&A.activeService(service,current);
    const labels = tariffOptions.map(([key,label])=>[key,label+' · '+new Set(available
      .filter(service=>A.tariffKey(service)===key&&running(service)).map(service=>service.clientId)).size]);
    const panel=el('div',null,'stack');
    const picker=inlineSelect(panel.ownerDocument,labels,adminTariff,'Тариф');
    const search=input('search','','Фамилия или имя клиента');
    const list=el('div',null,'stack');
    const scope=tariffButtons([['active','Действующие'],['all','Все']],includeOtherTariffs?'all':'active',value=>{
      includeOtherTariffs=value==='all';
      draw();
      return value;
    },'Назначения');
    const draw=()=>{
      const ids=new Set(searchClients(search.value).map(client=>client.id));
      const services=available.filter(service=>A.tariffKey(service)===adminTariff&&ids.has(service.clientId)
          &&(includeOtherTariffs||running(service)))
        .sort((a,b)=>Number(running(b))-Number(running(a))||clientName(a.clientId).localeCompare(clientName(b.clientId),'ru')
          ||b.startsOn.localeCompare(a.startsOn));
      const detail=service=>{
        if(service.endsOn&&service.endsOn<current)return 'Завершён · до '+formatDate(service.endsOn);
        if(service.startsOn>current)return 'Запланирован · с '+formatDate(service.startsOn);
        const pause=A.servicePause(service,current);
        if(pause)return 'На паузе · с '+formatDate(pause.from)+(pause.until?' · до '+formatDate(pause.until):'');
        if(!running(service))return 'Статус клиента · '+state().clients[service.clientId].status;
        return 'Действует · с '+formatDate(service.startsOn);
      };
      list.replaceChildren(el('h2','Клиенты'),
        ...services.map(service=>line(clientName(service.clientId),detail(service),
          A.money(service.rate,service.currency)+(isMonthly(service)?' / мес.':' / зан.'),
          ()=>serviceActions(service,{fromCatalog:true}))),
        ...(!services.length?[text('По выбранному тарифу нет назначений в этом списке.')]:[]));
    };
    picker.element.addEventListener('change',()=>{adminTariff=picker.value;draw();});
    search.addEventListener('input',draw);draw();
    return append(panel,picker.field,
      button('+ Назначить клиенту',()=>chooseTariffClient(adminTariff),'primary'),
      scope,field('Поиск в назначениях',search),list);
  }

  function withRestore(entry, label, action) {
    if (!action) return entry;
    const restore = button('+',action,'subtle tariff-restore');
    restore.setAttribute('aria-label','Вернуть тариф «'+label+'»');
    return append(el('div',null,'tariff-with-restore'),entry,restore);
  }

  function returnTariff(client, tariff, {service, preset, visit, price} = {}) {
    const resume = client.status !== 'Активный';
    if (!service && !preset && (!visit?.place || !price)) {
      return editService(client.id,undefined,{resume,restoreKey:tariff});
    }
    const terms = service || preset || {kind:'personal',place:visit.place,currency:price[0],rate:price[1]};
    const save = async date => {
      await commit(snapshot=>{
        const current = snapshot.clients[client.id];
        if (current.status !== client.status) throw Error('Статус клиента изменился. Открой тариф заново');
        let restored;
        if (service) {
          const assigned = A.accounting(snapshot).services[service.id];
          if (!assigned || A.tariffKey(assigned)!==tariff || assigned.startsOn>date) throw Error('Выбери дату действия тарифа');
          restored = A.activeService(assigned,date) ? assigned : A.restoreService(snapshot,assigned.id,date);
        } else if (terms.kind === 'personal') {
          restored = A.restoreHistoricalVisitTariff(snapshot,client.id,terms.place,terms.currency,terms.rate,date);
        } else {
          if (A.clientServices(snapshot,client.id).some(s=>A.tariffKey(s)===tariff && (!s.endsOn || s.endsOn>=date))) {
            throw Error('У клиента уже есть этот тариф');
          }
          restored = A.saveService(snapshot,{...terms,clientId:client.id,startsOn:date,endsOn:null});
        }
        if (resume) activateWithTariff(snapshot,client.id,restored.id,date);
      });
      message(resume ? 'Клиент и тариф возвращены' : 'Тариф возвращён');
    };
    if (!resume) return save(today());
    return modal('Возобновить сотрудничество', form=>{
      const date = dateInput();
      if (service) date.min = service.startsOn;
      append(form,text(client.name,'account-form-client'),line(A.TARIFF_LABELS[tariff],
        isMonthly(terms) ? 'День оплаты по тарифу · '+A.paymentDay(terms,today().slice(0,7)) : '',
        A.money(terms.rate,terms.currency)+(isMonthly(terms) ? ' / мес.' : ' / зан.')),
      field('Возобновить с',date));
      return ()=>save(recordedDate(date));
    },{saveLabel:'Возобновить'});
  }

  function resumeClient(client) {
    if(client.status==='На паузе'&&canManageTeam())return resumePausedClient(client);
    const previous = A.clientServices(state(), client.id).filter(s=>!s.oneOff)
      .sort((a,b) => Number(isMonthly(b)) - Number(isMonthly(a)) || b.startsOn.localeCompare(a.startsOn));
    editService(client.id, previous[0] || client.priorTariff, { resume:true });
  }

  function resumePausedClient(client) {
    const services=A.clientServices(state(),client.id).filter(service=>!service.oneOff&&(!service.endsOn||service.endsOn>=today()));
    modal('Возобновить сотрудничество',form=>{
      const date=dateInput(),tariffs=el('div',null,'stack');
      const choices=services.map(service=>{
        const restore=input('checkbox');
        const belongs=Object.hasOwn(client.pause?.tariffStarts??{},service.id);
        const selection=append(el('label',null,'checkbox'),restore,el('span','Возобновить '+serviceTitle(service)));
        const mode=inlineSelect(form.ownerDocument,[['same','Оставить прежний'],['change','Установить новый']],'same','День оплаты');
        const day=numberInput(1,1,31),previous=text('');
        const fieldDay=field('Новый день месяца',day);
        const block=append(el('div',null,'stack'),el('strong',serviceTitle(service)),selection,
          isMonthly(service)&&append(el('div',null,'stack'),previous,mode.field,fieldDay));
        const sync=()=>{
          const period=date.value.slice(0,7);
          if(!validDate(date.value))return;
          const paused=Boolean(A.servicePause(service,date.value));
          selection.hidden=!paused;
          if(isMonthly(service)){
            const oldDay=A.paymentDay(service,period);
            const oldDate=A.dueDate(service,period);
            previous.textContent='Прежний день оплаты · '+oldDay+'-е число. Ближайший срок по прежнему графику · '+
              formatDate(oldDate<date.value?A.dueDate(service,A.nextMonth(period)):oldDate);
          }
          mode.field.hidden=paused&&!restore.checked;
          fieldDay.hidden=mode.field.hidden||mode.value!=='change';
        };
        restore.checked=belongs||!client.pause?.tariffStarts&&services.length===1;
        day.value=String(A.paymentDay(service,date.value.slice(0,7))??1);
        mode.element.addEventListener('change',sync);restore.addEventListener('change',sync);date.addEventListener('change',sync);
        tariffs.append(block);sync();
        return {service,restore,mode,day};
      });
      append(form,text(client.name,'account-form-client'),field('Возобновить с',date),tariffs,
        text('Оплаты и долги за прошлые периоды останутся в истории.'));
      return ()=>commit(s=>{
        const from=recordedDate(date),current=s.clients[client.id];
        if(!validDate(from)||from>today())throw Error('Укажи сегодняшнюю или прошедшую дату возобновления');
        if(current?.status!=='На паузе')throw Error('Статус изменился. Открой карточку заново');
        const existing=A.monthlyPaymentRegister(s,from.slice(0,7),today()).clients.find(entry=>entry.client.id===client.id)?.charges??[];
        for(const choice of choices){
          const service=A.accounting(s).services[choice.service.id];
          if(!service||service.clientId!==client.id||service.endsOn&&service.endsOn<from)continue;
          const pause=A.servicePause(service,from),owned=current.pause?.tariffStarts?.[service.id];
          if(pause&&choice.restore.checked)A.restoreService(s,service.id,from);
          else if(owned&&owned>from)A.saveService(s,{...service,pauses:service.pauses.filter(item=>item.from!==owned)},service.id);
          if(isMonthly(service)&&(!pause||choice.restore.checked)&&choice.mode.value==='change'){
            const period=(service.startsOn>from?service.startsOn:from).slice(0,7);
            const day=Number(choice.day.value);
            const earlierCharge=period===from.slice(0,7)&&existing.some(entry=>entry.service.id===service.id&&entry.charge.due<from);
            const effective=earlierCharge?A.nextMonth(period):period;
            A.movePaymentDay(s,service.id,effective,day,'from');
          }
        }
        activateClient(s,client.id,from);
      });
    },{saveLabel:'Возобновить'});
  }

  function choices(clientId, onlyPersonal = false) {
    return Object.values(book().services).filter(s => (!clientId || clientId === s.clientId) && (!onlyPersonal || !isMonthly(s)))
      .sort((a, b) => Number(A.activeService(b, today())) - Number(A.activeService(a, today())) || clientName(a.clientId).localeCompare(clientName(b.clientId), 'ru') || b.startsOn.localeCompare(a.startsOn));
  }

  function serviceOptions(list) {
    return [['', 'Выбрать услугу'], ...list.map(s => [s.id,
      s.oneOff ? serviceCaption(s)+' · '+formatDate(s.startsOn)
        : serviceTitle(s)+' · с '+formatDate(s.startsOn)+(s.endsOn?' · завершена '+formatDate(s.endsOn):'')])];
  }

  function servicePicker(list, selected, {clientId, defaultClientId} = {}) {
    const field = el('div',null,'stack account-service-picker');
    const byClient = new Map();
    for (const service of list) {
      if (!byClient.has(service.clientId)) byClient.set(service.clientId,[]);
      byClient.get(service.clientId).push(service);
    }
    const clients = [...byClient.keys()].map(id=>[id,clientName(id)]).sort((a,b)=>a[1].localeCompare(b[1],'ru'));
    const client = !clientId && inlineSelect(field.ownerDocument,[['','Выбрать клиента'],...clients],
      findService(selected)?.clientId || defaultClientId || '', 'Клиент',{search:'Поиск клиента'});
    const slot = el('div');
    let service;
    const show = preferred => {
      const services = byClient.get(clientId || client.value) ?? [];
      service = inlineSelect(field.ownerDocument,serviceOptions(services),preferred || (services.length===1 ? services[0].id : ''),'Услуга');
      slot.replaceChildren(service.field);
      slot.hidden = !services.length;
    };
    if (client) client.element.addEventListener('change',()=>show(''));
    append(field,client&&client.field,slot);
    show(selected);
    return {field,get value(){return service.value;}};
  }

  function noService(clientId) {
    if (clientId) return editService(clientId);
    message('Добавь услугу в карточке клиента', false, { label: 'Клиенты', run: () => navigate('#clients') });
  }

  async function saveEntry(values, existing, fromAccount, buildAllocations) {
    if (fromAccount) {
      month = values.date.slice(0, 7);
      tab = 'operations';
      operationFilter = values.kind;
      operationBatches.set(month+'/open',true);
    }
    await commit(s => A.saveOperation(s, buildAllocations ? { ...values, allocations:buildAllocations(s) } : values, existing?.id));
    message(existing ? 'Операция обновлена' : ({ payment: 'Оплата записана', session: 'Занятие записано', expense: 'Расход записан' })[values.kind]);
  }

  function correction(form, existing) {
    if (!existing) return;
    form.append(button(existing.voided ? 'Восстановить операцию' : 'Отменить операцию', async () => {
      await commit(s => A.setVoided(s, existing.id, !existing.voided));
      form.closest('dialog').close();
      message(existing.voided ? 'Операция восстановлена' : 'Операция отменена', false, {
        label: 'Вернуть', run: () => commit(s => A.setVoided(s, existing.id, existing.voided))
      });
    }, existing.voided ? 'subtle' : 'subtle danger'));
  }

  function editPayment({ clientId, serviceId, period, suggested, existing, fromAccount = false, paymentDate, onSaved, showHistory = false } = {}) {
    const all = choices();
    const own = clientId ? choices(clientId) : all;
    if (!own.length && !existing) return noService(clientId);
    const seed = existing?.allocations[0]?.serviceId || serviceId || (clientId && own.length === 1 ? own[0].id : '');
    modal(existing ? 'Редактировать оплату' : 'Записать оплату', form => {
      const date = dateInput(existing?.date || paymentDate || today());
      const currency = select(currencyOptions, existing?.currency || findService(seed)?.currency || 'RSD');
      const amount = moneyInput(existing?.amount ?? suggested);
      const [payerField, payer] = memo('Плательщик · если отличается', existing?.payer);
      const [noteField, note] = memo('Комментарий', existing?.note);
      const lines = el('div', null, 'stack');
      const allocations = [];
      let currencyChosen = Boolean(existing || seed);
      const differentCurrency = service => Boolean(service && service.currency !== currency.value);
      const closesMonths = (item,service) => differentCurrency(service) && isMonthly(service) && item.settlement.value === 'full';
      const sync = () => {
        for (const item of allocations) {
          const service = findService(item.service.value);
          const foreign = differentCurrency(service);
          const closeMonths = closesMonths(item,service);
          const covered = closeMonths && A.monthlyCharge(state(),service,item.paidMonth.value)?.coverageOnly;
          item.periodField.hidden = !service || !isMonthly(service);
          item.settlementField.hidden = !foreign || !isMonthly(service);
          item.settlement.options[0].textContent = covered ? 'Записать поступление за закрытый месяц' : 'Закрыть месяц полностью';
          item.lastMonthField.hidden = !closeMonths || covered;
          item.creditField.hidden = !foreign || closeMonths;
          item.creditError.hidden = item.creditField.hidden || !item.creditError.textContent;
          if (service) item.creditLabel.textContent = `Сколько покрывает платёж, ${service.currency}`;
          item.partField.hidden = allocations.length === 1;
          item.remove.hidden = allocations.length === 1;
        }
      };
      const add = (value, limitToClient) => {
        const service = servicePicker(limitToClient ? own : all,value.serviceId,{
          clientId:limitToClient ? clientId : null,
          defaultClientId:findService(allocations[0]?.service.value)?.clientId || clientId
        });
        const paidMonth = input('month', value.month || period || (fromAccount ? month : today().slice(0, 7)));
        const lastMonth = input('month');
        const part = moneyInput(value.part);
        const credit = moneyInput(value.credit);
        const settlement = select([['full','Закрыть месяц полностью'],['partial','Указать сумму в валюте тарифа']],
          value.credit == null ? 'full' : 'partial');
        const creditLabel = el('span');
        const creditError = el('div',null,'form-error');
        const periodField = field('Оплаченный месяц', paidMonth);
        const settlementField = field('Как зачесть оплату',settlement);
        const lastMonthField = field('По месяц включительно', lastMonth);
        lastMonthField.append(el('small','Оставь пустым, если оплачиваешь один месяц'));
        const partField = field('Часть поступления', part);
        const creditField = append(el('label'), creditLabel, credit);
        const panel = el('div', null, 'stack account-allocation');
        const remove = button('Убрать строку', () => {
          allocations.splice(allocations.indexOf(item), 1);
          panel.remove();
          sync();
        }, 'subtle');
        const item = { service, paidMonth, lastMonth, settlement, part, credit, creditLabel, creditError,
          periodField, settlementField, lastMonthField, partField, creditField, remove };
        service.field.addEventListener('change', () => {
          const current = findService(service.value);
          if (current && !currencyChosen) { currency.value = current.currency; currencyChosen = true; }
          sync();
        });
        settlement.addEventListener('change',sync);
        paidMonth.addEventListener('change',sync);
        credit.addEventListener('input',()=>{
          credit.removeAttribute('aria-invalid');
          creditError.textContent = '';
          creditError.hidden = true;
        });
        allocations.push(item);
        lines.append(append(panel, service.field, partField, periodField,
          settlementField, lastMonthField, creditField, creditError, remove));
        sync();
      };
      currency.addEventListener('change', () => { currencyChosen = true; sync(); });
      for (const allocation of existing?.allocations || [{ serviceId: seed }]) add(allocation, Boolean(clientId && !existing));
      append(form, clientId && text(clientName(clientId),'account-form-client'), showHistory && button('История оплат и занятий',()=>{
        form.closest('dialog').close();
        openClient(clientId,{history:true});
      },'back subtle'), !existing && period && clientId && monthlyDebtPeriods(clientId,period).length>0 &&
        button('Урегулировать долг',()=>editMonthlyDebt(clientId,{serviceId,month:period}),'subtle'),
        field('Дата получения', date), append(el('div', null, 'account-fields'), field('Получено', amount), field('Валюта платежа', currency)), payerField,
        el('h3', 'Что покрывает оплата'), lines, row(button('+ Услуга или месяц', () => add({}, false), 'subtle')), noteField);
      correction(form, existing);
      return () => {
        const full = A.amountMinor(amount.value);
        const paymentCurrency = currency.value;
        const plan = allocations.map(item => {
          const service = findService(item.service.value);
          if (!service) throw Error('Выбери услугу для каждой строки');
          const part = allocations.length === 1 ? full : A.amountMinor(item.part.value);
          const paidMonth = isMonthly(service) ? item.paidMonth.value : null;
          if (closesMonths(item,service)) {
            const recordCovered = Boolean(A.monthlyCharge(state(),service,paidMonth)?.coverageOnly);
            return { serviceId:service.id,firstMonth:paidMonth,lastMonth:recordCovered ? paidMonth : item.lastMonth.value || paidMonth,part,recordCovered };
          }
          let credit = part;
          if (differentCurrency(service)) {
            try { credit = A.amountMinor(item.credit.value); }
            catch (error) {
              const detail = item.credit.value.trim() ? error.message : `Укажи сумму в ${service.currency}, которую покрывает платёж`;
              item.credit.setAttribute('aria-invalid','true');
              item.creditError.textContent = detail;
              item.creditError.hidden = false;
              item.credit.focus();
              throw Error(detail);
            }
          }
          return { serviceId:service.id, month:paidMonth, part, credit };
        });
        const sessionId = existing?.sessionId;
        return saveEntry({ kind:'payment',date:recordedDate(date),amount:full,currency:paymentCurrency,payer:payer.value.trim(),note:note.value.trim(),
          ...(sessionId ? { sessionId } : {}) },existing,fromAccount,s => plan.flatMap(item =>
          'firstMonth' in item ? A.settleMonths(s,item,existing?.id) : [item]));
      };
    }, { onSaved });
  }

  function editSession({ clientId, serviceId, existing, fromAccount = false } = {}) {
    const list = choices(clientId, true).filter(service=>!service.oneOff||service.id===existing?.serviceId);
    if (!list.length) {
      if (clientId) return message('Добавь услугу «Персональные занятия» в карточке клиента', false, { label: 'Добавить', run: () => editService(clientId) });
      return noService();
    }
    modal(existing ? 'Редактировать занятие' : 'Записать занятие', form => {
      const service = servicePicker(list,existing?.serviceId || serviceId || (list.length === 1 ? list[0].id : ''),{clientId});
      const selected = () => findService(service.value);
      const date = dateInput(existing?.date || today());
      const place = select(A.PLACES, existing?.place || selected()?.place || 'Зал');
      const rate = moneyInput(existing?.amount ?? selected()?.rate);
      const [noteField, note] = memo('Комментарий', existing?.note);
      const label = el('span');
      const sync = () => { label.textContent = selected() ? `Стоимость, ${selected().currency}` : 'Стоимость'; };
      service.field.addEventListener('change', () => {
        const current = selected();
        rate.value = current ? String(current.rate / 100) : '';
        place.value = current?.place || 'Зал';
        sync();
      });
      sync();
      append(form, clientId && text(clientName(clientId),'account-form-client'), service.field, field('Дата занятия', date),
        append(el('div', null, 'account-fields'), field('Место', place), append(el('label'), label, rate)), noteField);
      correction(form, existing);
      return () => {
        const current = selected();
        if (!current) throw Error('Выбери услугу');
        const actualDate = recordedDate(date);
        return saveEntry({ kind: 'session', serviceId: current.id, date: actualDate, place: place.value, amount: A.amountMinor(rate.value), currency: current.currency, note: note.value.trim() }, existing, fromAccount);
      };
    });
  }

  function editExpense(existing, fromAccount = true, preset = 'Оплата тренеру') {
    modal(existing ? 'Редактировать расход' : 'Записать расход', form => {
      const category = select(A.EXPENSES, existing?.category || preset);
      const date = dateInput(existing?.date || today());
      const amount = moneyInput(existing?.amount);
      const currency = select(currencyOptions, existing?.currency || 'RSD');
      const quantity = numberInput(existing?.quantity ?? '', 1, 100000);
      const rate = moneyInput(existing?.rate);
      const [noteField, note] = memo('Комментарий', existing?.note);
      const countFields = append(el('div', null, 'account-fields'), field('Число занятий · для расчёта', quantity), field('Ставка за занятие', rate));
      const amountField = field('Сумма', amount);
      const sync = () => {
        countFields.hidden = category.value !== 'Оплата тренеру';
        amountField.hidden = !countFields.hidden && Boolean(quantity.value || rate.value.trim());
      };
      category.addEventListener('change', sync);
      quantity.addEventListener('input', sync);
      rate.addEventListener('input', sync);
      sync();
      append(form, field('Статья', category), field('Дата расхода', date), field('Валюта', currency), countFields, amountField, noteField);
      correction(form, existing);
      return () => {
        const count = amountField.hidden ? Number(quantity.value) : null;
        const unitRate = amountField.hidden ? A.amountMinor(rate.value) : null;
        const value = amountField.hidden ? count * unitRate : A.amountMinor(amount.value);
        return saveEntry({ kind: 'expense', category: category.value, date: recordedDate(date), amount: value, currency: currency.value, quantity: count, rate: unitRate, note: note.value.trim() }, existing, fromAccount);
      };
    });
  }

  function operationLine(operation) {
    const { kind, date, note, currency, voided } = operation;
    const status = voided ? 'Отменена · ' : '';
    if (kind === 'expense') return line(operation.category, `${status}${formatDate(date)} · Расход${note ? ' · ' + note : ''}`, '−' + A.money(operation.amount, currency), () => editExpense(operation));
    if (kind === 'session') {
      const service = findService(operation.serviceId);
      const when = formatDate(date) + ' · Занятие · ' + operation.place;
      return line(clientName(service.clientId), `${status}${when}${note ? ' · ' + note : ''}`, A.money(operation.amount, currency),
        () => editSession({existing:operation,fromAccount:true}));
    }
    const { names, tariffs, amount } = paymentBreakdown(operation);
    return line(names.join(', '),[status+formatDate(date),'Поступление',tariffs,note].filter(Boolean).join(' · '),A.money(amount,currency),
      () => operation.advance?editClientAdvance(operation.advance.clientId,operation):editPayment({existing:operation,fromAccount:true}));
  }

  function paymentBreakdown(operation, clientId, packageFilter = 'all') {
    const items = operation.allocations.filter(item => {
      const service = findService(item.serviceId);
      return (!clientId || service.clientId === clientId) && (packageFilter === 'all' || A.tariffKey(service) === packageFilter);
    });
    const advance = packageFilter==='all'&&operation.advance&&(!clientId||operation.advance.clientId===clientId) ? operation.advance : null;
    const names = [...new Set([...items.map(item=>clientName(findService(item.serviceId).clientId)),...(advance?[clientName(advance.clientId)]:[])])];
    const byService = new Map();
    for (const item of items) {
      if (!byService.has(item.serviceId)) byService.set(item.serviceId,[]);
      byService.get(item.serviceId).push(item.month);
    }
    const details = [...byService].map(([serviceId,periods]) => {
      const service = findService(serviceId);
      const tariff = clientId ? '' : serviceTitle(service) + ' · ';
      if (!periods[0]) return serviceTitle(service);
      const ranges = [];
      for (const period of periods.sort()) {
        const last = ranges[ranges.length-1];
        if (last && A.nextMonth(last[1]) === period) last[1] = period;
        else ranges.push([period,period]);
      }
      const included = ranges.map(([first,last]) => first === last ? monthLabel(first) : monthLabel(first) + ' — ' + monthLabel(last));
      return tariff + (clientId ? 'за ' : '') + included.join(', ');
    });
    if(advance?.reconciled)details.push('Сверка · '+A.money(advance.reconciled,operation.currency));
    if(advance&&advance.amount!==(advance.reconciled??0))details.push('В аванс '+A.money(advance.amount-(advance.reconciled??0),operation.currency)+' · '+A.ADVANCE_SCOPES[advance.scope].toLowerCase());
    return {items,names,tariffs:[...new Set(details)].join(' / '),amount:items.reduce((sum,item)=>sum+item.part,advance?.amount??0)};
  }

  function todoItems(days,{clientId,reminderDays}={}) {
    const date = today();
    const monthly=entry=>({service:entry.service,month:entry.month,...entry.charge});
    const entries=days<0?A.overdueMonthlyPayments(state(),date).map(monthly):[
      ...A.openMonthlyPayments(state(),date.slice(0,7),date).flatMap(({client,charges})=>client.status==='Активный'
        ?charges.filter(({charge})=>charge.due===date).map(monthly):[]),
      ...days===0?[]:A.paymentReminders(state(),date,days??reminderDays).filter(entry=>entry.due!==date)
    ];
    return entries.filter(({due,service})=>(!clientId||service.clientId===clientId)
      &&(days===undefined||days<0||due>=date))
      .map(({service,month:period,due,remaining})=>({
      name:clientName(service.clientId), title:'Оплата · '+serviceTitle(service),
      due, next:A.money(remaining,service.currency), reminder:true, payment:true,
      open:clientId?()=>navigate('#account'):()=>editPayment({clientId:service.clientId,serviceId:service.id,period,suggested:remaining,showHistory:true})
    }));
  }

  function sourceSummary(summary) {
    const ledger=state().ledger;
    const latest=ledger?.comparison?.[month];
    const source=latest&&latest.checkedAt.slice(0,10)>=ledger.asOf ? latest : ledger?.months.find(item=>item.month===month);
    if (!source) return null;
    const comparisons = [
      ['Белград',source.blocks.belgrade,summary.blocks.belgrade],
      ['Онлайн',source.blocks.online,summary.blocks.online],
      ['Стоимость персональных занятий',source.blocks.personal,summary.sessions],
      ['Фактические расходы',source.blocks.expenses,summary.expenses],
      ['Остаток по Белграду и персональным',source.blocks.balance,summary.localBalance]
    ];
    const link=el('a','Открыть источник в Google Sheets');
    link.href=source.link;link.target='_blank';link.rel='noopener noreferrer';
    return summaryFold('Сравнение с бухгалтерией','account-source-totals',[
      text(source.checkedAt ? 'Итоги таблицы считаны '+formatDate(source.checkedAt,true) : 'Загруженный срез от '+formatDate(ledger.asOf)),
      text('Таблица показывает итоги своей вкладки. В приложении поступления идут по фактической дате, а расходы включают записи команды.'),
      ...comparisons.map(([label,sheet,app])=>{
        const differences=A.CURRENCIES.flatMap(currency=>{
          const change=(app?.[currency]??0)-(sheet?.[currency]??0);
          return change ? [(change>0?'+':'')+A.money(change,currency)] : [];
        });
        return append(el('div',null,'account-comparison-line'),
          line(label,'Таблица · '+totals(sheet||{}),
            append(el('span',null,'account-value'),el('small','Приложение'),el('span',totals(app||{})))),
          sheet&&text(differences.length?'Разница · '+differences.join(' · '):'Совпадает',differences.length?'warning-text small':'muted small'));
      }),
      row(link,button('Открыть операции',()=>{tab='operations';operationFilter='all';render();},'subtle')),
      summary.imported.review>0&&text('Строки импорта без подтверждённой оплаты · '+summary.imported.review),
      summary.imported.skippedDuplicates>0&&text('Точные совпадения старого импорта с приложением учтены один раз · '+summary.imported.skippedDuplicates)
    ]);
  }

  function sourceLine(entry, values) {
    const labels = {payment:'Поступление',shared:'Общий платёж семьи',review:'Нужно сверить',repeat:'Повтор строки',session:'Персональные занятия',expense:'Расход'};
    const information = [entry.date ? formatDate(entry.date) : 'Без даты', labels[entry.kind],entry.detail,'Из таблицы'].filter(Boolean).join(' · ');
    const owner = entry.owners.length === 1 ? entry.owners[0] : null;
    const whollyImported = !values || Object.entries(entry.values).every(([currency,amount])=>!amount||values[currency]===amount);
    const action = whollyImported&&editableImportedPayment(entry) ? () => editImportedPayment(entry,true) : owner && (()=>openClient(owner));
    return line(entry.name,information,(entry.kind==='expense'?'−':'')+totals(values??entry.values),action);
  }

  function monthFinance() {
    const data = A.accountingMonth(state(),month);
    const team = teamMonthFinance(state(),month,data.entries.filter(entry=>entry.kind==='expense'));
    for (const record of team.cash) {
      const {currency,amount} = record.teamEntry;
      data.summary.expenses[currency] = (data.summary.expenses[currency]??0)+amount;
      data.summary.localBalance[currency] = (data.summary.localBalance[currency]??0)-amount;
    }
    return {...data,team,entries:[...data.entries,...team.cash].sort((a,b)=>b.date.localeCompare(a.date))};
  }

  function weeklyPanel(entries) {
    const period=month, goal=receiptGoal(state().settings,period);
    const heading=el('span',null,'account-weekly-heading');
    const body=el('div',null,'stack account-weekly-body');
    const fold=summaryFold('Как идёт месяц','account-weekly-'+period,[body]);
    fold.classList.add('account-weekly');
    fold.firstElementChild.replaceChildren(heading);
    let quotes=rates.read();
    const value=amounts=>{
      const equivalent=receiptEquivalent(amounts,quotes,goal);
      return equivalent.total==null?totals(amounts):(equivalent.used.length?'≈ ':'')+A.money(equivalent.total,'RSD');
    };
    const signed=amounts=>A.CURRENCIES.filter(currency=>amounts[currency]).map(currency=>
      (amounts[currency]<0?'−':'+')+A.money(Math.abs(amounts[currency]),currency)).join(' · ');
    const differs=amounts=>Object.values(amounts).some(Boolean);
    const breakdown=(title,key,amount,detail,items)=>{
      const block=summaryFold(title,'account-weekly-'+key+'-'+period,[text(detail),...items]);
      block.firstElementChild.replaceChildren(append(el('span',null,'account-weekly-heading'),el('span',title),
        el('strong',value(amount),'account-weekly-total')));
      return block;
    };
    const captions={pause:'Запланирована пауза',cancelled:'Персоналка не состоится или не состоялась',moved:'Перенос в пределах месяца',
      restored:'Снова в прогнозе',added:'Добавлено в план поступлений',rate:'Изменилась стоимость',removed:'Позиция ушла из прогноза',
      overdue:'Платёж просрочен',unreviewed:'Персоналка без отметки'};
    const draw=(report,schedule,loading)=>{
      const current=receiptEquivalent(report.forecast,quotes,goal), partial=report.active&&(!schedule?.live||report.unpriced);
      const label=report.active?'Прогноз до конца месяца':'Итог месяца';
      const gap=current.total==null||partial?'':current.remaining>0?'До цели '+A.money(current.remaining,'RSD'):'Цель достигнута';
      heading.replaceChildren(append(el('span'),el('strong','Как идёт месяц'),text('Срез на '+formatDate(report.asOf))),
        append(el('span',null,'account-weekly-total'),el('strong',value(report.forecast)),text(partial?'Неполный прогноз':label),
          gap&&text(gap,current.remaining>0?'small danger-text':'small muted')));
      const planCaption='Неделя '+formatDate(report.weekFrom)+'–'+formatDate(report.weekTo);
      const week=group(planCaption,
        line('План по датам оплат и занятий',report.weekPlanComplete?'':'Часть расписания может отсутствовать',value(report.weekPlan)),
        line('Получено за неделю','',value(report.weekReceived)));
      if (!report.future&&report.weekPlanComplete) {
        const balance=financeDifference(report.weekReceived,report.weekPlanThrough);
        const cutoff=report.weekThrough<report.weekTo?'К плану на '+formatDate(report.weekThrough):'';
        week.append(line('Отклонение от плана недели',cutoff,signed(balance)||A.money(0,'RSD')));
      }
      if (report.planDates.length) {
        week.append(summaryFold('Даты и суммы плана','account-weekly-plan-'+period,[
          line('Абонементы','По срокам оплаты',value(report.weekSubscriptions)),
          line('Персоналки','По расписанию',report.weekPlanComplete?value(report.weekPersonal):'—'),
          ...report.planDates.map(({date,total,subscriptions,personal})=>line(formatDate(date),
            [differs(subscriptions)&&'Абонементы '+totals(subscriptions),differs(personal)&&'Персоналки '+totals(personal)]
              .filter(Boolean).join(' · '),value(total))),
          report.baseline&&text('План зафиксирован '+formatDate(report.baseline.asOf)+'.')
        ]));
      }
      const variance=report.reference&&financeDifference(report.forecast,report.reference.forecast);
      const reasons=report.active&&group('Что изменило прогноз месяца',
        variance&&schedule?.live&&differs(variance)&&line('Изменение с '+formatDate(report.reference.asOf),'С учётом новых оплат',signed(variance)),
        ...report.changes.map(change=>line(clientName(change.clientId),
          [captions[change.kind],change.previousDate?formatDate(change.previousDate)+' → '+formatDate(change.date)
            :change.pauseFrom?'с '+formatDate(change.pauseFrom):formatDate(change.date)].join(' · '),
          change.amount?signed({[change.currency]:change.amount}):change.kind==='moved'?'Без изменения прогноза':'')),
        !report.changes.length&&text(report.reference?'Изменений расписания и начислений к прошлому срезу нет.':'Пока нет сохранённого среза для сравнения.'));
      const personal=report.personalPayments.length?breakdown('Оплаты за будущие персоналки','personal-payments',report.personal,
        'К получению после зачёта авансов',report.personalPayments.map(visit=>line(clientName(visit.clientId),
          [visit.start?formatDate(visit.start,true):formatDate(visit.date),visit.place,
            visit.amount>visit.expected&&A.money(visit.amount-visit.expected,visit.currency)+' из аванса'].filter(Boolean).join(' · '),
          A.money(visit.expected,visit.currency))))
        :line('Оплаты за будущие персоналки','После зачёта авансов',schedule?value(report.personal):'—');
      const debts=report.debtors.length&&breakdown('Долги вне прогноза','debts',report.debts,
        'Накопленный долг на '+formatDate(report.asOf)+' · даты погашения неизвестны',report.debtors.map(({client,totals:balance})=>
          line(client.name,'',totals(balance),()=>openClient(client.id,{history:true}))));
      body.replaceChildren(week,...(reasons?[reasons]:[]),
        ...(report.active?[summaryFold('Из чего складывается прогноз','account-weekly-breakdown-'+period,[
          line('Уже получено','',value(report.receipts)),
          line('Будущие оплаты абонементов','После зачёта авансов',value(report.subscriptions)),
          personal,debts
        ])]:[]),
        ...(loading?[text('Загружаю расписание персоналок…')]:!schedule?[text('Расписание недоступно. Суммы по персоналкам могут отсутствовать.')]:[]),
        ...(schedule&&!schedule.live?[text('Сохранённое расписание от '+formatDate(schedule.asOf,true)+'.')]:[]),
        ...(report.unpriced?[text('Персоналки без однозначного клиента или тарифа · '+report.unpriced)]:[]),
        ...(report.unreviewed?[text('Прошедшие персоналки без отметки · '+report.unreviewed)]:[]),
        ...(report.active&&current.used?.length?[text('Курс НБС на '+[...new Set(current.used.map(rate=>formatDate(rate.date)))].join(' · ')+'.')]:[]));
    };
    const calculate=schedule=>weeklyFinance(state(),{month:period,entries,schedule});
    draw(calculate(),null,true);
    void readAccountingSchedule(period).catch(()=>null).then(async schedule=>{
      if (!fold.isConnected) return;
      const report=calculate(schedule);
      draw(report,schedule,false);
      if (report.checkpoint) {
        try { await commit(draft=>saveWeeklyFinanceCheckpoint(draft,report.checkpoint),false); }
        catch { if (fold.isConnected) body.append(text('Не удалось сохранить срез для следующей сверки.')); }
      }
      const currencies={...report.forecast,...report.weekPlan,...report.weekReceived,...report.debts};
      quotes=await rates.refresh(currencies);
      if (fold.isConnected) draw(calculate(schedule),schedule,false);
    });
    return fold;
  }

  function monthOperationLine(entry) {
    if (entry.operation) return operationLine(entry.operation);
    if (entry.row) return sourceLine(entry.row,entry.values);
    const {kind,amount,currency,note} = entry.teamEntry;
    const label = kind === 'payout' ? 'Выплата' : 'Расход команды';
    return line(entry.member.name,[formatDate(entry.date),label,note].filter(Boolean).join(' · '),'−'+A.money(amount,currency));
  }

  function operationsPage() {
    const {entries,review,team} = monthFinance();
    const pageSize = 6;
    const list = el('div',null,'account-history-list');
    const more = button('',()=>{
      operationBatches.set(month+'/'+operationFilter,limit()+pageSize);
      draw();
    },'subtle');
    const limit = ()=>operationBatches.get(month+'/'+operationFilter)??pageSize;
    const filters = tariffButtons([['payment','Поступления'],['session','Занятия'],['expense','Расходы']],
      operationFilter,value=>{operationFilter=value===operationFilter?'all':value;draw();return operationFilter;},'Тип операции');
    filters.classList.add('account-filter-three');
    const draw = ()=>{
      const filtered = operationFilter === 'all' ? entries : entries.filter(entry=>entry.kind===operationFilter);
      list.replaceChildren(...filtered.slice(0,limit()).map(monthOperationLine));
      if (!filtered.length) list.append(text('Операций пока нет'));
      more.hidden = limit()>=filtered.length;
      more.textContent = 'Показать ещё · '+(filtered.length-limit());
    };
    draw();
    const fold = summaryFold('Записи за месяц · '+entries.length,'account-month-entries-'+month,[filters,list,more]);
    const key = month+'/open';
    fold.open = operationBatches.get(key)??true;
    fold.addEventListener('toggle',()=>operationBatches.set(key,fold.open));
    const pending = [...review,...team.review].sort((a,b)=>b.date.localeCompare(a.date));
    return [text('Журнал поступлений, занятий и фактических расходов за выбранный месяц.'),
      row(button('Распределить оплату',()=>editPayment({fromAccount:true})),button('+ Расход',()=>editExpense())),
      fold,pending.length&&summaryFold('Сверка и отменённые · '+pending.length,'account-month-review-'+month,[
        team.review.length>0&&text('Выплаты с возможным совпадением показаны здесь до сверки.'),
        ...pending.map(monthOperationLine)
      ])];
  }

  function summary() {
    const {summary,team,entries} = monthFinance();
    const metrics = canManageTeam() ? receiptPanel(summary.receipts)
      : append(el('div', null, 'panel stack'), text('Получено за месяц'), totalDisplay(summary.receipts));
    const subscriptions=month>=today().slice(0,7)&&A.monthlySubscriptionForecast(state(),month,today());
    const forecast=subscriptions&&summaryFold('Ожидаемые абонементы · '+totals(subscriptions.expected),'account-subscription-forecast-'+month,[
      text('Остаток по абонементам с предстоящими сроками оплаты.'),
      ...(subscriptions.paused.length?[text('Исключены из прогноза на время запланированной паузы'),
        ...subscriptions.paused.map(({client,service,charge})=>line(client.name,
          serviceTitle(service)+' · срок '+formatDate(charge.due),A.money(charge.remaining,service.currency),
          ()=>openClient(client.id)))]:[])
    ]);
    if(forecast){
      const heading=forecast.firstElementChild;
      const excluded=A.CURRENCIES.filter(currency=>subscriptions.excluded[currency])
        .map(currency=>'−'+A.money(subscriptions.excluded[currency],currency)).join(' · ');
      heading.replaceChildren(append(el('span',null,'account-forecast-summary'),
        el('span',heading.textContent),
        el('span','Из-за пауз '+(excluded||A.money(0,'RSD')),'small '+(excluded?'danger-text':'muted'))));
    }
    const byDirection = group('Источники поступлений', ...Object.entries(statementLabels).map(([key,label])=>line(label,'',totals(summary.blocks[key]||{}))),
      summary.blocks.advance&&line('Внесено на баланс клиентов','',totals(summary.blocks.advance)));
    const lastDay = addDays(A.nextMonth(month)+'-01',-1);
    const asOf=lastDay<today()?lastDay:today();
    const balances=A.personalBalances(state(),asOf);
    const clientAdvances=A.clientAdvanceSummary(state(),undefined,asOf).totals;
    const personal = summaryFold('Персональные занятия', 'account-personal-totals', [
      line('Проведено · '+summary.count, 'Стоимость проведённых занятий', totals(summary.sessions)),
      line('Авансы по персональным тарифам','',totals(balances.advance)),
      line('Клиенты должны', '', totals(balances.debt))
    ]);
    const ads = entries.filter(({kind,operation,row})=>kind==='expense'&&
      (operation?.category==='Реклама'||row?.name.trim().toLocaleLowerCase('ru')==='реклама'));
    const advertising = {};
    for (const {operation,row} of ads) {
      const amounts = operation ? {[operation.currency]:operation.amount} : row.values;
      for (const [currency,amount] of Object.entries(amounts)) advertising[currency]=(advertising[currency]??0)+amount;
    }
    const source = sourceSummary(summary);
    return [metrics,weeklyPanel(entries),forecast,debtSummaryLine(),Object.keys(clientAdvances).length>0&&line('Авансы на балансе клиентов','На '+formatDate(asOf),totals(clientAdvances)),summaryFold('Возмещения','account-summary-reimbursements',[
      reimbursementsPanel({manage:true,period:month})
    ]),byDirection,personal,group('Расходы и остаток',
      line('Фактические расходы','',totals(summary.expenses)),
      summaryFold('Реклама · '+(ads.length?totals(advertising):A.money(0,'RSD')),'account-ads',[
        ...ads.map(monthOperationLine),button('+ Расход на рекламу',()=>editExpense(undefined,true,'Реклама'),'subtle')
      ]),
      line('Остаток по Белграду и персональным','Поступления по этим направлениям и авансы за вычетом фактических расходов',totals(summary.localBalance))),
      coachFinance(team),summaryFold('Движение клиентов','account-client-movement',movement()),source];
  }

  function coachFinance(team) {
    const duration = minutes=>[Math.floor(minutes/60)&&Math.floor(minutes/60)+' ч',minutes%60&&minutes%60+' мин'].filter(Boolean).join(' ');
    const labor = team.trainers.map(({member,groups,minutes,historic,accrued,paid,unpriced})=>{
      const currencies = A.CURRENCIES.filter(c=>c in accrued || c in paid);
      return append(el('div',null,'account-trainer-line'),
        line(member.name,[groups>0&&'Групповых: '+groups,minutes>0&&duration(minutes),
          historic>0&&'Архивных без начисления: '+historic,unpriced>0&&'Работа без суммы: '+unpriced].filter(Boolean).join(' · '),
          canManageTeam()?'›':'',canManageTeam()?()=>navigate('#admin/team/'+member.id):null),
        ...currencies.map(currency=>{
          const earned = accrued[currency]??0, sent = paid[currency]??0;
          return line('Начислено '+A.money(earned,currency),sent?'Выплачено в этом месяце '+A.money(sent,currency):'',
            earned>=sent ? 'Осталось '+A.money(earned-sent,currency) : '');
        }));
    });
    const paid = {};
    for (const {teamEntry:{amount,currency}} of team.cash) paid[currency]=(paid[currency]??0)+amount;
    return summaryFold('Работа и выплаты команды','account-team-finance-'+month,[
      canManageTeam()&&button('Тренировки без отметки →',()=>navigate('#todo/schedule/review/'+month),'subtle'),
      labor.length>0&&el('h3','Проведено и начислено'),...labor,
      line('Выплачено и потрачено по записям команды','Админ → Команда → карточка участника',totals(paid)),
      team.review.length>0&&text('Возможные совпадения выплат в разделе «Операции → Сверка» · '+team.review.length)
    ]);
  }

  function paymentsPage() {
    if(registerFilter==='debt')return [button('← К открытым оплатам',()=>{registerFilter='open';render();},'back subtle'),debtsPage()];
    const controls = tariffButtons([['all','Все за месяц'],['open','Открытые'],['paid','Закрытые']],registerFilter,value=>{
      registerFilter=value;render();return value;
    },'Состояние оплаты');
    controls.classList.add('account-filter-three','account-payment-tabs');
    const debtButton=debtSummaryLine();
    const review=billingGapReview();
    if (registerFilter!=='open') return [controls,debtButton,review,monthlyRegister()];
    const scopes = tariffButtons([['monthly','Месячные'],['Зал','Зал'],['Улица','Улица']],openScope,value=>{
      openScope=openScope===value?'all':value;render();return openScope;
    },'Вид оплаты');
    scopes.classList.add('account-filter-three');
    const filterPanel=append(el('div',null,'account-payment-filter'),scopes);
    const header=append(el('div',null,'account-payment-controls'),controls,filterPanel);
    if (openScope==='all') return [header,debtButton,review,monthlyRegister(),receivablesPage()];
    return [header,debtButton,openScope==='monthly'?review:null,openScope==='monthly'?monthlyRegister():receivablesPage(openScope)];
  }

  function monthlyRegister() {
    const open = registerFilter === 'open';
    if(open)return openMonthlyRegister();
    const date = today();
    const data = A.monthlyPaymentRegister(state(),month,date);
    const withOpenPeriods = new Set(A.openMonthlyPayments(state(),month > date.slice(0,7) ? month : date.slice(0,7),date)
      .map(({client})=>client.id));
    const rows = data.clients.flatMap(({client,status,charges})=>{
      if (registerFilter==='paid'&&status!=='paid') return [];
      const rowStatus = status;
      const type = {paid:'paid',overdue:'overdue',due:'pending',upcoming:'pending'}[rowStatus];
      const detail = append(el('div',null,'account-register-detail'),
        ...charges.map(({service,charge,status:payment})=>line(serviceTitle(service),[
          charge.coverageOnly ? 'Закрыто по сверке' : payment==='paid' ? charge.adjusted ? 'Закрыто с корректировкой' : 'Оплачено' : paymentLabels[payment],
          charge.lastPaidOn ? 'Оплата '+formatDate(charge.lastPaidOn) : 'Срок '+formatDate(charge.due)
        ].join(' · '),A.money(charge.remaining||service.rate,service.currency),charge.remaining ? ()=>editPayment({
          clientId:client.id,serviceId:service.id,period:month,suggested:charge.remaining,fromAccount:true
        }) : null)),row(button('Карточка',()=>openClient(client.id),'subtle'),
          withOpenPeriods.has(client.id)&&button('Урегулировать',()=>editMonthlyDebt(client.id,{
            serviceId:charges.find(({charge})=>charge.remaining)?.service.id,month
          }),'subtle')));
      const item = section('',`account-register-${month}-${client.id}`,[detail]);
      item.classList.add('account-register-row');
      append(item.firstElementChild,el('span',client.name),el('span',paymentLabels[rowStatus],'payment-indicator payment-'+type));
      return [item];
    });
    const heading = 'Оплаты за '+monthLabel(month);
    return append(el('section',null,'stack'),group(heading,
      line('Закрыли месяц', 'По месячным тарифам',data.paid+' из '+data.clients.length),
      line('План по тарифам','',totals(data.expected)),
      line('Закрыто за месяц','Оплаты, сверка и корректировки',totals(data.covered)),
      Object.keys(data.adjustments).length>0&&line('Из них списано или зачтено','',totals(data.adjustments)),
      line('Осталось получить','По выбранному месяцу',totals(data.remaining),()=>{
        tab='payments';registerFilter='open';openScope='all';render();
      })),
      append(el('div',null,'stack account-register'),...rows,...(!rows.length?[text('По этому фильтру записей нет')]:[])));
  }

  function openMonthlyRegister() {
    const data=A.openMonthlyPayments(state(),month,today());
    const sums=items=>items.reduce((total,{service,charge})=>{
      total[service.currency]=(total[service.currency]??0)+charge.remaining;
      return total;
    },{});
    const rows=data.map(({client,prior,charges})=>{
      const all=[...prior,...charges], overdue=all.filter(item=>item.charge.due<today());
      const preferred=charges[0]&&{serviceId:charges[0].service.id,month:charges[0].month};
      const earlier=prior.length&&line('Предыдущие месяцы',prior.map(item=>monthLabel(item.month)).filter((m,i,months)=>months.indexOf(m)===i).join(' · '),
        totals(sums(prior)));
      const detail=append(el('div',null,'account-register-detail'),earlier,
        ...charges.map(({service,charge,status,month:period})=>line(serviceTitle(service),
          paymentLabels[charge.due<today()?'overdue':status]+' · '+formatDate(charge.due),A.money(charge.remaining,service.currency),
          ()=>editPayment({clientId:client.id,serviceId:service.id,period,suggested:charge.remaining,fromAccount:true}))),
        row(button('Карточка',()=>openClient(client.id),'subtle'),button('Урегулировать',()=>editMonthlyDebt(client.id,preferred),'subtle')));
      const item=section('',`account-register-${month}-${client.id}`,[detail]);
      item.classList.add('account-register-row');
      append(item.firstElementChild,el('span',client.name),el('span',overdue.length?'Долг '+totals(sums(overdue)):totals(sums(all)),
        'payment-indicator payment-'+(overdue.length?'overdue':'pending')));
      return item;
    });
    const shown=data.flatMap(({prior,charges})=>[...prior,...charges]);
    return append(el('section',null,'stack'),group('Месячные за '+monthLabel(month),
      line('Прошёл срок','С учётом предыдущих месяцев',totals(sums(shown.filter(item=>item.charge.due<today())))),
      line('Осталось получить','Просроченные и предстоящие начисления',totals(sums(shown)))),
      append(el('div',null,'stack account-register'),...rows,...(!rows.length?[text('По этому фильтру записей нет')]:[])));
  }

  function showDebts() {
    tab='payments';registerFilter='debt';render();
  }

  function debtSummaryLine() {
    const {people,totals:balances}=A.outstandingClientDebts(state(),today());
    return line('Накопленный долг',`Клиентов: ${people.length}`,totals(balances),showDebts);
  }

  function debtsPage() {
    const date=today(),{people,totals:balances}=A.outstandingClientDebts(state(),date);
    return append(el('section',null,'stack'),group('Накопленный долг',
      line('На '+formatDate(date),`Клиентов: ${people.length}`,totals(balances))),
      ...people.map(({client,monthly,personal,totals:balance})=>{
        const item=section('',`account-debt-${client.id}`,[
          ...monthly.map(({service,month:period,charge})=>line(serviceTitle(service)+' · '+monthLabel(period),
            'Срок '+formatDate(charge.due),A.money(charge.remaining,service.currency),
            ()=>editPayment({clientId:client.id,serviceId:service.id,period,suggested:charge.remaining}))),
          monthly.length>0&&button('Урегулировать месячный долг',()=>editMonthlyDebt(client.id),'subtle'),
          ...personal.map(receivableDetails),button('Карточка',()=>openClient(client.id),'subtle')]);
        item.classList.add('account-register-row');
        append(item.firstElementChild,el('span',client.name),el('span',totals(balance),'payment-indicator payment-overdue'));
        return item;
      }),!people.length&&text('Долгов на сегодня нет.'));
  }

  function movement() {
    const events = A.movementFor(state(), month);
    return Object.entries(A.MOVEMENT).map(([kind, label]) => {
      const entries = events.filter(e => e.movement === kind);
      const people = [...new Map(entries.slice().reverse().map(e => [e.clientId, e])).values()].reverse();
      return group(`${label} · ${people.length}`, ...people.map(e => line(clientName(e.clientId), formatDate(e.day), '›', () => openClient(e.clientId))),
        people.length ? null : text('Записей пока нет'));
    });
  }

  function receivableDetails({service,unpaid,remaining}) {
    return append(el('div',null,'stack account-receivable-service'),
      line(serviceCaption(service),'К оплате',A.money(remaining,service.currency)),
      ...unpaid.map(({session,remaining}) => append(el('div',null,'stack'),
        line(formatDate(session.date) + ' · ' + session.place,'Остаток к оплате',A.money(remaining,service.currency),() => editSession({existing:session})),
        button('Урегулировать долг',()=>editDebtAdjustment([{service,session,remaining}]),'subtle account-move-date'))),
      button('Принять оплату',() => editPayment({clientId:service.clientId,serviceId:service.id,suggested:remaining}),'primary'));
  }

  function receivablesPage(place) {
    const entries = A.personalReceivables(state(),today());
    const clients = new Map();
    const total = {};
    for (const entry of entries) {
      const {clientId,currency} = entry.service;
      const unpaid = place ? entry.unpaid.filter(({session})=>session.place===place) : entry.unpaid;
      if (!unpaid.length) continue;
      const remaining = unpaid.reduce((sum,item)=>sum+item.remaining,0);
      const item = {...entry,unpaid,remaining};
      if (!clients.has(clientId)) clients.set(clientId,{items:[],sums:{}});
      const client = clients.get(clientId);
      client.items.push(item);
      client.sums[currency] = (client.sums[currency] ?? 0) + item.remaining;
      total[currency] = (total[currency] ?? 0) + item.remaining;
    }
    const list = [...clients].map(([clientId,{items,sums}]) => summaryFold(clientName(clientId) + ' · ' + totals(sums),
      'account-receivable-'+clientId,[...items.map(receivableDetails),button('Открыть карточку',()=>openClient(clientId),'subtle')]));
    return append(el('section',null,'stack'),el('h2','Персональные к получению на сегодня'),
      text('Проведено, не оплачено'),
      clients.size ? line('Всего к получению','',totals(total)) : text('Неоплаченных занятий нет'),...list);
  }

  function accountingMonthPicker() {
    const current = today().slice(0,7);
    const data = state();
    const available = [month,current,A.nextMonth(current,-11),
      ...(data.ledger?.months ?? []).map(entry=>entry.month),
      ...Object.values(book().services).map(service=>service.startsOn.slice(0,7)),
      ...Object.values(book().operations).map(operation=>operation.date.slice(0,7)),
      ...data.events.filter(entry=>entry.type===A.REIMBURSEMENT||entry.type===A.REIMBURSEMENT_RECEIPT).map(entry=>entry.date.slice(0,7)),
      ...Object.values(data.clients).flatMap(client=>client.plannedPause?[client.plannedPause.from.slice(0,7)]:[]),
      ...Object.keys(data.settings.monthlyReceiptGoals ?? {})
    ].sort();
    const options = [];
    const oldest = A.nextMonth(available[0],-1);
    for (let period=A.nextMonth(available.at(-1));period>=oldest;period=A.nextMonth(period,-1)) {
      const label = monthLabel(period);
      options.push([period,label[0].toUpperCase()+label.slice(1)]);
    }
    const picker = inlineSelect(document,options,month,'Месяц учёта');
    picker.element.classList.add('account-month');
    picker.element.addEventListener('change',()=>{
      month=picker.value;
      render();
      document.querySelector('.account-month > summary')?.focus({preventScroll:true});
    });
    return picker.element;
  }

  function page() {
    const period = accountingMonthPicker();
    const tabs = el('div', null, 'segmented account-main-tabs');
    tabs.setAttribute('role', 'group');
    tabs.setAttribute('aria-label', 'Раздел учёта');
    for (const [key, label] of [['summary','Сводка'],['payments','Оплаты'],['operations','Операции']]) {
      const control = button(label, () => { tab = key; render(); });
      control.setAttribute('aria-pressed', String(tab === key));
      tabs.append(control);
    }
    const page = append(el('div', null, 'stack-lg account-page'), append(el('div', null, 'row between'), el('h1', 'Учёт'),period),
      row(button('Быстрая запись', quickClientPicker, 'primary')),tabs);
    if (tab === 'summary') {
      if (!choices().length) page.append(text('Начни с услуги в карточке клиента. Укажи тариф и день оплаты для напоминаний в ToDo.'), row(button('К клиентам', () => navigate('#clients'), 'subtle')));
      append(page, ...summary());
    } else if (tab === 'operations') append(page, ...operationsPage());
    else append(page,...paymentsPage());
    if (tab === 'operations') {
      const ledger=state().ledger;
      const checkedAt=Object.values(ledger?.comparison??{}).map(item=>item.checkedAt)
        .sort((a,b)=>Date.parse(b)-Date.parse(a))[0];
      page.append(summaryFold('Импорт учёта', 'account-import', [
        ledger && text('Срез импортированных строк на '+formatDate(ledger.asOf)+'.'),
        checkedAt && text('Последняя сверка итогов с таблицей · '+formatDate(checkedAt,true)),
        button('Импортировать файл учёта 2026', importLedger)
      ]));
    }
    return page;
  }

  function clientPanel(client,{readOnly=false}={}) {
    const date = today();
    const services = A.clientServices(state(), client.id);
    const advance=A.clientAdvanceSummary(state(),client.id,date);
    const active = services.filter(s => !s.oneOff && client.status === 'Активный' && A.activeService(s,date));
    const includedVisits=A.premiumVisits(state(),client.id);
    const unpaidVisits = services.filter(s=>s.oneOff).map(s=>({service:s,debt:-A.serviceBalance(state(),s.id).balance})).filter(x=>x.debt>0);
    const history = A.clientAccountHistory(state(),client.id,today());
    const settlements = A.personalVisitSettlements(state(),client.id,date);
    const servicesNotFullyPaid = new Set([...settlements.values()]
      .filter(visit => visit.adjusted || visit.remaining)
      .map(visit => visit.session.serviceId));
    const historyByTariff = A.clientHistoryByTariff(state(),history,client.id);
    const statuses = A.currentPaymentStatuses(state(),today(),client.id);
    const outstanding = new Map(A.personalReceivables(state(),today(),client.id).map(item => [item.service.id,item]));
    const paused = s => (!s.endsOn || s.endsOn >= date) && A.servicePause(s,date);
    const tariffLine = (s, action) => {
      const pause = paused(s);
      const scheduled = s.pauses?.find(item=>item.from>date);
      const pauseDetail = pause?.kind === 'freeze' ? 'Заморозка с '+formatDate(pause.from)+' · Возобновление '+formatDate(pause.until)
        : pause ? 'На паузе с '+formatDate(pause.from) : scheduled ? 'Пауза запланирована с '+formatDate(scheduled.from) : '';
      return line(serviceTitle(s), [s.startsOn > date && 'С ' + formatDate(s.startsOn),
        pauseDetail,s.endsOn && s.endsOn < date && 'До ' + formatDate(s.endsOn),
        s.billingSwitch?.mode==='replace' && 'Начисление заменено за '+monthLabel(s.billingSwitch.month)]
        .filter(Boolean).join(' · '), A.money(s.rate,s.currency) + (isMonthly(s) ? ' / мес.' : ' / зан.'), action);
    };
    const currentStatus = s => {
      const info = statuses.get(s.id);
      if (!info) return null;
      let status, detail, value;
      let tone = info.type;
      if (isMonthly(s)) {
        const period = monthName(info.month);
        if (readOnly && info.type === 'paid' && !info.adjusted && !info.coverageOnly) {
          status = capitalize(period) + ' оплачен';
          detail = info.nextDue && 'Следующая оплата ' + longDate(info.nextDue);
        } else if (info.type === 'paid') {
          status = info.adjusted ? 'Месяц закрыт с корректировкой' : 'Месяц оплачен';
          detail = [period, 'срок ' + formatDate(info.due),
            info.nextDue && 'следующий срок ' + formatDate(info.nextDue)].filter(Boolean).join(' · ');
        } else if (info.type === 'none') {
          status = 'За этот месяц начислений нет';
          detail = info.nextDue && 'Следующий срок ' + formatDate(info.nextDue);
        } else {
          status = { upcoming:'Предстоит оплата', today:'Оплата сегодня', grace:'Ожидает оплаты', overdue:'Просрочено' }[info.timing];
          if (info.timing === 'upcoming') tone = 'none';
          detail = period + ' · срок ' + formatDate(info.due);
          value = A.money(info.remaining, s.currency);
        }
      } else {
        const { balance, used } = info;
        if (balance < 0) {
          status = 'К оплате';
          value = A.money(-balance, s.currency);
        } else if (balance > 0) {
          const count = Math.floor(balance / s.rate);
          status = 'Остаток аванса' + (count ? ' · хватит на ' + count + ' зан.' : '');
          value = A.money(balance, s.currency);
        } else if (used) {
          status = readOnly && !servicesNotFullyPaid.has(s.id) ? 'Все занятия оплачены' : 'Все занятия закрыты';
        }
        else {
          status = 'За занятие';
          value = A.money(s.rate, s.currency);
        }
      }
      if(info.fromClientAdvance)detail=[detail,'Из аванса '+A.money(info.fromClientAdvance,s.currency)].filter(Boolean).join(' · ');
      const item = line(serviceCaption(s), '', value);
      append(item.firstElementChild,el('span',status,`payment-indicator payment-${tone}`),detail && el('small',detail));
      const previous = info.previous;
      return append(el('div', null, 'account-client-status'), item, previous &&
        line(previous.timing === 'overdue' ? 'Просрочено за прошлые месяцы' : 'К оплате за прошлый месяц',
          'Первый срок ' + formatDate(previous.due),A.money(previous.remaining,s.currency)),
        !readOnly&&(isMonthly(s) ? button('Перенести срок',()=>editPaymentDay(s,info.month),'subtle account-move-date') :
          outstanding.has(s.id) && button('Неоплаченные занятия',() => modal('Проведено, не оплачено',form => {
            form.append(receivableDetails(outstanding.get(s.id)));
          },{saveLabel:null}),'subtle account-move-date')));
    };
    const advanceScopes=Object.entries(A.ADVANCE_SCOPES).flatMap(([scope,label])=>
      advance.scopes[scope]?[label+' · '+totals(advance.scopes[scope])]:[]);
    const advanceLine=advance.receipts.size>0&&line('Баланс аванса',advanceScopes.join(' / '),
      Object.keys(advance.totals).length?totals(advance.totals):'Исчерпан');
    if(readOnly){
      const debt=A.outstandingClientDebts(state(),date).people.find(person=>person.client.id===client.id);
      return append(el('div',null,'stack-lg account-page'),el('h1','Оплаты'),
      debt&&append(el('section',null,'panel stack'),el('h2','Накопленный долг'),el('strong',totals(debt.totals),'account-value')),
      append(el('section',null,'stack account-section'),el('h2','Оплаты и занятия'),advanceLine,...active.map(currentStatus),
        ...unpaidVisits.map(({service,debt})=>line(serviceCaption(service),'К оплате',A.money(debt,service.currency))),
        !active.length&&!unpaidVisits.length&&text('Нет действующих услуг')),
      group('История оплат и занятий',clientHistory(history,client.id,historyByTariff,settlements,{readOnly:true})));
    }
    const payments = quickOptions(client.id,active,statuses);
    const previous = services.filter(s => !s.oneOff && s.startsOn <= date && !active.includes(s))
      .sort((a,b) => b.startsOn.localeCompare(a.startsOn));
    const personalDebt = previous.map(s=>outstanding.get(s.id)).find(Boolean);
    const oldCharge = personalDebt ? null : A.firstPastCharge(state(),previous.filter(isMonthly),date);
    const previousDebt = personalDebt || oldCharge;
    const future = services.filter(s => !s.oneOff && s.startsOn > date);
    const shownTariffs = new Set([...active,...previous].map(A.tariffKey));
    const restorable = new Set([...active,...future].map(A.tariffKey));
    const mayReturn = ['Активный','На паузе','Завершил'].includes(client.status);
    const restoreAssigned = previous.map(s => {
      const key = A.tariffKey(s);
      const action = mayReturn && !restorable.has(key) && (()=>returnTariff(client,key,{service:s}));
      restorable.add(key);
      return withRestore(tariffLine(s,paused(s) && (()=>serviceActions(s))),serviceTitle(s),action);
    });
    const prior = client.priorTariff;
    const priorKey = prior && A.tariffKey(prior);
    const pastKeys = Object.keys(A.TARIFF_LABELS).filter(key=>historyByTariff.has(key) || key===priorKey);
    const previousFromHistory = pastKeys.flatMap(tariff => {
      if (shownTariffs.has(tariff)) return [];
      const preset = tariff===priorKey ? prior : null;
      const entries = historyByTariff.get(tariff) ?? [];
      const records = entries.flatMap(item => {
        if (item.type === 'ledger') return [item.row];
        if (item.type === 'operation' && !item.operation.voided) return [item.operation];
        return [];
      });
      if (!records.length && !preset) return [];
      const lastVisit = records.find(record => record.kind === 'session' && record.date);
      const lastSession = lastVisit?.date;
      const lastPayment = records.find(record => ['payment','shared'].includes(record.kind) && record.date)?.date;
      const label = A.TARIFF_LABELS[tariff] + (tariff.startsWith('personal-') ? ' · разовые занятия' : '');
      const prices = lastVisit?.values && Object.entries(lastVisit.values).filter(([,value])=>value>0);
      const price = lastVisit?.currency ? [lastVisit.currency,lastVisit.amount] :
        lastVisit?.sourceLedgerRowId && prices?.length===1 ? prices[0] : null;
      const restore = mayReturn && !restorable.has(tariff) && (()=>returnTariff(client,tariff,{preset,visit:lastVisit,price}));
      return [withRestore(line(label,lastSession ? 'Последнее занятие · '+formatDate(lastSession) :
        lastPayment ? 'Последняя оплата · '+formatDate(lastPayment) : ''),A.TARIFF_LABELS[tariff],restore)];
    });
    const historySection=section('История оплат и занятий', `${client.id}-account-history`, [clientHistory(history,client.id,historyByTariff,settlements)]);
    historySection.id='account-history-client-panel';
    historySection.tabIndex=-1;
    const gaps=A.monthlyBillingGaps(state(),date,client.id);
    const tariffSection=section('Тарифы', `${client.id}-tariffs`, [
        ...active.map(s=>tariffLine(s,()=>serviceActions(s))),
        (previous.length || previousFromHistory.length) && section('Ранее', `${client.id}-previous-tariffs`, [
          ...restoreAssigned, ...previousFromHistory,
          previousDebt && button('Записать оплату долга', () => editPayment({clientId:client.id,serviceId:previousDebt.service.id,
            period:previousDebt.month,suggested:previousDebt.remaining}), 'subtle')
        ]),
        future.length && text('Будущие тарифы'), ...future.map(s=>tariffLine(s,()=>editService(client.id,s))),
        button('Добавить тариф', () => editService(client.id), 'subtle')
      ]);
    tariffSection.id='tariffs-client-panel';tariffSection.tabIndex=-1;
    const panel=section('Оплаты и занятия', `${client.id}-account`, [
      client.billingNote && text(client.billingNote),
      ...active.map(currentStatus),
      active.some(service=>A.servicePackage(service)==='coaching')&&text('Включённые встречи · '+includedVisits.filter(entry=>localDate(new Date(entry.start)).slice(0,7)===date.slice(0,7)).length+' / 1 за месяц · всего зал: '+includedVisits.filter(entry=>entry.place==='Зал').length+', улица: '+includedVisits.filter(entry=>entry.place==='Улица').length),
      !active.length && !client.billingNote &&
        text(services.length || previousFromHistory.length ? 'Нет действующих услуг' : 'Тарифы пока не заданы'),
      ...unpaidVisits.map(({service,debt})=>{
        const visit = history.find(({operation}) => operation?.kind === 'session' && operation.serviceId === service.id);
        return line(serviceCaption(service),formatDate(visit?.date || service.startsOn)+' · К оплате',A.money(debt,service.currency),
          ()=>modal('Проведено, к оплате',form=>form.append(receivableDetails(outstanding.get(service.id))),{saveLabel:null}));
      }),
      advanceLine,
      gaps.length&&summaryFold('Начисления к проверке · '+gaps.length,client.id+'-billing-review',
        gaps.map(gap=>billingGapLine(gap,false))),
      monthlyDebtPeriods(client.id).length>0&&button('Урегулировать долг',()=>editMonthlyDebt(client.id),'subtle account-move-date'),
      row(payments.length && button('Принять оплату',()=>quickEntry(client.id,null,false,{tariffs:payments}),'primary account-main-action'),
        button('Внести аванс',()=>editClientAdvance(client.id),'subtle')),
      tariffSection,
      summaryFold('Расходы к возмещению',client.id+'-reimbursements',[reimbursementsPanel({manage:true,clientId:client.id})]),
      historySection
    ]);
    panel.classList.add('client-accounting');
    return panel;
  }

  function historyAmount({label, amount, currency, received}, voided) {
    const value = (received ? '+' : '')+A.money(amount,currency);
    const node = el('span',value,'money-amount'+(received && !voided ? ' history-received' : ''));
    node.setAttribute('aria-label',label+' '+value);
    return node;
  }

  function historyLine({title, status, context, details, amounts, displayAmounts = amounts, extra, notes = [], edit = [], recordPayment, adjustDebt, voided = false}) {
    const values = append(el('span',null,'account-value history-amounts'),...displayAmounts.map(unit=>historyAmount(unit,voided)));
    if (voided) values.classList.add('history-voided');
    return line(title,[status,context].filter(Boolean).join(' · '),values,()=>modal(title,form=>{
      const amountRows = amounts.map(unit => {
        const value = el('span',null,'account-value');
        if (voided) value.classList.add('history-voided');
        value.append(historyAmount(unit,voided));
        return line(unit.label,'',value);
      });
      const corrections = edit.length && append(el('details',null,'fold'),el('summary','Исправить запись'),
        append(el('div',null,'row fold-body'),...edit.map(([label,action])=>button(label,()=>action(form),'subtle'))));
      append(form,text([status,context].filter(Boolean).join(' · ')),append(el('div',null,'history-details'),...amountRows),
        details && text(details),extra?.(),...notes.filter(Boolean).map(note=>text(note)),
        recordPayment && button('Записать оплату',recordPayment,'primary'),
        adjustDebt && button('Урегулировать долг',adjustDebt,'subtle'),corrections);
    },{saveLabel:null,cancelLabel:'Закрыть'}));
  }

  function editSessionPayment(visit, remaining) {
    modal('Записать оплату',form=>{
      const date = dateInput(visit.date);
      const amount = moneyInput(remaining);
      const currency = select(currencyOptions,visit.currency);
      const credit = moneyInput(remaining);
      const creditField = field('Зачесть в валюте занятия, '+visit.currency,credit);
      const refresh = ()=>{creditField.hidden=currency.value===visit.currency;};
      currency.addEventListener('change',refresh);
      refresh();
      append(form,text([clientName(visit.clientId),formatDate(visit.date),visit.place].join(' · ')),field('Дата получения',date),
        append(el('div',null,'account-fields'),field('Получено',amount),field('Валюта платежа',currency)),creditField);
      return async()=>{
        const received = {date:recordedDate(date),amount:A.amountMinor(amount.value),currency:currency.value};
        if (currency.value!==visit.currency) received.credit=A.amountMinor(credit.value);
        const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(
          JSON.stringify([visit.sourceId ?? visit.id,remaining,received])));
        received.paymentId = 'history-payment-'+Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');
        const result = await commit(s=>A.saveSessionPayment(s,visit,{...received,expectedRemaining:remaining}));
        message(result.alreadyReceived?'Занятие связано с ранее записанной оплатой':'Оплата занятия записана');
      };
    });
  }

  function clientHistoryLine(operation, session, clientId, tariff, application, settlement, readOnly) {
    const payment = operation.kind==='payment' ? operation : null;
    const visit = session || (operation.kind==='session' ? operation : null);
    const voided = operation.voided;
    const when = formatDate(operation.date);
    const info = payment && paymentBreakdown(payment,clientId,tariff);
    if (readOnly && payment?.advance?.clientId === clientId && !voided) {
      const full = tariff === 'all';
      let label = full ? 'Аванс внесён' : 'Из аванса';
      if (tariff === 'belgrade') {
        label = 'Из аванса за группу';
        if (info.items.length && info.items.every(item => item.month && item.credit >= findService(item.serviceId).rate)) {
          const months = [...new Set(info.items.map(item => item.month))].sort();
          const sameYear = months.every(month => month.slice(0,4) === months[0].slice(0,4));
          const period = monthList.format(months.map(sameYear ? monthName : monthLabel));
          label = capitalize(period) + (months.length === 1 ? ' оплачен' : ' оплачены') + ' из аванса';
        }
      }
      const amount = A.money(info.amount, payment.currency);
      return line(tariff === 'belgrade' ? longDate(operation.date) : when, label,
        el('span', amount, 'money-amount' + (full ? ' history-received' : '')));
    }
    const received = payment && {label:'Поступило',amount:info.amount,currency:payment.currency,received:true};
    const charged = visit && {label:'Стоимость занятия',amount:visit.amount,currency:visit.currency,received:false};
    const showAdvanceOnly = readOnly && !payment && visit && settlement &&
      !settlement.remaining && !settlement.adjusted && settlement.fromAdvance === visit.amount;
    let status;
    if (session) status = 'Проведено и оплачено';
    else if (payment?.advance?.reconciled) status = 'Аванс · расчёт по сверке';
    else if (payment?.advance) status = payment.allocations.length ? 'Поступление · часть в аванс' : 'Получен аванс';
    else if (!visit) status = application?.advance > 0
      ? application.covered ? 'Поступление · часть в аванс' : 'Получен аванс' : 'Поступление';
    else if (!settlement) status = 'Проведено';
    else if (settlement.remaining === visit.amount) status = 'Проведено · к оплате';
    else if (settlement.adjusted) status = settlement.remaining ? 'Проведено · остаток к оплате' : 'Проведено · закрыто с корректировкой';
    else if (settlement.remaining) status = 'Проведено · частично оплачено';
    else if (settlement.paidOn > visit.date) status = 'Проведено · оплачено позже';
    else if (showAdvanceOnly) status = 'Оплачено из аванса';
    else if (settlement.fromAdvance === visit.amount) status = 'Проведено · оплачено из аванса';
    else status = 'Проведено и оплачено';
    let details;
    if (application && payment) {
      details = [application.covered>0 && 'Погашено '+A.money(application.covered,application.currency),
        application.advance>0 && application.covered>0 && 'В аванс '+A.money(application.advance,application.currency)].filter(Boolean).join(' · ');
    } else if (settlement && visit && !showAdvanceOnly) {
      const shared = settlement.fromOtherAdvance || 0;
      const clientAdvance=settlement.fromClientAdvance||0;
      const own = settlement.fromAdvance - shared - clientAdvance;
      details = [own>0 && 'Зачтено из аванса '+A.money(own,visit.currency),
        shared>0 && 'Из аванса за другое место · '+A.money(shared,visit.currency),
        clientAdvance>0 && 'С баланса аванса '+A.money(clientAdvance,visit.currency),
        settlement.adjusted>0 && 'Скорректировано '+A.money(settlement.adjusted,visit.currency),
        settlement.remaining>0 && 'К оплате '+A.money(settlement.remaining,visit.currency),
        !settlement.remaining && !settlement.adjusted && settlement.paidOn > visit.date && 'Оплачено '+formatDate(settlement.paidOn)].filter(Boolean).join(' · ');
    }
    const extra = !readOnly && !payment && settlement?.fromAdvance>0 ? () => {
      const balance = settlement.fromOtherAdvance||settlement.fromClientAdvance
        ? A.availablePersonalAdvance(state(),book().services[visit.serviceId],visit.date,visit.place)
        : A.serviceBalance(state(),visit.serviceId,visit.date).balance;
      return line('Аванс на конец дня','',A.money(Math.max(0,balance),visit.currency));
    } : payment?.advance ? ()=>{
      const entry=A.clientAdvanceSummary(state(),clientId,today()).receipts.get(payment.id);
      if(!entry)return null;
      return append(el('div',null,'stack'),
        ...entry.uses.map(use=>line(serviceTitle(findService(use.serviceId)),formatDate(use.date)+' · Списано из аванса',A.money(use.amount,payment.currency))),
        payment.advance.reconciled&&line('Закрыто по договорённости','Сверка за прошлый период',A.money(payment.advance.reconciled,payment.currency)),
        line('Остаток от поступления','',A.money(entry.remaining,payment.currency)));
    } : null;
    const context = visit ? '' : info.tariffs;
    const amounts = [received,charged].filter(Boolean);
    return historyLine({title:when+(visit ? ' · '+visit.place : ''),status:voided ? 'Запись отменена' : status,
      context,details,amounts,displayAmounts:session ? [received] : amounts,extra,
      recordPayment:!readOnly&&!voided && visit && settlement?.remaining>0 && (()=>editSessionPayment({...visit,clientId},settlement.remaining)),
      adjustDebt:!readOnly&&!voided && visit && settlement?.remaining>0 &&
        (()=>editDebtAdjustment([{service:findService(visit.serviceId),session:visit,remaining:settlement.remaining}])),
      notes:readOnly?[]:[...new Set([visit?.note,payment?.note])],voided,edit:readOnly?[]:[
        visit && ['Изменить занятие',()=>editSession({existing:visit})],
        payment && !payment.advance?.reconciled && ['Изменить оплату',()=>payment.advance?editClientAdvance(payment.advance.clientId,payment):editPayment({existing:payment})]
      ].filter(Boolean)});
  }

  function editImportedPayment(entry, fromAccount = false) {
    modal('Редактировать оплату',form=>{
      const date = dateInput(entry.date);
      const context = [entry.kind === 'shared' ? 'Общий платёж семьи' : '', 'За '+monthLabel(entry.month)].filter(Boolean).join(' · ');
      append(form,text(context),field('Дата получения',date));
      const entries = A.CURRENCIES.filter(c=>entry.values[c]>0).map(from=>{
        const amount = moneyInput(entry.values[from]);
        const currency = select(currencyOptions,from);
        const parts = Object.entries(entry.packageParts?.[from] || {}).map(([pkg,value])=>[pkg,moneyInput(value)]);
        append(form,append(el('div',null,'account-fields'),field('Получено',amount),field('Валюта платежа',currency)),
          parts.length && append(el('div',null,'stack account-allocation'),el('h3','Распределение по услугам'),
            ...parts.map(([pkg,control])=>field(A.PACKAGES[pkg],control))));
        return {from,amount,currency,parts};
      });
      return async()=>{
        const changes = entries.map(({from,amount,currency,parts})=>({
          from,currency:currency.value,amount:A.amountMinor(amount.value),
          ...(parts.length && {parts:Object.fromEntries(parts.map(([pkg,control])=>[pkg,A.amountMinor(control.value)]))})
        }));
        const actualDate = recordedDate(date);
        if (fromAccount) {
          month = actualDate.slice(0,7);
          operationFilter = 'payment';
          operationBatches.set(month+'/open',true);
        }
        await commit(s=>changeImportedPayment(s,entry,{date:actualDate,entries:changes}));
        message('Оплата обновлена');
      };
    });
  }

  function importedHistoryLine(entry,readOnly) {
    if(readOnly&&entry.kind==='shared')return line(entry.date?formatDate(entry.date):monthLabel(entry.month),
      'Семейная оплата · доля отдельно не указана');
    const label = {payment:'Поступление',shared:'Семейная оплата · общая сумма',session:'Занятия за месяц'}[entry.kind];
    const received = entry.kind !== 'session';
    const amounts = A.CURRENCIES.filter(currency=>entry.values[currency]>0).map(currency=>({
      label:received?'Поступило':'Стоимость занятий',currency,amount:entry.values[currency],received}));
    const period = monthLabel(entry.month);
    const visit = A.importedPersonalVisit(entry);
    if (!received && (entry.sourceLedgerRowId || visit)) {
      const when = entry.date ? formatDate(entry.date) : period;
      const title = [when,entry.place].filter(Boolean).join(' · ');
      const status = entry.date ? 'Проведено · оплата не сверена' : 'Занятие без даты · оплата не сверена';
      const note = entry.detail.replace(/^1 зан\. × [\d.]+ \w+(?: · )?/u,'');
      return historyLine({title,status,amounts,notes:readOnly?[]:[note],
        recordPayment:!readOnly&&visit && visit.date<=today() && (()=>editSessionPayment({...visit,sourceId:entry.id},visit.amount))});
    }
    const source = state().ledger?.rows.find(row=>row.id===entry.id);
    const original = source && importedPaymentOriginal(source);
    const details = original && ['При импорте',original.date ? formatDate(original.date) : 'Без даты',totals(original.values)].join(' · ');
    return historyLine({title:entry.date ? formatDate(entry.date) : period,status:label,
      context:entry.date ? 'за '+period : '',amounts,details:readOnly?null:details,notes:readOnly?[]:[entry.detail],
      edit:!readOnly&&editableImportedPayment(source) ? [['Изменить оплату',()=>editImportedPayment(source)]] : []});
  }

  function clientHistory(history, clientId, historyByTariff,settlements,{readOnly=false}={}) {
    const operationDetails = A.personalOperationHistory(state(),clientId);
    const recorded = history.filter(item => item.type === 'operation').map(item => item.operation);
    const byId = new Map(recorded.map(operation => [operation.id, operation]));
    const pairs = new Map();
    const pairedSessions = new Set();
    for (const {session,remaining,receiptIds,fromAdvance,adjusted} of settlements.values()) {
      if (remaining || fromAdvance || adjusted || receiptIds.size !== 1) continue;
      const payment = byId.get([...receiptIds][0]);
      const allocation = payment?.allocations?.[0];
      if (!payment || payment.date !== session.date || payment.currency !== session.currency || payment.amount !== session.amount
          || payment.allocations.length !== 1 || allocation?.serviceId !== session.serviceId || allocation.credit !== session.amount) continue;
      pairs.set(payment.id, session);
      pairedSessions.add(session.id);
    }
    const tariffs = [...historyByTariff.keys()].map(key=>[key,A.TARIFF_LABELS[key]]);
    let selected = historyFilters.get(clientId);
    if (!historyByTariff.has(selected)) selected = 'all';
    const pageSize = 6;
    let limit = pageSize;
    const list = el('div',null,'account-history-list');
    const more = button('',()=>{limit += pageSize;draw();},'subtle');
    function draw(){
      const entries = (historyByTariff.get(selected) ?? history)
        .filter(item => item.type !== 'operation' || !pairedSessions.has(item.operation.id));
      list.replaceChildren(...entries.slice(0,limit).map(item => {
        if (item.type === 'coverage') {
          const { service } = item;
          const row = line('Оплачено по ' + monthLabel(service.coveredThrough));
          const note = !readOnly&&service.note?.trim();
          append(row.firstElementChild,note && el('small',note),el('small','Дата и сумма платежа не записаны'));
          return row;
        }
        if (item.type === 'ledger') return importedHistoryLine(item.row,readOnly);
        if(item.type==='premium-visit'){
          const entry=item.entry;
          return historyLine({title:formatDate(item.date)+' · '+entry.place,status:'Включено в Премиум',context:entry.location,amounts:[],
            edit:readOnly||!canManageTeam()?[]:[['Отменить отметку',async form=>{await commit(s=>A.undoPremiumVisit(s,entry.id,entry.updatedAt));form.closest('dialog').close();message('Тренировка возвращена на проверку');}]]});
        }
        if (item.type === 'billing-review') {
          const {service,month,review}=item;
          const status=review.decision==='charge'?'Начисление восстановлено':'Не начислено';
          const title=monthLabel(month)+' · '+status;
          return line(title,[serviceTitle(service),!readOnly&&review.note].filter(Boolean).join(' · '),'',
            !readOnly&&(()=>modal(title,form=>{
              append(form,text(review.note),button('Отменить решение',async()=>{
                await commit(s=>A.undoMonthlyBillingReview(s,service.id,month,review));
                form.closest('dialog').close();
                message('Месяц возвращён на проверку');
              },'subtle'));
            },{saveLabel:null,cancelLabel:'Закрыть'})));
        }
        if (item.type === 'debt-adjustment') {
          const entry = item.entry, service = findService(entry.serviceId);
          const status = A.DEBT_METHODS[entry.method];
          const period = entry.month ? monthLabel(entry.month) : formatDate(book().operations[entry.sessionId]?.date);
          return historyLine({title:formatDate(entry.date)+' · '+status,context:serviceTitle(service)+' · '+period,
            status:entry.voided?'Корректировка отменена':status,voided:entry.voided,notes:readOnly?[]:[entry.note],
            amounts:[{label:status,amount:entry.amount,currency:entry.currency}],
            edit:readOnly||entry.voided?[]:[['Отменить корректировку',async form=>{
              await commit(s=>A.voidDebtAdjustment(s,entry.id));
              form.closest('dialog').close();
              message('Корректировка отменена');
            }]]});
        }
        const operation = item.operation;
        return clientHistoryLine(operation,pairs.get(operation.id),clientId,selected,operationDetails.get(operation.id),settlements.get(operation.id),readOnly);
      }));
      if (!entries.length) list.append(text(selected === 'all' ? 'Платежей и занятий пока нет' : 'По этому тарифу записей нет'));
      more.hidden = limit >= entries.length;
      more.textContent = 'Показать ещё · ' + (entries.length-limit);
    }
    draw();
    return append(el('div',null,'stack'),tariffs.length && tariffButtons(tariffs,selected,value=>{
      selected = selected === value ? 'all' : value;
      historyFilters.set(clientId,selected);
      limit = pageSize;
      draw();
      return selected;
    }),list,more);
  }

  function settingsPanel() {
    const controls = Object.entries(A.BLOCKS).map(([key, name]) => ({ key, control: numberInput(book().reminders[key] ?? A.DEFAULT_REMINDERS[key], 0, 30), name }));
    return append(el('section', null, 'stack settings-section'),
      text('За сколько дней до срока показывать напоминание в ToDo. Ноль означает день оплаты.'),
      ...controls.map(({ name, control }) => field(name, control)), row(button('Сохранить напоминания', async () => {
        if (controls.some(({ control }) => !control.value.trim())) throw Error('Укажи число дней для каждого раздела');
        await commit(s => A.saveReminders(s, Object.fromEntries(controls.map(({ key, control }) => [key, Number(control.value)]))));
        message('Напоминания сохранены');
      })));
  }

  return { page, clientPanel, tariffsPanel, selectAdminTariff:key=>{if(Object.hasOwn(A.TARIFF_LABELS,key))adminTariff=key;}, todoItems, settingsPanel, quickEntry, quickOptions, assistantVisit, activeClientIds, resumeClient,
    reimbursementsPanel, trainingExpenses,
    scheduledSession, addScheduledTariff:(clientId,scheduled)=>editService(clientId,undefined,{scheduled}) };
}
