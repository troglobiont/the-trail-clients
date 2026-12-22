import {addDays,localDate,TIMEZONE} from './model-utils.js';
import {normalizeSearch} from './core.js';
import {athleteScheduleKinds} from './calendar-ui.js';
import {mapsAnchor} from './training-venues-ui.js';
import {googleMapsLink} from './training-venues.js';
import {exerciseGuidePanel} from './exercise-guides.js';
import {builderChart} from './training-builder-chart.js';
import {
  ASSIGNMENT_MAX_BYTES,compareTrainingSessions,parseTrainingAssignment,trainingAssignmentFor,isHiddenTrainingSession,visibleTrainingAssignment
} from './training-assignment.js';

const dayFormat=new Intl.DateTimeFormat('ru-RU',{timeZone:TIMEZONE,weekday:'short'});
const dateFormat=new Intl.DateTimeFormat('ru-RU',{timeZone:TIMEZONE,weekday:'long',day:'numeric',month:'long'});
const dateObject=day=>new Date(day+'T12:00:00Z');
export const athleteWeekStart=day=>addDays(day,-((dateObject(day).getUTCDay()+6)%7));

export function athletePlanSessions(state,clientId,sessions,groupWeek){
  const groupTitle=title=>normalizeSearch(title.replace(/\s*\(easy mode\)\s*$/iu,''));
  const groupSessions=groupWeek?.sessions||[];
  const matches=session=>{
    const sameDay=groupSessions.filter(item=>item.day===session.day);
    return sameDay.some(item=>normalizeSearch(item.title)===normalizeSearch(session.title))
      ||sameDay.filter(item=>groupTitle(item.title)===groupTitle(session.title)).length===1;
  };
  return sessions.map(session=>session.kind==='external'?(['note','event'].includes(session.trainingPeaks?.cardType)?session:{...session,subtitle:'Внешняя нагрузка'}):
    !session.kind&&matches(session)
    && athleteScheduleKinds(state,clientId,session.day).includes('group')?{...session,kind:'group'}:session);
}

export function combineAthleteWeek(assignments,meetings){
  const linked=new Map();
  for(const item of assignments){
    if(!item.calendarEventId)continue;
    const key=item.calendarEventId;
    linked.set(key,[...(linked.get(key)||[]),item]);
  }
  const consumed=new Set();
  const scheduled=meetings.map(meeting=>{
    const candidates=linked.get(meeting.calendarEventId);
    const assignment=candidates?.length===1&&candidates[0];
    if(!assignment||assignment.day!==meeting.day)return meeting;
    consumed.add(assignment.id);
    return {...meeting,title:assignment.title,description:assignment.description,assignedWorkoutId:assignment.id,
      ...(assignment.exerciseGuides&&{exerciseGuides:assignment.exerciseGuides}),...(assignment.trainingPeaks&&{trainingPeaks:assignment.trainingPeaks})};
  });
  return [...assignments.filter(item=>!consumed.has(item.id)),...scheduled].sort((left,right)=>
    compareTrainingSessions(left,right)||Number(!left.start)-Number(!right.start)||
    (left.start&&right.start?Date.parse(left.start)-Date.parse(right.start):0));
}

export const availableGroupMeeting=item=>item.kind==='group'&&Boolean(item.calendarEventId&&item.start)&&!item.assignedWorkoutId;

export function athleteGroupSchedule(meetings){
  return meetings.filter(item=>item.kind==='group'&&item.calendarEventId&&item.start)
    .sort((a,b)=>Date.parse(a.start)-Date.parse(b.start))
    .map(({day,time,location,mapUrl,cancelled})=>{
      const link=googleMapsLink(mapUrl);
      return {day,time,location,cancelled:Boolean(cancelled),...(link&&{mapUrl:link})};
    });
}

