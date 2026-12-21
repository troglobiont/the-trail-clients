import {canonicalTrainingLocation} from './training-venues.js';
import {addDays,id,localDate,validDate} from './model-utils.js';
import {inlineSelect} from './inline-select.js';
import {extraWeekSlots,inspectWeekSlot,releaseWeekBooking,reserveWeekBooking,saveExtraWeekSlot,scheduleMonday,settleWeekBooking,sortScheduleSlots,SCHEDULE_TYPES,
  SCHEDULE_WEEKDAYS,suggestWeeklySlots,validateScheduleSlot,weekBooking,weeklyTemplate,saveWeeklyTemplate} from './schedule-template.js';

export const SCHEDULE_BUILDER_ROUTE='#todo/schedule/build-week';
const SCHEDULE_ROUTE='#todo/schedule';

export function createScheduleTemplateUI({state,isAdmin,el,append,button,row,field,input,text,modal,commit,formatDate,
  navigate,venues,readCalendar,writeCalendar,calendarEntry,coaches,clients,ownerCoachId,eligible,timing,refreshSchedule}) {
  const drafts=new Map();
  let seedInFlight;
  const checkAdmin=()=>{if(!isAdmin())throw Error('Шаблон и расписание меняет суперадмин.');};
  const save=fn=>commit(s=>{checkAdmin();return fn(s);},false);
  const dateFor=(slot,week)=>addDays(week,slot.weekday);

  async function read(from,to) {
    const data=await readCalendar(from,to);
    if (data?.mode!=='live'||!Array.isArray(data.events)) throw Error('Не удалось прочитать Google Календарь.');
    return data.events.map(calendarEntry);
  }
  function prepareTemplate() {
    checkAdmin();
    if (weeklyTemplate(state())) return Promise.resolve();
    return seedInFlight??=(async()=>{
      const through=addDays(localDate(),1), from=addDays(through,-28);
      const source=await read(from,through);
      const slots=suggestWeeklySlots(source);
      if (!slots.length) throw Error('Повторяющиеся слоты за последние четыре недели не найдены.');
      await save(s=>{if (!weeklyTemplate(s)) saveWeeklyTemplate(s,slots,undefined);});
    })().finally(()=>{seedInFlight=null;});
  }

  function page() {
    checkAdmin();
    const monday=scheduleMonday(localDate()), next=addDays(monday,7);
    const weeks=[monday,next,addDays(next,7)];
    let week=next, editingTemplate=false, events=null, request=0, pending=false, seedStatus='', calendarStatus='';
    const list=el('div',null,'stack'), footer=el('div',null,'row between schedule-builder-footer');
    const addCard=button('+ Добавить карточку',()=>editSlot(null,{extra:true}),'subtle');
    const status=text('');status.setAttribute('role','status');
    const heading=el('h1','Собрать неделю');
    const switchView=button('Править шаблон',()=>{editingTemplate=!editingTemplate;draw();},'subtle');
    const range=start=>formatDate(start)+' – '+formatDate(addDays(start,6));
    const picker=inlineSelect(list.ownerDocument,weeks.map(start=>[start,range(start)]),week,'Неделя');
    const controls=append(el('div',null,'row between schedule-builder-controls'),picker.field,
      button('Обновить расписание',()=>loadWeek(),'subtle'));
    const wrapper=append(el('section',null,'stack schedule-builder'),
      row(button('← К расписанию',()=>navigate(SCHEDULE_ROUTE),'back subtle')),
      append(el('div',null,'page-title calendar-heading'),heading,switchView),controls,status,list,footer);

    function setStatus() {
      status.textContent=[seedStatus,!editingTemplate&&calendarStatus].filter(Boolean).join(' ');
      status.hidden=!status.textContent;
    }
    function draft() {
      if (!drafts.has(week)) drafts.set(week,{excluded:new Set(),overrides:new Map(),errors:new Map()});
      return drafts.get(week);
    }
    function slots() {
      const template=weeklyTemplate(state())?.slots??[];
      return editingTemplate?template:sortScheduleSlots([...template,...extraWeekSlots(state(),week)].map(slot=>
        weekBooking(state(),week,slot.id)?.slot??draft().overrides.get(slot.id)??slot));
    }
    function issue(slot) {
      const day=dateFor(slot,week);
      if (timing(day,slot.time,slot.minutes)!=='future')return 'Это время уже прошло или недоступно.';
      if (slot.kind==='group'&&!coaches().some(([id])=>id===slot.coachId))return 'Выбери доступного тренера.';
      if (slot.kind!=='group'&&!eligible(slot.clientId,slot.kind,day))return 'На эту дату у клиента нет действующего тарифа.';
      return '';
    }
    function slotState(slot) {
      const booking=weekBooking(state(),week,slot.id);
      const {existing,conflict}=inspectWeekSlot(slot,dateFor(slot,week),events??[]);
      return {booking,existing:booking?.eventId||(!booking&&existing?.id),issue:
        issue(slot)||(conflict&&!existing?'В календаре есть пересечение.':'')};
    }
    function slotTitle(slot) {
      if(slot.kind==='group')return slot.location;
      return state().clients[slot.clientId]?.name??'Клиент недоступен';
    }
    const coachName=coachId=>coaches().find(([id])=>id===coachId)?.[1];
    function slotDetail(slot) {
      return slot.kind==='group'?coachName(slot.coachId)??'Тренер недоступен':canonicalTrainingLocation(slot.location);
    }
    function slotRow(slot,extra) {
      const current=editingTemplate?{}:slotState(slot);
      const check=!editingTemplate&&!current.existing&&input('checkbox');
      if(check){
        check.checked=!draft().excluded.has(slot.id)&&(!current.issue||Boolean(current.booking));
        check.disabled=pending||Boolean(current.issue&&!current.booking);
        check.setAttribute('aria-label',slot.time+' '+slotTitle(slot));
        check.addEventListener('change',()=>{
          if(check.checked)draft().excluded.delete(slot.id);else draft().excluded.add(slot.id);
          updateFooter();
        });
      }
      const content=append(el('span',null,'schedule-slot-copy'),
        el('strong',slot.time+' · '+slotTitle(slot)),
        text(SCHEDULE_TYPES[slot.kind]+' · '+slotDetail(slot)+' · '+slot.minutes+' мин'+(extra?' · Разовая':'')));
      const selectSlot=append(el(check?'label':'div',null,'schedule-slot-choice'),check,content);
      const feedback=!editingTemplate&&(draft().errors.get(slot.id)||current.issue);
      const contextual=append(el('div',null,'schedule-slot-main'),selectSlot,
        (current.existing||current.booking||feedback)&&text(current.existing?'Уже в расписании':feedback||'Ожидает подтверждения Google Календаря'));
      const action=current.existing?button('Открыть',()=>navigate(SCHEDULE_ROUTE+'/'+encodeURIComponent(current.existing)),'subtle'):
        !current.booking&&button('Изменить',()=>editSlot(slot,{extra}),'subtle');
      if(action)action.disabled=pending;
      return append(el('div',null,'panel schedule-slot'),contextual,action);
    }
    function chosen() {
      return slots().filter(slot=>{
        const current=slotState(slot);
        return !draft().excluded.has(slot.id)&&!current.existing&&(!current.issue||current.booking);
      });
    }
    function updateFooter() {
      footer.hidden=editingTemplate;
      if (editingTemplate) return;
      const taking=chosen();
      const apply=button('Применить',()=>publish(taking),'primary');
      apply.disabled=pending||taking.length===0||events===null;
      addCard.disabled=pending;
      footer.replaceChildren(el('strong','К добавлению · '+taking.length),row(addCard,apply));
    }
    function draw() {
      if (!wrapper.isConnected) return;
      heading.textContent=editingTemplate?'Шаблон недели':'Собрать неделю';
      switchView.textContent=editingTemplate?'К сборке недели':'Править шаблон';
      switchView.disabled=pending;
      controls.hidden=editingTemplate;
      controls.querySelectorAll('button,input').forEach(control=>{control.disabled=pending;});
      setStatus();
      const source=weeklyTemplate(state()), entries=slots(), content=[];
      const extraIds=new Set(editingTemplate?[]:extraWeekSlots(state(),week).map(slot=>slot.id));
      if (editingTemplate) content.push(row(button('+ Добавить слот',()=>editSlot(null),'primary')));
      if (!source&&seedStatus&&!seedInFlight) content.push(button('Подобрать из расписания',seed,'subtle'));
      if (!entries.length&&source) content.push(text('В шаблоне пока нет слотов.'));
      for (const [index,label] of SCHEDULE_WEEKDAYS.entries()) {
        const items=entries.filter(slot=>slot.weekday===index);
        if (items.length) content.push(append(el('section',null,'stack calendar-day-entries'),
          el('h2',label+(editingTemplate?'':' · '+formatDate(addDays(week,index))),'calendar-day'),
          ...items.map(slot=>slotRow(slot,extraIds.has(slot.id)))));
      }
      list.replaceChildren(...content);
      updateFooter();
    }

    function editSlot(slot,{extra=false}={}) {
      checkAdmin();
      const inTemplate=editingTemplate, revision=weeklyTemplate(state())?.revision;
      const title=inTemplate?(slot?'Изменить слот шаблона':'Добавить слот в шаблон'):
        slot?'Изменить на эту неделю':'Добавить карточку на эту неделю';
      modal(title,(form,enable)=>{
        const doc=form.ownerDocument;
        const kind=inlineSelect(doc,Object.entries(SCHEDULE_TYPES),slot?.kind??'group','Вид тренировки');
        const weekday=inlineSelect(doc,SCHEDULE_WEEKDAYS.map((label,index)=>[String(index),label]),String(slot?.weekday??0),'День недели');
        const start=input('time',slot?.time??'09:00'), duration=input('number',String(slot?.minutes??60));
        start.required=true;duration.min=15;duration.max=180;
        const dependent=el('div',null,'stack');
        let picker, person;
        function updatePerson(previous) {
          const group=kind.value==='group', day=addDays(week,Number(weekday.value));
          const entries=group?coaches():clients().filter(client=>inTemplate||eligible(client.id,kind.value,day))
            .map(client=>[client.id,client.name]);
          person=inlineSelect(doc,[['',group?'Выбери тренера':'Выбери клиента'],...entries],previous,group?'Тренер':'Клиент',
            group?{}:{search:'Имя или фамилия'});
          dependent.replaceChildren(person.field,picker.element);
          person.element.addEventListener('change',validate);
          validate();
        }
        function updateKind() {
          const group=kind.value==='group', sameKind=slot?.kind===kind.value;
          picker=venues.picker({kind:group?'outside':kind.value,initial:sameKind?slot.location:'',
            personal:!group,required:group,onChange:validate});
          updatePerson(group?slot?.coachId:slot?.clientId);
        }
        function values(location) {
          const group=kind.value==='group';
          return {id:slot?.id??id('slot'),kind:kind.value,weekday:Number(weekday.value),time:start.value,
            minutes:Number(duration.value),location:location||SCHEDULE_TYPES[kind.value],
            coachId:group?person.value:ownerCoachId,...(group?{}:{clientId:person.value})};
        }
        function validate() {
          try {
            const value=values(picker.read().location);
            validateScheduleSlot(value);
            enable(inTemplate||!issue(value));
          } catch {enable(false);}
        }
        kind.element.addEventListener('change',updateKind);
        weekday.element.addEventListener('change',()=>updatePerson(person.value));
        start.addEventListener('input',validate);duration.addEventListener('input',validate);
        append(form,kind.field,weekday.field,field('Время Белграда',start),field('Длительность, мин',duration),dependent,
          inTemplate&&slot&&button('Убрать из шаблона',()=>removeSlot(slot,revision),'subtle'));
        updateKind();
        return async()=>{
          checkAdmin();
          const value=values(await picker.confirm());
          validateScheduleSlot(value);
          if(inTemplate) {
            await save(s=>{
              const current=weeklyTemplate(s)?.slots??[];
              const revised=slot?current.map(item=>item.id===slot.id?value:item):[...current,value];
              saveWeeklyTemplate(s,revised,revision);
            });
          } else {
            const error=issue(value);
            if(error)throw Error(error);
            if(extra)await save(s=>saveExtraWeekSlot(s,week,value));
            else draft().overrides.set(value.id,value);
            draft().errors.delete(value.id);
          }
        };
      },{onSaved:draw,cancelLabel:'Назад',saveLabel:slot||inTemplate?'Сохранить':'Добавить в подборку'});
    }
    function removeSlot(slot,revision) {
      modal('Убрать слот из шаблона',form=>{
        form.append(text(slot.time+' · '+slotTitle(slot)));
        return ()=>save(s=>saveWeeklyTemplate(s,(weeklyTemplate(s)?.slots??[]).filter(item=>item.id!==slot.id),revision));
      },{saveLabel:'Убрать',onSaved:draw,cancelLabel:'Назад'});
    }
    async function seed() {
      seedStatus='Подбираю обычные слоты из календаря…';draw();
      try {
        await prepareTemplate();
        seedStatus='Начальный шаблон собран из слотов, которые повторялись за последние четыре недели.';
      } catch(error) {seedStatus=error.message;}
      draw();
    }
    async function loadWeek() {
      const generation=++request, from=week;
      events=null;calendarStatus='Проверяю неделю в календаре…';draw();
      try {
        const found=await read(from,addDays(from,7));
        if(generation!==request)return;
        events=found;calendarStatus='';
      } catch(error) {
        if(generation!==request)return;
        calendarStatus=error.message;
      }
      draw();
    }
    picker.element.addEventListener('change',()=>{if(validDate(picker.value)){week=picker.value;void loadWeek();}});

    async function publish(selection) {
      checkAdmin();
      const from=week, errors=draft().errors;
      let created=0, found=0, failed=0;
      pending=true;draw();
      try {
        await loadWeek();
        if (!events) throw Error(calendarStatus);
        for (const requested of selection) {
          if (!wrapper.isConnected) break;
          checkAdmin();
          const booking=weekBooking(state(),from,requested.id);
          if (booking?.eventId) {found++;continue;}
          const slot=booking?.slot??requested;
          const day=dateFor(slot,from);
          const {existing,conflict}=inspectWeekSlot(slot,day,events);
          calendarStatus='Создаю тренировки · '+(created+found+failed+1)+' / '+selection.length;setStatus();
          try {
            if(existing) {
              await save(s=>{
                reserveWeekBooking(s,from,slot);
                settleWeekBooking(s,from,slot,existing.id);
              });
              found++;errors.delete(slot.id);continue;
            }
            const error=issue(slot);
            if(error||conflict)throw Error(error||'В календаре есть пересечение. Измени выбранный слот.');
            const held=await save(s=>reserveWeekBooking(s,from,slot));
            if (held.eventId) {found++;continue;}
            if (held.slot.time!==slot.time||held.slot.weekday!==slot.weekday||held.slot.location!==slot.location||
                held.slot.kind!==slot.kind||held.slot.clientId!==slot.clientId||held.slot.coachId!==slot.coachId||
                held.slot.minutes!==slot.minutes) throw Error('Выбранный слот обновился. Повтори применение.');
            const payload={bookingId:held.id,day,time:slot.time,minutes:slot.minutes,location:canonicalTrainingLocation(slot.location)};
            const group=slot.kind==='group';
            let result;
            try {
              result=await writeCalendar(group?{...payload,action:'book-group',coachName:coachName(slot.coachId)}:
                {...payload,action:'book-personal',kind:slot.kind,clientId:slot.clientId,clientName:state().clients[slot.clientId].name});
            } catch(error) {
              if(!booking&&[400,401,403,409].includes(error.status))
                await save(s=>releaseWeekBooking(s,from,slot.id));
              throw error;
            }
            if(!result?.event?.id||!['created','existing'].includes(result.status)) throw Error('Google Календарь ещё не подтвердил запись.');
            events.push(calendarEntry(result.event));
            await save(s=>settleWeekBooking(s,from,slot,result.event.id));
            if(result.status==='created')created++;else found++;
            errors.delete(slot.id);
          } catch(error) {failed++;errors.set(slot.id,error.message);}
        }
        calendarStatus=[created&&'Добавлено в Google Календарь: '+created,found&&'Уже в расписании: '+found,
          failed&&'Нужно проверить: '+failed].filter(Boolean).join(' · ');
      } finally {
        pending=false;refreshSchedule();draw();
      }
    }

    queueMicrotask(()=>{
      if(!wrapper.isConnected)return;
      draw();
      void loadWeek();
      if(!weeklyTemplate(state()))void seed();
    });
    return wrapper;
  }
  return {page};
}
