import {knowledgePage,knowledgeEntrance,KNOWLEDGE_ROUTE} from '../src/knowledge-ui.js';
import {money} from '../src/accounting.js';
import {exerciseGuidePanel} from '../src/exercise-guides.js';
import {addDays,validDate,TIMEZONE} from '../src/model-utils.js';

const root=document.getElementById('content'), navigation=document.getElementById('navigation');
const coachLink=document.getElementById('coach-link'), notice=document.getElementById('notice');
const dateLabel=new Intl.DateTimeFormat('ru-RU',{timeZone:TIMEZONE,day:'numeric',month:'long'});
const timeLabel=new Intl.DateTimeFormat('ru-RU',{timeZone:TIMEZONE,hour:'2-digit',minute:'2-digit'});
const monthLabel=new Intl.DateTimeFormat('ru-RU',{timeZone:TIMEZONE,month:'long',year:'numeric'});
const date=day=>day?dateLabel.format(new Date(day+'T12:00:00Z')):'';
const month=period=>period?monthLabel.format(new Date(period+'-01T12:00:00Z')):'';
const el=(tag,label,cls)=>{const item=document.createElement(tag);if(label!=null)item.textContent=label;if(cls)item.className=cls;return item;};
const append=(parent,...nodes)=>{parent.append(...nodes.filter(Boolean));return parent;};
const text=(value,cls)=>el('p',value,cls);
const link=(label,href,cls)=>{const item=el('a',label,cls);item.href=href;return item;};
const button=(label,run,cls)=>{const item=el('button',label,cls);item.type='button';item.addEventListener('click',run);return item;};
const field=(label,input)=>append(el('label',null,'stack'),el('span',label),input);
const card=(...nodes)=>append(el('section',null,'card stack'),...nodes);
const heading=label=>el('h1',label);
const stack=(...nodes)=>append(el('div',null,'stack gap'),...nodes);
contextReset();

let view, pending, revision=0, authEmail='', loginStep='email', accessMessage='', refreshPromise, noticeTimer;
const errors={sign_in:'Войди, чтобы открыть кабинет.',access_revoked:'Доступ закрыт. Свяжись с тренером.',
  bad_code:'Код не подошёл или истёк. Запроси новый.',invalid_email:'Проверь адрес электронной почты.',
  not_found:'Карточка недоступна.',unavailable:'Сейчас данные недоступны. Попробуй ещё раз.',
  invalid_result:'Проверь отметку и комментарий.',invalid_question:'Укажи тренера и текст вопроса.',try_again:'Запись изменилась. Повтори попытку.'};