const comparableText=value=>String(value||'').trim().replace(/\s+/gu,' ');
export function canTrainWithGroup(item,groupWeek,meetings){
  return item.kind==='group'&&!item.start&&Boolean(comparableText(item.description))&&
    meetings.some(meeting=>meeting.day===item.day&&!meeting.cancelled)&&
    (groupWeek?.sessions||[]).some(protocol=>protocol.day===item.day&&
      normalizeSearch(protocol.title)===normalizeSearch(item.title)&&
      comparableText(protocol.main)===comparableText(item.description)&&
      (!protocol.duration||!item.trainingPeaks?.duration||protocol.duration===item.trainingPeaks.duration));
}

export function athleteWorkoutType(item,canJoinGroup=false){
  if(item.kind==='weekly-report')return {kind:'weekly-report',label:'Отчёт'};
  if(item.trainingPeaks?.cardType==='event')return {kind:'race',label:'Старт'};
  if(item.trainingPeaks?.cardType==='note')return {kind:'note',label:/^(цель недели|weekly goal)/iu.test(item.title)?'Цель':'Заметка'};
  if(item.kind==='external')return {kind:'external',label:'Нагрузка'};
  if(item.start)return {kind:item.kind||'meeting',label:'Встреча'};
  return canJoinGroup?{kind:'group',label:'С группой'}:{kind:'workout',label:'Тренировка'};
}

const SPORT_LABELS={Run:'Бег',Bike:'Велосипед',Swim:'Плавание',Strength:'Силовая',Walk:'Ходьба',Other:'Другая нагрузка',Rowing:'Гребля',Hike:'Поход',Custom:''};
const METRIC_LABELS={Duration:'Длительность',Distance:'Дистанция','Average Pace':'Средний темп','Average Speed':'Средняя скорость',Calories:'Калории',
  'Elevation Gain':'Набор высоты','Elevation Loss':'Потеря высоты',TSS:'Нагрузка (TSS)',IF:'Интенсивность (IF)',Work:'Работа',
  'Average Heart Rate':'Средний пульс','Average Power':'Средняя мощность',Goals:'Цели',Event:'Событие'};
const METRIC_UNITS={km:'км',mi:'мили',m:'м','min/km':'мин/км','min/mi':'мин/милю','km/h':'км/ч',bpm:'уд/мин',W:'Вт',kcal:'ккал',kJ:'кДж'};
const isDuration=metric=>/^(Duration|Длительность)$/iu.test(metric.name);
function durationText(value){
  if(!/^\d+:\d{2}:\d{2}$/u.test(value||''))return value;
  const [hours,minutes,seconds]=value.split(':').map(Number);
  return [hours&&hours+' ч',minutes&&minutes+' мин',seconds&&seconds+' сек'].filter(Boolean).join(' ')||'0 мин';
}
export function trainingPlanDisplay(source){
  const duration=source.duration||source.planned.find(isDuration)?.value;
  const rows=[...source.planned.filter(metric=>!isDuration(metric)||durationText(metric.value)!==durationText(duration)),...source.details.map(entry=>({...entry,unit:''}))];
  const sport=source.cardType==='workout'?(SPORT_LABELS[source.sport]??source.sport):'';
  return {summary:[sport,durationText(duration),source.startTime].filter(Boolean).join(' · '),
    rows:rows.filter(metric=>metric.value.trim()).map(({name,value,unit})=>({name:METRIC_LABELS[name]||name,value,
      unit:unit===name?'':METRIC_UNITS[unit]||unit}))};
}

