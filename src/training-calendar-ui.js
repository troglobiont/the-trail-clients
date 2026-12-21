import {addDays,localDate,TIMEZONE} from './model-utils.js';
import {normalizeSearch} from './core.js';
import {athleteScheduleKinds} from './calendar-ui.js';
import {mapsAnchor} from './training-venues-ui.js';
import {exerciseGuidePanel} from './exercise-guides.js';
import {builderChart} from './training-builder-chart.js';
import {PROTOCOL_FIELDS} from './training-week.js';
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
  return sessions.map(session=>session.kind==='external'?{...session,subtitle:'Внешняя нагрузка'}:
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

export function createTrainingCalendarUI({state,el,append,text,button,row,section,formatDate,navigate,message,readWeek,publishWeek,importWeeks,readAthleteMeetings,readGroupWeek,readPortalResults}){
  const range=week=>formatDate(week.weekStart)+' — '+formatDate(addDays(week.weekStart,6))+' · '+week.weekStart.slice(0,4);

  function sourcePanel(item){
    const source=item.trainingPeaks;
    if(!source)return null;
    const links=entries=>entries.map(({label,url})=>{
      if(!/^https?:\/\//iu.test(url))return text([label,url].filter(Boolean).join(' · '));
      const link=el('a',label||url,'inline-link');link.href=url;link.target='_blank';link.rel='noopener noreferrer';return link;
    });
    const values=[...source.planned,...source.details.map(entry=>({...entry,unit:''}))];
    const valueRows=values.map(({name,value,unit})=>text([name,[value,unit].filter(Boolean).join(' ')].filter(Boolean).join(' · ')));
    const steps=source.builder.map(step=>append(el('li'),el('strong',step.name),
      text([step.prescription,step.zone].filter(Boolean).join(' · ')),step.details&&text(step.details)));
    return append(el('div',null,'stack'),source.visibility==='hidden'&&text('Скрыта в TrainingPeaks · видна тренеру','warning-text small'),
      text([source.sport||({note:'Цель / заметка',event:'Старт'}[source.cardType]),source.duration,source.startTime].filter(Boolean).join(' · ')),
      ...links(source.descriptionLinks),source.preActivityComments&&append(el('div',null,'stack'),el('strong','Комментарий до тренировки'),el('p',source.preActivityComments,'training-calendar-description'),...links(source.commentLinks)),
      ...(!source.preActivityComments?links(source.commentLinks):[]),
      steps.length&&append(el('details',null,'fold'),el('summary','Builder · '+steps.length+' шагов'),append(el('ol'),...steps)),
      valueRows.length&&append(el('details',null,'fold'),el('summary','Плановые параметры'),append(el('div',null,'stack'),...valueRows)));
  }
  function weekPanel(week,{preferredId,preferredDay,weekList,groupWeek,individualDots=false,onSelect,describe=session=>session.description,emptyDay=()=> 'Тренировка не назначена'}={}){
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

    function clubMeetingPanel(day,meetings,personal){
      if(!meetings.length)return null;
      const matching=personal.some(item=>item.kind==='group'&&!item.start)&&meetings.some(item=>!item.cancelled);
      const protocol=groupWeek?.sessions.filter(item=>item.day===day)||[];
      return append(el('details',null,'athlete-club-meetings'),
        el('summary',(matching?'Группа · варианты встречи':'Групповые встречи')+' · '+meetings.length),
        text(matching?'Варианты времени и места для личного задания.':personal.length?'Сверь участие в группе со своим личным планом.':'Расписание клуба на этот день.'),
        ...meetings.map(item=>append(el('div',null,'athlete-club-meeting stack'),
          el('strong',item.subtitle||item.title),item.cancelled&&text('Отменена','warning-text small'),mapsAnchor(el,item.mapUrl))),
        protocol.length&&append(el('details',null,'fold'),el('summary','Протокол группы'),...protocol.map(item=>append(el('div',null,'stack'),
          el('strong',item.title),el('p',[...PROTOCOL_FIELDS.flatMap(([key,label])=>item[key]?[label+'\n'+item[key]]:[]),
            ...(item.variants||[]).map(variant=>variant.label+'\n'+variant.protocol)].join('\n\n'),'training-calendar-description')))));
    }

    function show(day,session){
      onSelect?.(day,session?.id);
      for(const [date,control] of dayControls)control.setAttribute('aria-pressed',String(date===day));
      for(const [item,control] of sessionControls)control.setAttribute('aria-pressed',String(item===session));
      const dayItems=week.sessions.filter(item=>item.day===day);
      const club=weekList?dayItems.filter(availableGroupMeeting):[];
      const workouts=weekList?dayItems.filter(item=>!availableGroupMeeting(item)):session?[session]:[];
      const sections=workouts.map(item=>{
        const description=describe(item);
        return append(el('section',null,'stack training-calendar-workout'),el('h2',item.title),
          weekList&&text(item.assignedWorkoutId||item.start?'Назначенная встреча':item.kind==='group'?'Личный план · по теме совпадает с протоколом группы':'Личный план'),
          item.subtitle&&text(item.subtitle),item.cancelled&&text('Встреча отменена','warning-text small'),mapsAnchor(el,item.mapUrl),
          item.trainingPeaks?.builder?.length&&builderChart({el,append,text,button},item.trainingPeaks.builder),
          description&&el('p',description,'training-calendar-description'),sourcePanel(item),
          exerciseGuidePanel({el,append,button,text},item.exerciseGuides),
          item.portalResult&&append(el('section',null,'stack'),el('strong','Отметка спортсмена'),
            text({completed:'Выполнено',partial:'Выполнено частично',skipped:'Пропущено'}[item.portalResult.status]),
            item.portalResult.comment&&text(item.portalResult.comment,'training-calendar-description')));
      });
      detail.replaceChildren(
        text(dateFormat.format(dateObject(day))+(day===today?' · Сегодня':'')),
        ...(sections.length?sections:[el('h2',club.length?'Личных заданий и встреч на этот день нет':emptyDay(day))]),
        ...[clubMeetingPanel(day,club,workouts)].filter(Boolean)
      );
      return sections[workouts.indexOf(session)]||detail;
    }

    for(const day of dates){
      const all=week.sessions.filter(session=>session.day===day);
      const workouts=weekList?all.filter(item=>!availableGroupMeeting(item)):all;
      const clubs=weekList?all.filter(availableGroupMeeting):[];
      const first=workouts[0]||clubs[0];
      const dots=el('span',null,'training-calendar-dots');
      dots.setAttribute('aria-hidden','true');
      for(const workout of individualDots?workouts:workouts.slice(0,1)){
        const dot=el('span',null,'training-calendar-dot');
        if(workout.kind)dot.dataset.kind=workout.kind;
        dots.append(dot);
      }
      const control=append(button('',()=>show(day,first),'training-calendar-date'),
        el('span',dayFormat.format(dateObject(day))),el('strong',String(Number(day.slice(-2)))),dots);
      control.setAttribute('aria-label',dateFormat.format(dateObject(day))+(day===today?', сегодня':'')+(workouts.length?(weekList?', назначений: ':', тренировок: ')+workouts.length:'')+(clubs.length?', групповых встреч: '+clubs.length:''));
      if(clubs.length){const dot=el('span',null,'training-calendar-dot training-calendar-club-dot');dot.dataset.kind='group';dots.append(dot);}
      if(day===today)control.setAttribute('aria-current','date');
      dayControls.push([day,control]);
      dayBar.append(control);
    }
    for(const session of week.sessions){
      if(weekList&&availableGroupMeeting(session))continue;
      const control=append(button('',()=>{
        const selectedWorkout=show(session.day,session);
        if(weekList)selectedWorkout.scrollIntoView({block:'start'});
      },'training-calendar-session'),
        text(formatDate(session.day)),el('strong',session.title),
        el('span','›','training-calendar-chevron'));
      if(isHiddenTrainingSession(session)){control.setAttribute('aria-label',session.title+' · скрыта от спортсмена');control.dataset.hiddenTraining='true';}
      if(individualDots){
        control.classList.add('training-calendar-session-marked');
        if(session.kind)control.dataset.kind=session.kind;
      }
      control.dataset.workoutId=session.id;
      control.lastChild.setAttribute('aria-hidden','true');
      sessionControls.push([session,control]);
      list.append(control);
    }
    if(weekList)for(const day of dates){
      const clubs=week.sessions.filter(item=>item.day===day&&availableGroupMeeting(item));
      if(clubs.length)list.append(button(formatDate(day)+' · Групповые встречи ('+clubs.length+')',()=>{show(day,clubs[0]);detail.querySelector('.athlete-club-meetings').open=true;detail.scrollIntoView({block:'start'});},'subtle'));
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
    return {sessions:combineAthleteWeek(sessions,meetings.value?.sessions||[]),hasPlan:Boolean(plan),groupWeek:group,
      planUnavailable:published.status==='rejected',meetingsUnavailable:meetings.status==='rejected',
      savedMeetings:meetings.value?.saved,protocolUnavailable:protocol.status==='rejected'};
  }

  function athleteCalendar(client,selectedDay){
    const today=localDate(),currentWeek=athleteWeekStart(selectedDay||today);
    let weekStart=currentWeek,preferredDay=selectedDay,preferredId,requestNumber=0;
    const notices=el('div',null,'stack athlete-calendar-notices'),content=el('div',null,'stack');
    notices.setAttribute('aria-live','polite');
    const weekLabel=text(range({weekStart}));
    weekLabel.setAttribute('aria-live','polite');
    const previous=button('‹',()=>openWeek(addDays(weekStart,-7)),'subtle');
    previous.setAttribute('aria-label','Предыдущая неделя');
    const next=button('›',()=>openWeek(addDays(weekStart,7)),'subtle');
    next.setAttribute('aria-label','Следующая неделя');
    const page=append(el('div',null,'stack-lg'),append(el('header',null,'stack'),el('h1','Календарь'),
      append(el('div',null,'training-calendar-week-nav'),previous,weekLabel,next)),content,notices);

    function draw(sessions,groupWeek){
      content.replaceChildren(weekPanel({weekStart,sessions},{preferredId,preferredDay,groupWeek,individualDots:true,
        weekList:list=>section('Тренировки недели','athlete-week-list-'+client.id,[list]),
        emptyDay:()=> 'В календаре нет занятий на этот день',
        onSelect:(day,id)=>{preferredDay=day;preferredId=id;}}));
    }

    async function refresh(){
      const requestedWeek=weekStart,request=++requestNumber;
      notices.replaceChildren(text('Загружаю тренировки недели…'));
      const week=await readAthleteWeek(client,requestedWeek);
      if(request!==requestNumber||!page.isConnected)return;
      notices.replaceChildren();
      append(notices,week.planUnavailable?text('Не удалось обновить план недели.','warning-text small'):
        !week.hasPlan&&client.athlete?.trainingPeaksId&&text('План на эту неделю пока не опубликован.'),
        week.meetingsUnavailable?text('Не удалось обновить встречи.','warning-text small'):
          week.savedMeetings&&text('Встречи показаны из сохранённого расписания.'),
        week.protocolUnavailable&&text('Не удалось загрузить протокол группы.','warning-text small'),
        (week.planUnavailable||week.meetingsUnavailable||week.protocolUnavailable)&&row(button('Повторить',refresh,'subtle')));
      draw(week.sessions,week.groupWeek);
    }

    function openWeek(start,day){
      weekStart=start;
      weekLabel.textContent=range({weekStart});
      const plan=savedWeek(client,start);
      preferredDay=day;preferredId=null;
      if(plan)draw(athletePlanSessions(state(),client.id,visibleTrainingAssignment(plan).sessions));
      else content.replaceChildren();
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

  function page(client,{calendar=false,canImport=false,canPreview=canImport,back,selectedDay,preferredId}={}){
    if(calendar)return athleteCalendar(client,selectedDay);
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
