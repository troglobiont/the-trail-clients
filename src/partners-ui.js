import {PARTNER_CATEGORIES,PARTNER_STATUSES,partnerList,partnerTasks,partnerURL,savePartner,savePartnerTask,
  completePartnerTask,savePartnerTerm,termConfirmation} from './partners.js';
import {localDate} from './model-utils.js';

const fullDate=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',year:'numeric',timeZone:'Europe/Belgrade'});
const monthDate=new Intl.DateTimeFormat('ru-RU',{month:'long',year:'numeric',timeZone:'Europe/Belgrade'});
const dated=value=>!value?'':/^\d{4}-\d{2}$/u.test(value)?monthDate.format(new Date(value+'-15T12:00:00Z')):
  /^\d{4}-\d{2}-\d{2}$/u.test(value)?fullDate.format(new Date(value+'T12:00:00Z')):value;
const amount=value=>new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2}).format(value);
const price=term=>term.price==null?'':amount(term.price)+(term.currency?' '+term.currency:'');
const displayStatus=partner=>['terms_agreed','owner_confirmed'].includes(partner.relationshipStatus)
  ?'' : PARTNER_STATUSES[partner.relationshipStatus];

const presentations=new Map([
  ['partner-vernermed',{cover:'vernermed',about:'Клиника спортивной медицины на Дорчоле. На нагрузочном тесте измеряют VO₂max и определяют тренировочные пороги.',
    address:'Jevrejska 24, Белград',links:[
      ['Подробнее о тесте','https://vernermed.com/ergospirometrija-maksimalni-test-opterecenjem-na-pokretnoj-traci-sa-pracenjem-direktne-razmene-gasova/'],
      ['Запись в клинику','https://vernermed.com/zakazite-pregled/']
    ]}],
  ['partner-garmin-navishop',{cover:'garmin',about:'Беговые GPS-часы и датчики для тренировок на шоссе и трейле. Сравнить модели можно в каталоге Garmin, посмотреть цены — в NaviShop.',
    links:[['Беговые часы Garmin','https://garmin.rs/product/category/trcanje'],['Магазин NaviShop','https://navishop.rs/']]}],
  ['partner-salomon',{cover:'salomon',about:'Кроссовки для трейла и шоссе, одежда и экипировка Salomon. В сербском каталоге Beosport можно посмотреть модели для разных покрытий.',
    links:[['Каталог Salomon в Beosport','https://rs.beosport.com/salomon']]}],
  ['partner-recovery-point',{cover:'recovery',about:'Массажная студия в Белграде. В меню студии есть спортивный, классический и расслабляющий массаж.',
    address:'Golsvordijeva 37, Белград',links:[['Студия на карте','https://yandex.com/maps/org/recovery_point/244062064341/']]}]
]);