export function createTrainingCalendarUI({state,el,append,text,button,row,section,formatDate,navigate,message,readWeek,publishWeek,importWeeks,readAthleteMeetings,readGroupWeek,readPortalResults}){
  const range=week=>formatDate(week.weekStart)+' — '+formatDate(addDays(week.weekStart,6))+' · '+week.weekStart.slice(0,4);

  function sourcePanel(item){
    const source=item.trainingPeaks;
    if(!source)return null;
    const links=entries=>entries.map(({label,url})=>{
      if(!/^https?:\/\//iu.test(url))return text([label,url].filter(Boolean).join(' · '));
      const link=el('a',label||url,'inline-link');link.href=url;link.target='_blank';link.rel='noopener noreferrer';return link;
    });
    const display=trainingPlanDisplay(source);
    const valueRows=display.rows.map(({name,value,unit})=>text([name,[value,unit].filter(Boolean).join(' ')].filter(Boolean).join(' · ')));
    const steps=source.builder.map(step=>append(el('li'),el('strong',step.name),
      text([step.prescription,step.zone].filter(Boolean).join(' · ')),step.details&&text(step.details)));
    return append(el('div',null,'stack'),source.visibility==='hidden'&&text('Скрыта в TrainingPeaks · видна тренеру','warning-text small'),
      display.summary&&text(display.summary),
      ...links(source.descriptionLinks),source.preActivityComments&&append(el('div',null,'stack'),el('strong','Комментарий до тренировки'),el('p',source.preActivityComments,'training-calendar-description'),...links(source.commentLinks)),
      ...(!source.preActivityComments?links(source.commentLinks):[]),
      steps.length&&append(el('details',null,'fold'),el('summary','Builder · '+steps.length+' шагов'),append(el('ol'),...steps)),
      valueRows.length&&append(el('details',null,'fold'),el('summary',source.cardType==='workout'?'Показатели тренировки':'Сведения'),append(el('div',null,'stack'),...valueRows)));
  }
  function weekPanel(week,{preferredId,preferredDay,weekList,individualDots=false,athletePlan=false,onSelect,onGroupDay,canJoinGroup,describe=session=>session.description,emptyDay=()=> 'Тренировка не назначена'}={}){
    const today=localDate();
    const dates=Array.from({length:7},(_,index)=>addDays(week.weekStart,index));
    const dayBar=el('div',null,'training-calendar-days');
    dayBar.setAttribute('role','group');
    dayBar.setAttribute('aria-label','Дни недели');
    const list=el('div',null,'stack training-calendar-list');
    const detail=el('article',null,'panel stack training-calendar-detail');
    detail.setAttribute('aria-live','polite');
    detail.setAttribute('aria-label','Детали тренировки');
    const selected=week.sessions.find(session=>session.id===preferredId);
    const dayControls=[],sessionControls=[];

    function show(day,session){
      onSelect?.(day,session?.id);
      for(const [date,control] of dayControls)control.setAttribute('aria-pressed',String(date===day));
      for(const [item,control] of sessionControls)control.setAttribute('aria-pressed',String(item===session));
      const workouts=weekList?week.sessions.filter(item=>item.day===day):session?[session]:[];
      const sections=workouts.map(item=>{
        const description=describe(item);
        const type=athletePlan?athleteWorkoutType(item,canJoinGroup?.(item)):null;
        return append(el('section',null,'stack training-calendar-workout'),el('h2',item.title),
          athletePlan&&text(item.assignedWorkoutId||item.start?'Назначенная встреча': ['race','note','weekly-report','external'].includes(type.kind)?type.label:'Личный план'),
          item.subtitle&&text(item.subtitle),item.cancelled&&text('Встреча отменена','warning-text small'),mapsAnchor(el,item.mapUrl),
          item.trainingPeaks?.builder?.length&&builderChart({el,append,text,button},item.trainingPeaks.builder),
          description&&el('p',description,'training-calendar-description'),sourcePanel(item),
          athletePlan&&item.kind==='weekly-report'&&button('Отчёт за неделю',()=>navigate('#todo/weekly-report/'+athleteWeekStart(item.day)),'subtle'),
          exerciseGuidePanel({el,append,button,text},item.exerciseGuides),
          item.portalResult&&append(el('section',null,'stack'),el('strong','Отметка спортсмена'),
            text({completed:'Выполнено',partial:'Выполнено частично',skipped:'Пропущено'}[item.portalResult.status]),
            item.portalResult.comment&&text(item.portalResult.comment,'training-calendar-description')),
          onGroupDay&&canJoinGroup?.(item)&&button('Можно выполнить с группой ›',()=>onGroupDay(day),'subtle athlete-group-link'));
      });
      detail.replaceChildren(
        text(dateFormat.format(dateObject(day))+(day===today?' · Сегодня':'')),
        ...(sections.length?sections:[el('h2',emptyDay(day))])
      );
      return sections[workouts.indexOf(session)]||detail;
    }

    for(const day of dates){
      const workouts=week.sessions.filter(session=>session.day===day),first=workouts[0];
      const dots=el('span',null,'training-calendar-dots');
      dots.setAttribute('aria-hidden','true');
      for(const workout of individualDots?workouts:workouts.slice(0,1)){
        const dot=el('span',null,'training-calendar-dot');
        const type=athletePlan?athleteWorkoutType(workout,canJoinGroup?.(workout)).kind:workout.kind;
        if(type)dot.dataset.kind=type;
        dots.append(dot);
      }
      const control=append(button('',()=>show(day,first),'training-calendar-date'),
        el('span',dayFormat.format(dateObject(day))),el('strong',String(Number(day.slice(-2)))),dots);
      control.setAttribute('aria-label',dateFormat.format(dateObject(day))+(day===today?', сегодня':'')+(workouts.length?(athletePlan?', назначений: ':', тренировок: ')+workouts.length:''));
      if(day===today)control.setAttribute('aria-current','date');
      dayControls.push([day,control]);
      dayBar.append(control);
    }
    for(const session of week.sessions){
      const type=athletePlan?athleteWorkoutType(session,canJoinGroup?.(session)):null;
      const control=append(button('',()=>{
        const selectedWorkout=show(session.day,session);
        if(weekList)selectedWorkout.scrollIntoView({block:'start'});
      },'training-calendar-session'),
        athletePlan?append(el('span',null,'training-calendar-list-date'),text(formatDate(session.day)),
          text(type.label,'small training-calendar-type')):text(formatDate(session.day)),el('strong',session.title),
        el('span','›','training-calendar-chevron'));
      if(isHiddenTrainingSession(session)){control.setAttribute('aria-label',session.title+' · скрыта от спортсмена');control.dataset.hiddenTraining='true';}
      if(individualDots){
        control.classList.add('training-calendar-session-marked');
        if(type||session.kind)control.dataset.kind=type?.kind||session.kind;
      }
      control.dataset.workoutId=session.id;
      control.lastChild.setAttribute('aria-hidden','true');
      sessionControls.push([session,control]);
      list.append(control);
    }
    if(!week.sessions.length)list.append(text('На эту неделю нет тренировок.'));
    const initialDay=selected?.day||preferredDay||(dates.includes(today)?today:week.sessions[0]?.day||week.weekStart);
    show(initialDay,selected||week.sessions.find(session=>session.day===initialDay));
    return append(el('div',null,'stack'),dayBar,weekList?detail:append(el('div',null,'training-calendar-layout'),list,detail),
      weekList&&weekList(list));
  }

  function checkedPublication(remote,client){
    if(!remote?.published)return null;
    const week=parseTrainingAssignment(JSON.stringify(remote.published));
    if(week.athleteId!==client.athlete?.trainingPeaksId)throw Error('Привязка облачной недели изменилась.');
    return week;
  }

  function savedWeek(client,start){
    const week=trainingAssignmentFor(state(),client,start);
    return week?.weekStart===start?week:null;
  }

  async function readAthleteWeek(client,start){
    const dates=Array.from({length:7},(_,i)=>addDays(start,i));
    const connected=Boolean(client.athlete?.trainingPeaksId);
    const hasGroupPlan=dates.some(day=>athleteScheduleKinds(state(),client.id,day).includes('group'));
    const [published,meetings,protocol]=await Promise.allSettled([
      connected?readWeek(client.id,false,start).then(value=>checkedPublication(value,client)):null,
      readAthleteMeetings(client.id,start),hasGroupPlan?readGroupWeek(start):null
    ]);
    const local=savedWeek(client,start);
    const remote=published.value?.weekStart===start?published.value:null;
    const plan=visibleTrainingAssignment(remote&&(!local||remote.checkedAt>=local.checkedAt)?remote:local);
    const group=protocol.value?.weekStart===start?protocol.value:null;
    const sessions=athletePlanSessions(state(),client.id,plan?.sessions||[],group);
    const events=meetings.value?.sessions||[];
    return {sessions:combineAthleteWeek(sessions,events),groupMeetings:athleteGroupSchedule(events),hasPlan:Boolean(plan),groupWeek:group,
      planUnavailable:published.status==='rejected',meetingsUnavailable:meetings.status==='rejected',
      savedMeetings:meetings.value?.saved};
  }

  function athleteCalendar(client,selectedDay,initialTab='plan'){
    const today=localDate(),currentWeek=athleteWeekStart(selectedDay||today);
    let weekStart=currentWeek,preferredDay=selectedDay,preferredId,requestNumber=0;
    let activeTab=initialTab==='group'?'group':'plan',week=null,loading=false,groupDay=selectedDay;
    const notices=el('div',null,'stack athlete-calendar-notices'),content=el('div',null,'stack');
    notices.setAttribute('aria-live','polite');
    const weekLabel=text(range({weekStart}));
    weekLabel.setAttribute('aria-live','polite');
    const previous=button('‹',()=>openWeek(addDays(weekStart,-7)),'subtle');
    previous.setAttribute('aria-label','Предыдущая неделя');
    const next=button('›',()=>openWeek(addDays(weekStart,7)),'subtle');
    next.setAttribute('aria-label','Следующая неделя');
    const planTab=button('Мой план',()=>selectTab('plan'));
    const groupTab=button('Расписание группы',()=>selectTab('group'));
    const tabs=append(el('div',null,'athlete-calendar-tabs segmented'),planTab,groupTab);
    tabs.setAttribute('role','group');tabs.setAttribute('aria-label','Раздел календаря');
    const page=append(el('div',null,'stack-lg'),append(el('header',null,'stack'),el('h1','Календарь'),tabs,
      append(el('div',null,'training-calendar-week-nav'),previous,weekLabel,next)),content,notices);

    function selectTab(tab,day){
      activeTab=tab;
      if(day)groupDay=day;
      draw();
      if(tab==='group'&&day)content.querySelector('[data-group-day="'+day+'"]')?.scrollIntoView({block:'nearest'});
    }

    function groupSchedule(meetings){
      const days=[...new Set(meetings.map(item=>item.day))];
      return append(el('div',null,'stack'),...days.map(day=>{
        const card=append(el('section',null,'panel stack athlete-group-day'),el('h2',dateFormat.format(dateObject(day))));
        card.dataset.groupDay=day;
        if(day===groupDay)card.dataset.selected='true';
        for(const item of meetings.filter(item=>item.day===day)){
          const mapUrl=item.mapUrl||(item.location&&'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(item.location+', Белград'));
          const map=mapsAnchor(el,mapUrl,'🗺️');
          if(map){map.classList.add('athlete-group-map');map.title=item.mapUrl?'Открыть в Google Maps':'Найти место в Google Maps';map.setAttribute('aria-label',map.title+' · '+item.location);}
          card.append(append(el('div',null,'athlete-group-meeting'),el('strong',item.time||''),
            el('span',item.location||'Место уточняется'),map||el('span'),item.cancelled&&text('Отменена','warning-text small')));
        }
        return card;
      }),!days.length&&!loading&&!week?.meetingsUnavailable&&text('На эту неделю нет групповых встреч.'));
    }

    function draw(){
      planTab.setAttribute('aria-pressed',String(activeTab==='plan'));
      groupTab.setAttribute('aria-pressed',String(activeTab==='group'));
      const meetings=week?.groupMeetings||[];
      if(activeTab==='group')content.replaceChildren(groupSchedule(meetings));
      else if(week)content.replaceChildren(weekPanel({weekStart,sessions:week.sessions.filter(item=>!availableGroupMeeting(item))},{
        preferredId,preferredDay,individualDots:true,athletePlan:true,
        weekList:list=>section('Тренировки недели','athlete-week-list-'+client.id,[list]),
        emptyDay:()=> 'На этот день нет личных заданий и назначенных встреч',
        onSelect:(day,id)=>{preferredDay=day;preferredId=id;},
        onGroupDay:day=>selectTab('group',day),canJoinGroup:item=>canTrainWithGroup(item,week.groupWeek,meetings)}));
      else content.replaceChildren();
      notices.replaceChildren();
      if(loading){notices.append(text(activeTab==='group'?'Загружаю расписание…':'Загружаю тренировки недели…'));return;}
      if(!week)return;
      const failed=activeTab==='group'?week.meetingsUnavailable:week.planUnavailable||week.meetingsUnavailable;
      append(notices,activeTab==='plan'&&(week.planUnavailable?text('Не удалось обновить план недели.','warning-text small'):
        !week.hasPlan&&client.athlete?.trainingPeaksId&&text('План на эту неделю пока не опубликован.')),
        week.meetingsUnavailable?text('Не удалось обновить встречи.','warning-text small'):
          week.savedMeetings&&text('Встречи показаны из сохранённого расписания.'),
        failed&&row(button('Повторить',refresh,'subtle')));
    }

    async function refresh(){
      const requestedWeek=weekStart,request=++requestNumber;
      loading=true;draw();
      const result=await readAthleteWeek(client,requestedWeek);
      if(request!==requestNumber||!page.isConnected)return;
      week=result;loading=false;draw();
    }

    function openWeek(start,day){
      weekStart=start;
      weekLabel.textContent=range({weekStart});
      const plan=savedWeek(client,start);
      preferredDay=day;preferredId=null;groupDay=day;
      week=plan?{sessions:athletePlanSessions(state(),client.id,visibleTrainingAssignment(plan).sessions),groupMeetings:[],hasPlan:true}:null;
      void refresh();
    }

    openWeek(currentWeek,selectedDay);
    return page;
  }

  function importPanel(client,onPublished){
    const picker=el('input');
    picker.type='file';picker.accept='.json,application/json';picker.multiple=!client;picker.hidden=true;
    const control=button('Импортировать и опубликовать',()=>picker.click(),'subtle');
    const status=el('div',null,'stack');
    status.setAttribute('aria-live','polite');
    const reasons={unmatched:'Нет активной карточки с таким TrainingPeaks ID',ambiguous:'TrainingPeaks ID указан в нескольких карточках',
      stale:'В приложении уже есть более свежая редакция',protected:'Для этой недели сохранён закрытый тренерский предпросмотр',
      invalid:'Сервер отклонил формат недели'};
    picker.addEventListener('change',async()=>{
      const files=[...picker.files];
      if(!files.length)return;
      control.disabled=true;
      status.replaceChildren(text('Загружаю планы в календари…'));
      const pending=[],errors=[],seen=new Set();
      let published=0,unchanged=0,lastWeek;
      try{
        for(const file of files){
          try{
            if(file.size>ASSIGNMENT_MAX_BYTES)throw Error('Файл недели превышает 128 КБ');
            const week=parseTrainingAssignment(await file.text());
            if(client&&client.athlete?.trainingPeaksId!==week.athleteId)throw Error('Файл относится к другому спортсмену');
            const key=week.athleteId+'/'+week.weekStart;
            if(seen.has(key))throw Error('Этот спортсмен и неделя уже есть в выбранных файлах');
            seen.add(key);
            pending.push({file,week});
          }catch(error){errors.push(file.name+' · '+error.message);}
        }
        for(let offset=0;offset<pending.length;offset+=12){
          const batch=pending.slice(offset,offset+12);
          try{
            const result=await importWeeks(batch.map(({week})=>week));
            if(!Array.isArray(result)||result.length!==batch.length)throw Error('Сервер не подтвердил результат загрузки');
            for(const [index,item] of result.entries()){
              const {file,week}=batch[index];
              if(item==='published'){published++;lastWeek=week.weekStart;}
              else if(item==='unchanged'){unchanged++;lastWeek=week.weekStart;}
              else errors.push(file.name+' · '+(reasons[item]||'Сервер не подтвердил публикацию'));
            }
          }catch(error){for(const {file} of batch)errors.push(file.name+' · '+error.message);}
        }
        status.replaceChildren(text('Опубликовано: '+published+' · Уже в календарях: '+unchanged+' · Пропущено: '+errors.length),
          ...errors.map(error=>text(error,'warning-text small')));
        if(lastWeek)await onPublished?.(lastWeek);
      }finally{picker.value='';control.disabled=false;}
    });
    return append(el('div',null,'stack'),text(client?'Выбранный файл сразу появится в календаре спортсмена.'
      :'Выбери файлы личных недель. Приложение найдёт спортсменов по TrainingPeaks ID и сразу опубликует планы.'),picker,control,status);
  }

  function page(client,{calendar=false,canImport=false,canPreview=canImport,back,selectedDay,selectedTab,preferredId}={}){
    if(calendar)return athleteCalendar(client,selectedDay,selectedTab);
    const saved=trainingAssignmentFor(state(),client);
    const local=canPreview?saved:visibleTrainingAssignment(saved);
    const heading=text('');
    const publication=el('div',null,'stack');
    publication.setAttribute('aria-live','polite');
    const content=el('div',null,'stack');
    let request=0;
    const out=append(el('div',null,'stack-lg'),
      back&&row(button('← К профилю',()=>navigate(back),'subtle')),
      append(el('header',null,'stack'),el('h1','Детали тренировок'),heading),
      publication,content,canImport&&importPanel(client,refresh));
    function showWeek(week,loading=false){
      heading.textContent=[client?.name,week&&range(week)].filter(Boolean).join(' · ');
      content.replaceChildren(week?weekPanel(week,{preferredId}):text(loading
        ?'Проверяю облачную неделю…':'Личная тренировочная неделя пока не опубликована.'));
    }
    async function refresh(weekStart){
      const current=++request;
      try{
        const remote=await readWeek(client.id,canPreview,weekStart);
        if(!out.isConnected||current!==request)return;
        const published=checkedPublication(remote,client);
        const preview=canPreview&&checkedPublication({published:remote?.coachPreview},client);
        const selected=preview||(published&&(weekStart||!local||published.weekStart>=local.weekStart)?published:local);
        showWeek(selected);
        publication.replaceChildren();
        if(preview)publication.append(text('Предпросмотр тренера · содержит скрытые карточки'));
        if(selected&&canPreview&&readPortalResults)void loadResults(selected,current);
        const ready=canImport&&remote?.prepared;
        if(!ready)return;
        publication.append(append(el('section',null,'panel stack'),
          el('strong','Готова к публикации · '+range(ready)),text('Тренировок: '+ready.count),
          row(button('Опубликовать неделю',async()=>{
            await publishWeek(client.id,ready);
            await refresh();
            message('Неделя опубликована');
          },'primary'))));
      }catch(error){
        if(!out.isConnected||current!==request)return;
        showWeek(local);
        publication.replaceChildren(text(error.message,'warning-text small'),
          row(button('Повторить',refresh,'subtle')));
      }
    }
    async function loadResults(week,current){
      let results;
      try{results=await readPortalResults(client.id,week.weekStart);}
      catch(error){
        if(out.isConnected&&current===request&&error.status!==404)publication.append(text('Не удалось обновить отметки спортсмена.','warning-text small'));
        return;
      }
      if(!out.isConnected||current!==request||!Array.isArray(results)||!results.length)return;
      const byWorkout=new Map(results.map(result=>[result.workoutId,result]));
      const active=content.querySelector('.training-calendar-session[aria-pressed="true"]');
      const selected=active?.dataset.workoutId;
      const annotated={...week,sessions:week.sessions.map(workout=>({...workout,portalResult:byWorkout.get(workout.id)}))};
      content.replaceChildren(weekPanel(annotated,{preferredId:selected||preferredId}));
    }
    const connected=Boolean(client?.athlete?.trainingPeaksId);
    showWeek(local,connected);
    if(connected)void refresh();
    return out;
  }
  return {page,weekPanel,readAthleteWeek,importPanel};
}