function contextReset(){navigation.hidden=true;coachLink.hidden=true;notice.hidden=true;}
function status(message){
  clearTimeout(noticeTimer);
  notice.textContent=message;notice.hidden=false;
  noticeTimer=setTimeout(()=>notice.hidden=true,4200);
}
function forget(){
  revision++;view=undefined;pending=undefined;authEmail='';loginStep='email';contextReset();
}
async function http(path, data){
  const response=await fetch(path,{cache:'no-store',credentials:'same-origin',
    ...(data!==undefined&&{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})});
  const payload=await response.json().catch(()=>({error:'unavailable'}));
  if (!response.ok) throw Object.assign(new Error(errors[payload.error]||errors.unavailable),{status:response.status,code:payload.error});
  return payload;
}
async function api(path,data,renew=true){
  const current=revision;
  try {return await http(path,data);}
  catch (error) {
    if (error.status===401 && renew) {
      refreshPromise??=http('/api/auth/refresh',{}).finally(()=>refreshPromise=undefined);
      try {await refreshPromise;}
      catch (refreshError) {
        if (current===revision && [401,403].includes(refreshError.status)) {
          forget();accessMessage=refreshError.status===403?refreshError.message:'';render();
        }
        throw refreshError;
      }
      if (current===revision) return api(path,data,false);
    }
    if (error.status===403 && current===revision) {forget();accessMessage=error.message;render();}
    throw error;
  }
}
function submit(form,label,run) {
  const control=el('button',label,'primary');control.type='submit';
  const problem=el('p',null,'error');problem.setAttribute('role','alert');problem.hidden=true;
  form.addEventListener('submit',async event=>{
    event.preventDefault();if(control.disabled)return;
    control.disabled=true;problem.hidden=true;
    try {await run();}
    catch(error){problem.textContent=error.message;problem.hidden=false;}
    finally {control.disabled=false;}
  });
  return append(form,problem,control);
}
function login(){
  const isCode=loginStep==='code';
  const input=el('input');input.required=true;
  if (isCode) {input.inputMode='numeric';input.autocomplete='one-time-code';input.pattern='[0-9]{6}';input.maxLength=6;}
  else {input.type='email';input.autocomplete='email';input.maxLength=254;input.value=authEmail;}
  const form=append(el('form'),field(isCode?'Шестизначный код':'Электронная почта',input));
  submit(form,isCode?'Войти':'Получить код',async()=>{
    if (isCode){
      await api('/api/auth/verify',{email:authEmail,code:input.value.trim()},false);
      accessMessage='';history.replaceState(null,'','#today');await load();
    } else {
      await api('/api/auth/code',{email:input.value},false);
      authEmail=input.value;loginStep='code';render();
    }
  });
  return append(el('section',null,'login card stack gap'),heading(isCode?'Код из письма':'Войти или зарегистрироваться'),
    text(accessMessage || (isCode?'Если доступ открыт, код придёт на '+authEmail+'.':'Введи почту, чтобы получить одноразовый код.'),'muted break'),
    form,isCode&&button('Изменить почту или запросить код снова',()=>{loginStep='email';render();},'subtle'));
}
function factDetails(item,withDate=true){
  const duration=Math.floor(item.seconds/60)+' мин '+item.seconds%60+' с';
  const distance=item.meters!=null&&item.meters.toLocaleString('ru-RU',{maximumFractionDigits:2})+' м';
  return [withDate&&date(item.day),withDate&&timeLabel.format(new Date(item.start)),item.title,duration,distance,
    item.bpm&&item.bpm+' уд/мин'].filter(Boolean).join(' · ');
}
function linkedFact(item){
  return item.resultId&&view.calendar.activities?.find(fact=>fact.plan===item.resultId);
}
function planSummary(item){
  return [date(item.day),item.start&&timeLabel.format(new Date(item.start)),item.location,item.duration,
    item.distance&&item.distance+' км'].filter(Boolean).join(' · ');
}
function itemLink(item){
  const fact=linkedFact(item);
  const suffix=planSummary(item);
  return append(link('', '#training/'+encodeURIComponent(item.id),'item card'),el('strong',item.title),
    text(fact?'План · '+suffix:suffix,'muted small'),
    fact&&text('Suunto · '+factDetails(fact),'fact small'),
    item.cancelled&&text('Отменена','error small'),item.result&&text('Отметка отправлена','muted small'));
}
function todayPage(){
  const list=view.calendar.sessions.filter(item=>item.kind!=='weekly-report'&&item.day>=view.today);
  const today=list.filter(item=>item.day===view.today);
  const upcoming=list.find(item=>item.day>view.today&&!item.cancelled);
  const title=view.profile.name.split(' ')[0];
  return stack(append(el('header',null,'stack'),text(date(view.today),'muted'),heading('Привет, '+title)),
    view.profile.paused&&card(text('Тренировочный план на паузе.')),
    today.length?stack(...today.map(itemLink)):text('На сегодня тренировок нет.','muted'),
    upcoming&&card(el('h2','Ближайшая тренировка'),itemLink(upcoming)),
    !view.calendar.available&&!view.profile.paused&&text('Клубное расписание недоступно. Личный план показан, если опубликован.','muted small'),
    view.questions.some(item=>item.answer)&&append(link('Ответ тренера','#coach','item card'),
      text(view.questions.find(item=>item.answer).answer.text,'description')),
    view.billing.tariffs.find(item=>item.due)&&link('Оплаты · следующий срок '+date(view.billing.tariffs.find(item=>item.due).due),'#payments','item card'));
}
function choosePlan(fact){
  const week=view.week;
  const select=el('select');
  select.required=true;
  const placeholder=el('option','Выбери занятие');placeholder.value='';select.append(placeholder);
  for(const item of view.calendar.sessions){
    if(!item.resultId?.startsWith(week+'.')||linkedFact(item))continue;
    const option=el('option',[date(item.day),item.title,item.duration].filter(Boolean).join(' · '));
    option.value=item.resultId;
    select.append(option);
  }
  const dialog=el('dialog',null,'training-exercise-dialog');
  const close=()=>dialog.close();
  dialog.addEventListener('close',()=>dialog.remove());
  const form=el('form',null,'stack');
  const save=async plan=>{
    await api('/api/suunto/plan',{week,activity:fact.id,plan});
    close();
    await load(week);
  };
  if(select.options.length>1){
    form.append(field('Занятие на этой неделе',select));
    submit(form,'Привязать',()=>save(select.value));
  }else form.append(text('На этой неделе нет свободных занятий.'));
  if(fact.plan){
    const detach=button('Отвязать',async()=>{
      detach.disabled=true;
      try{await save(null);}catch(error){status(error.message);detach.disabled=false;}
    });
    form.append(detach);
  }
  root.append(append(dialog,stack(heading(fact.plan?'Изменить привязку':'Выбрать занятие'),
    text('Suunto · '+factDetails(fact)),form,button('Закрыть',close,'subtle'))));
  dialog.showModal();
}
function calendarPage(){
  const from=view.week,to=addDays(from,6);
  const group=location.hash.endsWith('/group');
  const coach=location.hash.endsWith('/coach')&&view.admin&&view.suunto?.owner;
  const entries=view.calendar.sessions.filter(item=>item.day>=from&&item.day<=to&&(item.kind==='group')===group);
  const change=days=>{location.hash='#calendar/'+addDays(from,days)+(group?'/group':coach?'/coach':'');};
  const unlinked=view.calendar.activities?.filter(item=>!item.plan)||[];
  return stack(heading(coach?'Календарь тренера':'Календарь'),coach&&text(view.profile.name,'muted'),
    append(el('div',null,'row between'),button('‹ Назад',()=>change(-7)),
    el('strong',date(from)+' — '+date(to)),button('Дальше ›',()=>change(7))),
    !coach&&append(el('div',null,'row'),
      button('Мой план',()=>{location.hash='#calendar/'+from;},group?'subtle':'primary'),
      button('Расписание группы',()=>{location.hash='#calendar/'+from+'/group';},group?'primary':'subtle')),
    ...entries.map(item=>{
      if(!coach)return itemLink(item);
      const fact=linkedFact(item);
      return card(el('strong',item.title),text((item.resultId?'План · ':'')+planSummary(item),'muted small'),
        item.result&&text([resultLabels[item.result.status],item.result.comment].filter(Boolean).join(' · ')),
        fact&&text('Suunto · '+factDetails(fact),'fact small'),
        fact&&button('Изменить привязку',()=>choosePlan(fact)));
    }),!entries.length&&card(text(view.profile.paused?'Тренировочный план на паузе.':'На эту неделю тренировок пока нет.')),
    !group&&unlinked.length&&el('h2','Suunto · без привязки'),
    ...(!group?unlinked.map(item=>card(el('strong',date(item.day)+' · '+timeLabel.format(new Date(item.start))),
      text(factDetails(item,false),'muted small'),
      item.id&&item.day<=view.today&&button('Выбрать занятие',()=>choosePlan(item),'subtle'))):[]),
    coach&&link('К моему плану','#calendar/'+from),
    !coach&&!group&&view.admin&&view.suunto?.owner&&link('Календарь тренера','#calendar/'+from+'/coach'),
    !view.calendar.available&&!view.profile.paused&&text('Клубное расписание этой недели недоступно.','muted'));
}
const resultLabels={completed:'Выполнено',partial:'Выполнено частично',skipped:'Пропущено'};
function trainingPage(item){
  if (!item) return stack(heading('Тренировка недоступна'),link('К календарю','#calendar'));
  const back='#calendar/'+view.week+(item.kind==='group'?'/group':'');
  const sections=[link('‹ К календарю',back),heading(item.title),
    text([date(item.day),item.start&&timeLabel.format(new Date(item.start)),item.location,item.coach].filter(Boolean).join(' · '),'muted'),
    item.cancelled&&text('Тренировка отменена','error'),
    item.description&&card(el('h2','Задание'),text(item.description,'description'))];
  const fact=linkedFact(item);
  if(fact)sections.splice(3,0,card(el('h2','Suunto · '+(fact.auto?'Автоматически':'Вручную')),
    text(factDetails(fact),'fact'),button('Изменить привязку',()=>choosePlan(fact))));
  if(item.builder?.length)sections.push(card(el('h2','Структура тренировки'),
    ...item.builder.map(step=>text([step.name,step.prescription,step.zone,step.details].filter(Boolean).join(' · '),'description'))));
  if (item.guides.length && item.guideId) sections.push(exerciseGuidePanel({el,append,button,text},item.guides,
    key=>'/api/guides/'+encodeURIComponent(item.guideId)+'/'+key));
  if (item.kind==='group' && !item.cancelled) sections.push(item.booking==='coach'
    ?card(text('На эту тренировку нужна запись.'),link('Записаться или отменить через тренера','#coach'))
    :text('Запись не требуется.','muted'));
  if (item.resultId) {
    const select=el('select'), comment=el('textarea');comment.maxLength=800;
    for (const [key,label] of Object.entries(resultLabels)) {const option=el('option',label);option.value=key;select.append(option);}
    select.value=item.result?.status||'completed';comment.value=item.result?.comment||'';
    const form=append(el('form',null,'result-form'),field('Как прошло',select),field('Комментарий тренеру',comment));
    submit(form,'Сохранить отметку',async()=>{
      const saved=await api('/api/result',{workout:item.resultId,status:select.value,comment:comment.value});
      item.result=saved;status('Тренер увидит отметку у тренировки.');render();
    });
    sections.push(card(el('h2','Мой результат'),item.result&&el('span','Отметка отправлена','tag'),form));
  }
  return stack(...sections);
}
function paymentsPage(){
  if(view.billing.unavailable)return stack(heading('Оплаты'),card(text('Данные об оплатах пока недоступны в бете.')));
  const sums=amounts=>Object.entries(amounts).map(([currency,total])=>money(total,currency)).join(' · ');
  const state={paid:'Месяц оплачен',pending:'Ожидается оплата',overdue:'Просрочено',none:'Нет начисления'};
  return stack(heading('Оплаты'),...view.billing.tariffs.map(service=>card(el('h2',service.title),
    service.perVisit?text(service.balance<0?'К оплате · '+money(-service.balance,service.currency):
      service.visits?'Хватит на занятий: '+service.visits:'За занятие · '+money(service.rate,service.currency)):
      text([service.adjusted?'Месяц закрыт с корректировкой':state[service.status],month(service.period)].filter(Boolean).join(' · ')),
    service.paidThrough&&text('Оплачено до '+date(service.paidThrough)+' (дата следующего периода)','muted small'),
    service.due&&text(date(service.due)+' · '+money(service.amount,service.currency)),
    service.arrears&&text('Осталось за прошлые месяцы · '+money(service.arrears,service.currency),'error small'))),
    !view.billing.tariffs.length&&text('Действующих начислений нет.','muted'),
    sums(view.billing.advance)&&card(el('h2','Баланс аванса'),text(sums(view.billing.advance))),
    append(el('details',null,'card'),el('summary','История оплат'),
      ...view.billing.receipts.map(receipt=>append(el('div',null,'row between'),text([date(receipt.day),(receipt.periods||[]).map(month).join(', ')].filter(Boolean).join(' · ')),el('strong',sums(receipt.amounts)))),
      !view.billing.receipts.length&&text('Оплаты ещё не записаны.','muted')),
    link('Уточнить способ оплаты или сообщить о расхождении','#coach','item card'));
}
function coachPage(){
  const form=el('form',null,'question-form'),select=el('select'),message=el('textarea');message.required=true;message.maxLength=4000;
  for (const coach of view.coaches) {const option=el('option',coach.name);option.value=coach.id;select.append(option);}
  let request;
  form.addEventListener('input',()=>request=null);
  if (view.coaches.length) {
    append(form,view.coaches.length>1&&field('Кому',select),field('Вопрос тренеру',message));
    submit(form,'Отправить',async()=>{
      request??=crypto.randomUUID();
      await api('/api/question',{request,coach:select.value,text:message.value});
      status('Вопрос появился у тренера.');await load(view.week);
    });
  }
  return stack(heading('Тренер'),view.coaches.length?card(form):card(text('Тренер пока не назначен.')),
    ...view.questions.map(item=>card(el('strong',item.coach),text(item.text,'description'),
      item.answer?append(el('div',null,'stack'),el('span','Ответ тренера','tag'),text(item.answer.text,'description')):text('Ожидает ответа','muted small'))));
}
function clubShortcut(title,description,route){
  return append(link(null,route,'item card knowledge-shortcut'),el('strong',title),description&&text(description,'muted small'),el('span','›','knowledge-chevron'));
}
function readKnowledge(section,id){
  const params=new URLSearchParams();if(section)params.set('section',section);if(id)params.set('id',id);
  return api('/api/knowledge'+(params.size?'?'+params:''));
}
function clubPage(){
  return stack(heading('Клуб'),clubShortcut('Тренер','Задать вопрос и посмотреть ответы','#coach'),
    knowledgeEntrance({read:readKnowledge,el,shortcut:clubShortcut}));
}
function clubKnowledgePage(){
  return knowledgePage({route:location.hash,read:readKnowledge,el,append,text,button,navigate:hash=>location.hash=hash,
    heading:(title,parent)=>append(el('header',null,'knowledge-heading'),link('‹',parent,'knowledge-back'),heading(title)),
    shortcut:clubShortcut});
}
function testsPage(testId=null){
  const host=stack(text('Загружаю подтверждённые результаты…','muted'));
  const title=heading('Тесты');
  const page=stack(link(testId?'‹ К тестам':'‹ К профилю',testId?'#tests':'#profile'),title,host);
  const renderTests=items=>{
    const resultCard=item=>card(text(date(item.day)+' '+item.day.slice(0,4),'muted small'),
      el('strong',[item.label,item.value,item.unit].filter(Boolean).join(' · ')),item.workingValue&&text('Рабочий LT2 · '+item.workingValue+' уд/мин'),
      el('span','Подтверждено ведущим тренером','tag'),item.note&&text(item.note));
    if(testId){
      const history=items.filter(item=>item.testId===testId);
      title.textContent=history[0]?.title||'Тесты';
      host.replaceChildren(...(history.length?[resultCard(history[0]),
        ...(history.length>1?[el('h2','История результатов'),...history.slice(1).map(resultCard)]:[]),
        clubShortcut('Описание теста',null,'#tests/'+testId+'/about')]:[text('Результат этого теста ещё не подтверждён.','muted')]));
      return;
    }
    const ids=[...new Set(items.map(item=>item.testId))];
    host.replaceChildren(...(ids.length?ids.map(id=>{
      const history=items.filter(item=>item.testId===id),test=history[0];
      return clubShortcut(test.title,[[test.value,test.unit].filter(Boolean).join(' '),date(test.day),history.length>1?'Результатов · '+history.length:''].filter(Boolean).join(' · '),'#tests/'+id);
    }):[text('Подтверждённых результатов пока нет.','muted')]));
  };
  let pending=false;
  async function refresh(){
    if(!host.isConnected||document.hidden||pending)return;pending=true;
    try{const result=await api('/api/tests');if(host.isConnected&&!document.hidden)renderTests(result);}
    catch(error){if(host.isConnected)host.replaceChildren(text(error.message,'muted'));}finally{pending=false;}
  }
  const clear=()=>host.replaceChildren(text('Проверяю доступ…','muted'));
  const visibility=()=>document.hidden?clear():void refresh();
  const timer=setInterval(()=>{if(!host.isConnected){clearInterval(timer);document.removeEventListener('visibilitychange',visibility);window.removeEventListener('offline',clear);}else void refresh();},10000);
  document.addEventListener('visibilitychange',visibility);window.addEventListener('offline',clear);queueMicrotask(refresh);
  return page;
}
function signOut(){
  return button('Выйти из аккаунта',async()=>{
    try {if (refreshPromise) await refreshPromise.catch(()=>{});await http('/api/auth/logout',{});} catch {status('Сервер не подтвердил выход. Повтори после подключения.');return;}
    forget();history.replaceState(null,'','#today');render();
  });
}
function requestForm(kind,label){
  const form=el('form',null,'question-form');
  const message=el('textarea');message.maxLength=500;message.required=kind!=='access';
  if(kind!=='access')form.append(field(kind==='link'?'Имя и фамилия для сверки':'Как ты хочешь тренироваться?',message));
  return submit(form,label,async()=>{
    await api('/api/access/request',{kind,message:message.value.trim()});
    await load();
  });
}
function welcomePage(){
  const pendingAccess=view.mode==='pending';
  const page=stack(heading(pendingAccess?'Доступ к кабинету':'Знакомство с THE.TRAIL'),text(view.email,'muted break'));
  if(!pendingAccess){
    const sample=el('details');
    append(sample,el('summary','Пример недели'),text('Вторник · Лёгкий бег, 30 минут'),text('Четверг · Беговые упражнения, 20 минут'),
      text('Суббота · Прогулка или спокойный бег, 40 минут'));
    const workout=el('details');
    append(workout,el('summary','Лёгкий бег · 30 минут'),text('5 минут ходьбы, 20 минут спокойного бега, 5 минут ходьбы.'));
    page.append(card(el('h2','Пример плана'),sample,workout));
  }
  if(view.request){
    const states={access:'Запрос на доступ отправлен.',link:'Запрос на смену почты отправлен. Тренер свяжется с тобой по прежнему контакту.',contact:'Тренер получил запрос на обсуждение занятий.'};
    page.append(card(el('strong',states[view.request]),text('После подтверждения войди заново по коду из письма.','muted')));
  }else if(pendingAccess){
    page.append(card(text('Твоя карточка найдена. Запроси доступ у тренера.'),requestForm('access','Запросить доступ')));
  }else{
    const contact=el('details'),linkAccount=el('details');
    append(contact,el('summary','Обсудить занятия с тренером'),requestForm('contact','Отправить запрос'));
    append(linkAccount,el('summary','Уже тренируюсь в THE.TRAIL'),text('Если раньше ты использовал другую почту, тренер проверит личность по прежнему контакту.'),
      requestForm('link','Запросить привязку'));
    page.append(card(contact,linkAccount));
  }
  return append(page,signOut());
}
function decisionForm(lead,cards,refresh){
  const form=el('form',null,'question-form');
  const name=el('input'),target=el('select'),confirm=el('input');
  const change=lead.request==='link',convert=lead.request==='contact';
  if(convert){
    name.required=true;name.maxLength=180;
    form.append(field('Имя и фамилия',name));
  }else if(change){
    target.required=true;target.append(new Option('Выбрать карточку',''));
    for(const person of cards)target.append(new Option(person.name+' · '+person.email,person.id));
    form.append(field('Существующая карточка',target),text('Старая почта потеряет доступ. История останется в карточке.','muted small'));
  }
  confirm.type='checkbox';confirm.required=true;
  form.append(append(el('label',null,'row'),confirm,el('span',change?'Личность проверена по прежнему контакту':convert?'Условия согласованы, карточки ещё нет':'Почта и карточка сверены')));
  return submit(form,change?'Сменить основную почту':convert?'Перевести в клиенты':'Открыть доступ',async()=>{
    await api('/api/admin/leads',{id:lead.id,clientId:change?target.value:lead.clientId,name:convert?name.value.trim():null,confirmed:confirm.checked});
    status('Готово. Для входа нужен новый код.');await refresh();
  });
}
function leadsPage(){
  const list=stack(text('Загружаю…','muted'));
  const labels={contact:'Обсудить занятия',access:'Запрос доступа',link:'Другая почта'};
  async function refresh(){
    try{
      const {leads,cards}=await api('/api/admin/leads');
      if(!list.isConnected)return;
      const group=(title,items)=>stack(el('h2',title+' · '+items.length),...items.map(lead=>{
        const person=cards.find(c=>c.id===lead.clientId);
        return card(el('strong',person?.name||lead.email),person&&text(lead.email,'break'),
          text(labels[lead.request]||'Знакомится с сервисом','muted'),
          text('Последний вход '+dateLabel.format(new Date(lead.lastSeen)),'small muted'),
          lead.message&&text(lead.message,'description'),lead.request&&decisionForm(lead,cards,refresh));
      }));
      list.replaceChildren(group('Новые лиды',leads.filter(x=>!x.clientId&&x.request!=='link')),
        group('Запросы действующих спортсменов',leads.filter(x=>x.clientId||x.request==='link')),
        button('Обновить',refresh,'subtle'));
    }catch(error){if(list.isConnected)list.replaceChildren(text(error.message,'error'));}
  }
  queueMicrotask(refresh);
  return stack(link('‹ К профилю','#profile'),heading('Лиды'),list);
}
function syncPage(){
  const source=view.suunto;
  const info=source.unavailable?'Временно недоступно':source.paused?'Импорт приостановлен':
    source.issue==='reauthorize'?'Нужно подключить заново':source.issue?'Повторим синхронизацию автоматически':
    source.connected?'Подключён':'Не подключён';
  const box=card(el('h2','Suunto App'),el('span',info,'tag'),
    source.lastSuccess&&text('Обновлено · '+new Date(source.lastSuccess).toLocaleString('ru-RU',{timeZone:TIMEZONE}),'muted small'));
  if(!source.owner&&!source.unavailable){
    if(!source.connected||source.issue==='reauthorize'){
      const form=el('form');
      const consent=el('input');consent.type='checkbox';consent.required=true;
      form.append(text('THE.TRAIL будет получать новые тренировки из Suunto. В твоём календаре появятся время, вид активности, длительность, дистанция и средний пульс, если он есть.'),
        append(el('label',null,'row'),consent,el('span','Разрешаю импорт и хранение этих данных')),
        link('Политика конфиденциальности','https://thetrail.space/app-privacy'));
      submit(form,'Подключить Suunto',async()=>{
        const {url}=await api('/api/suunto',{action:'start',consent:consent.checked});
        if(form.isConnected)location.assign(url);
      });
      box.append(form);
    }
    if(source.connected)box.append(button('Отключить Suunto',async()=>{
      if(!confirm('Остановить импорт и удалить тренировки Suunto из этого кабинета?'))return;
      try{await api('/api/suunto',{action:'disconnect'});await load(view.week);}
      catch(error){status(error.message);}
    },'subtle'));
  }
  return stack(link('‹ К профилю','#profile'),heading('Настройки'),el('h2','Синхронизация аккаунтов'),box,
    button('Обновить',()=>load(view.week),'subtle'));
}
function integrationsPage(){
  const access=view.suunto.athlete;
  return stack(link('‹ К профилю','#profile'),heading('Интеграции'),card(el('h2','Suunto App'),
    text('Сергей Шелковой · '+(view.suunto.connected?'Подключён':'Проверь подключение')),
    text('Вячеслав Ефимов · '+(access.enabled?(access.joined?'Доступ открыт':'Ожидает входа по почте'):'Доступ закрыт')),
    button(access.enabled?'Закрыть доступ к Suunto':'Разрешить подключение',async()=>{
      if(access.enabled&&!confirm('Отключить Suunto у Вячеслава и удалить импортированные данные из беты?'))return;
      try{await api('/api/admin/suunto',{enabled:!access.enabled});await load(view.week);}
      catch(error){status(error.message);}
    },'subtle')));
}
function profilePage(){
  return stack(heading('Мой профиль'),card(el('strong',view.profile.name),text(view.profile.email,'muted break'),
    el('span',view.profile.paused?'На паузе':'Кабинет спортсмена','tag')),
    view.admin&&clubShortcut('Лиды','Суперадмин · заявки и доступы','#admin/leads'),
    view.admin&&view.suunto?.owner&&clubShortcut('Календарь тренера',view.profile.name,'#calendar/'+view.week+'/coach'),
    view.admin&&view.suunto?.athlete&&clubShortcut('Интеграции','Доступ к Suunto App','#admin/suunto'),
    view.suunto&&clubShortcut('Настройки','Синхронизация аккаунтов','#settings'),
    !view.profile.paused&&clubShortcut('Тесты','Подтверждённые результаты','#tests'),
    card(text('Договор и условия ведения можно запросить у тренера.'),link('Спросить тренера','#coach')),
    signOut());
}
function route(){
  const [section,param]=location.hash.slice(1).split('/');
  return {section,param};
}
function routeWeek(){
  const {section,param}=route();
  if (section==='calendar' && validDate(param))return param;
  if (section==='training'&&param){
    const week=/^(\d{4}-\d\d-\d\d)\.\d+$/.exec(param)?.[1];
    if(validDate(week))return week;
  }
}
function render(){
  if(!view){contextReset();root.replaceChildren(login());return;}
  if(view.mode){contextReset();root.replaceChildren(welcomePage());return;}
  const {section,param}=route();
  let page;
  if (section==='admin'&&param==='leads'&&view.admin)page=leadsPage();
  else if(section==='admin'&&param==='suunto'&&view.admin&&view.suunto?.athlete)page=integrationsPage();
  else if(section==='settings'&&view.suunto)page=syncPage();
  else if (section==='training') {
    let key;
    try{key=decodeURIComponent(param||'');}catch{}
    page=trainingPage(view.calendar.sessions.find(item=>item.id===key));
  } else if(section==='tests'&&param&&location.hash.endsWith('/about'))page=view.profile.paused?stack(heading('Доступ на паузе'),link('К профилю','#profile')):knowledgePage({route:KNOWLEDGE_ROUTE+'/assessment/'+param,read:readKnowledge,el,append,text,button,navigate:hash=>location.hash=hash,heading:title=>append(el('header',null,'knowledge-heading'),link('‹','#tests/'+param,'knowledge-back'),heading(title)),shortcut:clubShortcut});
  else if(section==='tests')page=view.profile.paused?stack(heading('Доступ на паузе'),link('К профилю','#profile')):testsPage(param);
  else if(location.hash===KNOWLEDGE_ROUTE||location.hash.startsWith(KNOWLEDGE_ROUTE+'/'))page=clubKnowledgePage();
  else page=({calendar:calendarPage,payments:paymentsPage,profile:profilePage,coach:coachPage,club:clubPage,today:todayPage}[section]||todayPage)();
  navigation.hidden=coachLink.hidden=false;
  for(const item of navigation.querySelectorAll('a')){
    if(item.hash==='#'+(section==='training'?'calendar':['tests','settings','admin'].includes(section)?'profile':section||'today'))item.setAttribute('aria-current','page');
    else item.removeAttribute('aria-current');
  }
  root.replaceChildren(page);
}
async function load(week,{quiet=false}={}){
  if (pending) {await pending; if (!week||view?.week===week) return;}
  const current=revision;
  pending=(async()=>{
    try {
      const next=await api('/api/me'+(week?'?week='+encodeURIComponent(week):''));
      if(revision===current){
        const keep=quiet&&view?.admin===next.admin&&view?.mode===next.mode&&view?.request===next.request&&
          (location.hash==='#admin/leads'||next.mode||root.querySelector('dialog[open], form:focus-within, form input:checked'));
        view=next;if(!keep)render();
      }
    } catch(error) {
      if (revision!==current) return;
      if ([401,403].includes(error.status)) render();
      else if (view) status('Проверь обновление: '+error.message);
      else root.replaceChildren(stack(heading('Не удалось открыть кабинет'),text(error.message),button('Повторить',()=>load())));
    }
  })();
  try{await pending;}finally{if(revision===current)pending=undefined;}
}
coachLink.addEventListener('click',()=>{location.hash='coach';});
window.addEventListener('hashchange',()=>{
  const {section}=route(),week=routeWeek();
  if (week && week!==view?.week) void load(week);
  else if(section==='today'&&view?.today && (view.today<view.week||view.today>addDays(view.week,6)))void load();
  else render();
});
function recheck(){
  if(document.visibilityState==='visible' && view){
    void load(view.week,{quiet:true});
  }
}
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')recheck();});
window.addEventListener('online',recheck);
window.addEventListener('pagehide',()=>{forget();root.replaceChildren();});
window.addEventListener('pageshow',event=>{if(event.persisted)void load();});
setInterval(recheck,30000);
if ('serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js').catch(()=>{});
void load(routeWeek());