export function createPartnersUI({state,el,append,button,row,text,field,input,select,section,modal,commit,navigate,formatDate,message,openList=()=>navigate('#partners')}) {
  const link=(label,value)=>{
    const url=partnerURL(value);if(!url)return text(label);
    const a=el('a',label,'partner-link');a.href=url;a.target='_blank';a.rel='noopener noreferrer';return a;
  };
  const contactLink=(label,prefix,value)=>{
    const a=el('a',label,'partner-link');a.href=prefix+(prefix==='tel:'?value:encodeURIComponent(value));return a;
  };
  const confirmation=(partner,term)=>{
    const source=termConfirmation(partner,term);
    if(source.level==='owner_statement')return null;
    const level=source.level==='counterparty_email'?'Подтверждено письмом':'Условия уточняются';
    return text([level,dated(source.date)].filter(Boolean).join(' · '));
  };

  function editPartner(partnerId=null) {
    const partner=state().partners?.[partnerId];
    modal(partner?'Изменить партнёра':'Новый партнёр',form=>{
      const name=input('text',partner?.name||'');name.maxLength=180;
      const category=select(PARTNER_CATEGORIES,partner?.category||'Другое');
      const status=select(Object.entries(PARTNER_STATUSES),partner?.relationshipStatus||'draft');
      const website=input('url',partner?.website||'','https://');
      const address=input('text',partner?.address?.text||partner?.storeContacts?.address||'');address.maxLength=300;
      const notes=el('textarea');notes.rows=4;notes.maxLength=4000;notes.value=partner?.notes||'';
      append(form,field('Название',name),row(field('Категория',category),field('Отношения',status)),field('Сайт',website),field('Адрес',address),field('Заметки',notes));
      return async()=>{
        if(!name.value.trim())throw Error('Введи название партнёра');
        if(website.value&&!partnerURL(website.value))throw Error('Проверь ссылку на сайт');
        const saved=await commit(s=>savePartner(s,{...(partner?{id:partner.id}:{}),name:name.value,category:category.value,
          relationshipStatus:status.value,website:website.value.trim()||null,notes:notes.value.trim(),
          address:address.value.trim()?{...partner?.address,text:address.value.trim()}:null}));
        navigate('#partners/'+saved.id);
        message('Карточка сохранена');
      };
    });
  }

  function editContact(partner,index=null) {
    const old=index===null?null:partner.contacts[index];
    modal(old?'Изменить контакт':'Добавить контакт',form=>{
      const name=input('text',old?.name||''),email=input('email',old?.email||''),phone=input('tel',old?.phone||'');
      name.maxLength=180;email.maxLength=254;phone.maxLength=60;
      append(form,field('Контактное лицо',name),field('Email',email),field('Телефон',phone));
      return ()=>{
        if(!name.value.trim()&&!email.value.trim()&&!phone.value.trim())throw Error('Заполни хотя бы одно поле контакта');
        if(email.value&&!email.validity.valid)throw Error('Проверь email');
        return commit(s=>{
          const contacts=[...s.partners[partner.id].contacts];
          const next={...old,name:name.value.trim(),email:email.value.trim()||null,phone:phone.value.trim()||null,sourceDate:localDate(),manualConfirmation:true};
          if(index===null)contacts.push(next);else contacts[index]=next;
          savePartner(s,{id:partner.id,contacts});
        });
      };
    });
  }

  function editTerm(partner,old=null) {
    modal(old?'Изменить условие':'Добавить условие',form=>{
      const title=input('text',old?.condition||old?.description||'');title.maxLength=1000;
      const description=input('text',old?.service||'');description.maxLength=1000;
      const discount=input('text',old?.discountPercent==null?'':String(old.discountPercent));discount.inputMode='decimal';
      const cost=input('text',old?.price==null?'':String(old.price));cost.inputMode='decimal';
      const currency=select([['','Не указана'],'RSD','RUB','EUR','USD'],old?.currency||'');
      const date=input('date',localDate());
      append(form,field('Условие',title),field('Услуга или товар',description),field('Скидка, %',discount),
        row(field('Цена',cost),field('Валюта',currency)),field('Дата подтверждения',date),
        text('Сохранение отметит это условие как подтверждённое тобой. Прежние письма сохранятся в источниках.'));
      const decimal=(control,max)=>{
        const value=control.value.trim().replace(',','.');if(!value)return null;
        if(!/^\d+(?:\.\d{1,2})?$/u.test(value)||Number(value)>max)throw Error('Проверь скидку и цену');
        return Number(value);
      };
      return ()=>{
        if(!title.value.trim())throw Error('Опиши условие');
        const value=decimal(cost,1e9);
        if(value!==null&&!currency.value)throw Error('Выбери валюту цены');
        return commit(s=>savePartnerTerm(s,partner.id,{...(old?{id:old.id}:{}),condition:title.value.trim(),description:title.value.trim(),
          service:description.value.trim(),discountPercent:decimal(discount,100),price:value,currency:currency.value||null,confirmedOn:date.value||localDate()}));
      };
    });
  }

  function editTask(partnerId,task=null,suggestion='') {
    modal(task?'Изменить задачу':'Задача партнёра',form=>{
      const title=el('textarea');title.rows=3;title.maxLength=1000;title.value=task?.title||suggestion;
      const due=input('date',task?.due||'');
      append(form,text(state().partners[partnerId].name,'task-title'),field('Что сделать',title),field('Срок',due));
      return ()=>commit(s=>savePartnerTask(s,partnerId,{...(task?{id:task.id}:{}),title:title.value,due:due.value||null}));
    });
  }
  function taskCard(task) {
    const card=append(el('div',null,'panel stack partner-task'),text(task.title,'task-title'),text(task.due?formatDate(task.due):'Без срока'));
    card.id=task.id;card.tabIndex=-1;
    if(task.due&&task.due<localDate()&&task.phase!=='done')card.classList.add('task-tile-overdue');
    return append(card,row(task.phase==='done'?button('Вернуть',()=>commit(s=>completePartnerTask(s,task.id,false)),'subtle'):
      button('Выполнено',()=>commit(s=>completePartnerTask(s,task.id)),'subtle'),
      button('Изменить',()=>editTask(task.partnerId,task),'subtle')));
  }

  function cover(partner,presentation,detail=false){
    const art=el('span',null,'partner-cover');
    art.setAttribute('aria-hidden','true');
    if(presentation){
      art.dataset.cover=presentation.cover;
      const img=el('img',null);
      img.src='./partners/'+presentation.cover+'.jpg';
      img.alt='';
      img.decoding='async';
      img.loading=detail?'eager':'lazy';
      img.addEventListener('error',()=>img.remove(),{once:true});
      art.append(img);
    }else{
      const initials=partner.name.split(/\s+/u).slice(0,2).map(part=>[...part][0]).join('').toUpperCase();
      art.append(el('span',initials,'partner-initials'));
    }
    return art;
  }

  function page({embedded=false,readOnly=false}={}) {
    const page=el('div',null,'stack-lg');
    const partners=partnerList(state()).filter(p=>!readOnly||!p.archivedAt);
    const list=el('div',null,'partner-list');
    for(const p of partners){
      const discounts=[...new Set(p.benefits.filter(term=>term.discountPercent!=null)
        .map(term=>'−'+amount(term.discountPercent)+'%'))].join(' / ');
      const badge=p.archivedAt?'В архиве':p.relationshipStatus==='paused'?displayStatus(p):discounts||displayStatus(p);
      const arrow=el('span','›','partner-chevron');arrow.setAttribute('aria-hidden','true');
      const tile=append(button('',()=>navigate('#partners/'+p.id),'partner-tile'),cover(p,presentations.get(p.id)),
        append(el('span',null,'partner-tile-info'),el('strong',p.name),el('span',p.category,'partner-category'),
          badge&&el('span',badge,'partner-tile-benefit')),arrow);
      list.append(tile);
    }
    return append(page,(!embedded||!readOnly)&&append(el('div',null,'page-title'),!embedded&&el('h1','Партнёры'),
      !readOnly&&button('+ Добавить',()=>editPartner(),'subtle')),partners.length?list:text('Партнёров пока нет.'));
  }

  function card(partnerId,taskId=null,{readOnly=false}={}) {
    const p=state().partners?.[partnerId];
    if(!p||readOnly&&p.archivedAt)return append(el('div',null,'stack'),button('← К партнёрам',openList,'back subtle'),text('Карточка не найдена. Проверь синхронизацию.'));
    const presentation=presentations.get(p.id),status=displayStatus(p);
    const page=append(el('div',null,'stack-lg partner-page'),
      append(el('div',null,'row between'),button('← К партнёрам',openList,'back subtle'),
        !readOnly&&button('Изменить',()=>editPartner(p.id),'subtle')),
      append(el('header',null,'partner-hero'),cover(p,presentation,true),
        append(el('div',null,'partner-hero-title'),el('span',p.category,'partner-hero-category'),el('h1',p.name))));
    if(presentation?.about)page.append(el('p',presentation.about,'partner-about'));
    const terms=append(el('section',null,'partner-benefits stack'),append(el('div',null,'row between'),el('h2','Для участников THE.TRAIL'),
      !readOnly&&button('+ Условие',()=>editTerm(p),'subtle')));
    if(status)terms.append(text(status));
    for(const term of p.benefits){
      const title=term.condition||term.description||term.service||p.category;
      const discount=term.discountPercent!=null?'−'+amount(term.discountPercent)+'%':'';
      append(terms,append(el('div',null,'partner-term stack'),
        append(el('div',null,'partner-term-heading'),el('strong',title),discount&&el('span',discount,'partner-discount')),
        term.service&&term.service!==title&&text(term.service),
        term.price!=null&&row(el('strong',price(term),'money-amount'),term.priceBasis?.startsWith('Расчёт')&&el('span','Расчёт','chip')),
        !readOnly&&term.priceBasis&&section('Основание цены',p.id+'-'+term.id+'-basis',[text(term.priceBasis)]),
        !readOnly&&confirmation(p,term),
        !readOnly&&button('Изменить условие',()=>editTerm(p,term),'subtle')));
    }
    if(!p.benefits.length&&!status)terms.append(text('Условия пока не указаны.'));
    page.append(terms);
    const links=new Map((presentation?.links||[]).map(([label,url])=>[partnerURL(url),label]));
    const website=partnerURL(p.website);
    if(website&&!links.has(website))links.set(website,'Сайт партнёра');
    if(links.size||presentation?.address)page.append(append(el('section',null,'partner-links stack'),el('h2','Сайт и контакты'),
      presentation?.address&&text(presentation.address),
      ...[...links].filter(([url])=>url).map(([url,label])=>{
        const a=link(label,url),arrow=el('span','↗');arrow.setAttribute('aria-hidden','true');
        a.classList.add('partner-resource');
        return append(a,arrow);
      })));
    if(readOnly)return page;

    const contacts=p.contacts.map((contact,index)=>append(el('div',null,'stack'),contact.name&&el('strong',contact.name),
      contact.email&&contactLink(contact.email,'mailto:',contact.email),contact.phone&&contactLink(contact.phone,'tel:',contact.phone.replace(/[^+\d]/gu,'')),
      contact.sourceDate&&text('Данные · '+dated(contact.sourceDate)),contact.note&&text(contact.note),button('Изменить контакт',()=>editContact(p,index),'subtle')));
    if(p.address?.text)contacts.push(text(p.address.text),p.address.arrivalNotes&&text(p.address.arrivalNotes));
    if(p.storeContacts)contacts.push(!p.address?.text&&text(p.storeContacts.address),contactLink(p.storeContacts.email,'mailto:',p.storeContacts.email),
      ...p.storeContacts.phones.map(phone=>contactLink(phone,'tel:',phone)));
    if(p.website)contacts.push(link('Сайт партнёра',p.website));
    if(!contacts.length)contacts.push(text('Подтверждённые контакты пока не заполнены.'));
    contacts.push(button('+ Контакт',()=>editContact(p),'subtle'));
    page.append(section('Контакты',p.id+'-contacts',contacts.filter(Boolean)));

    const tasks=partnerTasks(state(),p.id),done=partnerTasks(state(),p.id,true);
    const actions=append(el('section',null,'stack'),append(el('div',null,'row between'),el('h2','Задачи'),button('+ Задача',()=>editTask(p.id),'subtle')));
    append(actions,...tasks.map(taskCard));
    const suggestion=p.nextStep?.text;
    if(!tasks.length)actions.append(text('Открытых задач нет.'));
    if(suggestion&&![...tasks,...done].some(task=>task.title===suggestion))append(actions,text(suggestion),
      button('Добавить в ToDo',()=>editTask(p.id,null,suggestion),'subtle'));
    if(done.length)actions.append(section('Выполнено · '+done.length,p.id+'-done',done.map(taskCard)));
    page.append(actions);

    const questions=(p.openQuestions||[]).map(question=>text('• '+question));
    for(const candidate of p.contactCandidates||[])questions.push(append(el('div',null,'panel stack'),
      el('strong','Контакт из открытого справочника'),text(candidate.address),text(candidate.phone),
      text(candidate.note?.split('DIKIDI')[0].trim()),text('Услуги и цены по ссылке записи пока не проверены.'),
      candidate.bookingUrl&&link('Непроверенная ссылка записи',candidate.bookingUrl)));
    if(questions.length)page.append(section('Нужно уточнить',p.id+'-questions',questions));
    const details=[];
    if(p.legalEntity)details.push(text(p.legalEntity));
    if(p.notes)details.push(text(p.notes));
    if(p.currentContext)details.push(text(p.currentContext));
    if(p.historicalServiceDetails){const h=p.historicalServiceDetails;details.push(el('strong','Состав услуги · '+dated(h.date)),
      text('Около '+h.durationMinutesApprox+' минут'),...h.includes.map(value=>text(value)),el('strong','По запросу'),...h.onRequest.map(value=>text(value)),text(h.note));}
    if(p.historicalContext){const h=p.historicalContext;details.push(text([h.project,h.task,dated(h.date)].join(' · ')),text(h.note));}
    details.push(text(p.clubBenefit||'Отдельная выгода и вознаграждение клубу пока не указаны.'));
    page.append(section('Подробности',p.id+'-details',details));
    page.append(section('Источники',p.id+'-sources',p.sources.length?p.sources.map(source=>append(el('div',null,'stack'),
      source.url?link(source.label||source.description||(source.type==='public_link_unreadable'?'Ссылка записи (не проверена)':'Источник'),source.url):
        text(source.type==='owner_statement'?'Подтверждение Сергея':source.type==='email_context'?'Подтверждение встречи':source.description||source.label||'Источник'),
      text(dated(source.date||source.checkedOn)))):[text('Источники пока не добавлены.')]));
    if(taskId)queueMicrotask(()=>{const task=page.querySelector('[id="'+taskId+'"]');task?.scrollIntoView({block:'center'});task?.focus({preventScroll:true});});
    return page;
  }
  return {page,card};
}
