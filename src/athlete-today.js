import {addDays,localDate,TIMEZONE,validDate} from './model-utils.js';
import {completeTask,createTask,saveJournalEntry} from './core.js';
import {assignedCoach} from './role-preview.js';
import {raceById} from './client-details.js';
import {money,openMonthlyPayments,outstandingClientDebts,paymentReminders,tariffLabel} from './accounting.js';
import {athleteWeekStart,availableGroupMeeting,canTrainWithGroup,trainingPlanDisplay} from './training-calendar-ui.js';

export const WELLBEING_OPTIONS={good:{emoji:'😊',label:'Хорошо'},normal:{emoji:'😐',label:'Нормально'},poor:{emoji:'😔',label:'Плохо'}};
const wellbeingTitle='Самочувствие · отметка спортсмена';

export function athleteWellbeing(state,clientId,day){
  return Object.values(state.records||{}).find(record=>record.clientId===clientId&&record.day===day&&
    record.kind==='journal'&&Object.hasOwn(WELLBEING_OPTIONS,record.athleteWellbeing))||null;
}

export async function athleteWellbeingId(clientId,day){
  const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(clientId+'\n'+day)));
  return 'athlete-wellbeing-'+[...bytes].map(value=>value.toString(16).padStart(2,'0')).join('');
}

export function saveAthleteWellbeing(state,clientId,day,value,recordId,today=localDate()){
  const client=state.clients[clientId];
  if(client?.role!=='Клиент'||client.mergedInto||client.status==='На паузе'||!validDate(day)||day!==today||
    !Object.hasOwn(WELLBEING_OPTIONS,value)||!/^athlete-wellbeing-[a-f0-9]{64}$/u.test(recordId))throw Error('Не удалось сохранить отметку самочувствия.');
  const existing=state.records[recordId];
  if(existing&&(existing.clientId!==clientId||existing.day!==day||!Object.hasOwn(WELLBEING_OPTIONS,existing.athleteWellbeing)))throw Error('Отметка уже связана с другой записью.');
  const previous=existing?.athleteWellbeing;
  const entry=previous===value?existing:saveJournalEntry(state,clientId,{day,title:wellbeingTitle,text:WELLBEING_OPTIONS[value].label},recordId);
  entry.athleteWellbeing=value;
  const taskId='task-'+recordId;
  let task=state.tasks[taskId];
  if(value==='poor'){
    if(!task){
      task=createTask(state,clientId,'Плохое самочувствие · уточнить состояние',{taskId,due:day,sourceRecordId:recordId,category:'athlete-wellbeing'});
      task.kind='athlete-wellbeing';
    }
    if(previous!=='poor'){
      task.deletedAt=null;
      completeTask(state,task.id,false);
    }
    task.coachId=assignedCoach(state,client);
  }else if(task&&!task.deletedAt&&task.phase!=='done'){
    completeTask(state,task.id);
  }
  return entry;
}

const eventCard=item=>item.trainingPeaks?.cardType==='event';
const noteCard=item=>item.trainingPeaks?.cardType==='note';
const isWorkout=item=>!availableGroupMeeting(item)&&item.kind!=='weekly-report'&&!noteCard(item)&&!eventCard(item);

export function nextAthleteRace(state,clientId,today,sessions){
  const candidates=sessions.filter(item=>eventCard(item)&&validDate(item.day)&&item.day>=today&&!item.cancelled)
    .map(item=>({day:item.day,title:item.title,route:'#calendar/'+item.day}));
  for(const goal of Object.values(state.goals||{})){
    if(goal.clientId!==clientId||goal.deletedAt||!goal.raceId||!['selected','registered'].includes(goal.raceStage)||
      !['Желание клиента','Согласовано'].includes(goal.status))continue;
    const race=raceById(state,goal.raceId);
    if(!race||!validDate(race.date)||race.date<today)continue;
    candidates.push({day:race.date,title:race.name,route:'#races'});
  }
  const race=candidates.sort((a,b)=>a.day.localeCompare(b.day))[0];
  if(!race)return null;
  return {...race,days:Math.round((Date.parse(race.day+'T00:00:00Z')-Date.parse(today+'T00:00:00Z'))/86400000)};
}

export function athleteDayContents(week,day){
  const sessions=week?.sessions||[],meetings=week?.groupMeetings||[];
  const own=sessions.filter(item=>item.day===day&&!availableGroupMeeting(item));
  return {workouts:own.filter(isWorkout),notes:own.filter(item=>noteCard(item)||item.kind==='weekly-report'),
    races:own.filter(eventCard),groupMeetings:meetings.filter(item=>item.day===day&&!item.cancelled),
    canJoin:item=>canTrainWithGroup(item,week?.groupWeek,meetings),
    planAvailable:Boolean(week?.hasPlan),unavailable:!week||Boolean(week.planUnavailable||week.meetingsUnavailable||week.savedMeetings)};
}

function dayCountText(days){
  if(days===0)return 'Сегодня';
  if(days===1)return 'Завтра';
  const remainder=days%100,unit=remainder>=11&&remainder<=14?'дней':days%10===1?'день':[2,3,4].includes(days%10)?'дня':'дней';
  return days+' '+unit;
}

export function athletePaymentNotice(state,clientId,today,days){
  const debt=outstandingClientDebts(state,today).people.find(person=>person.client.id===clientId);
  const dueToday=openMonthlyPayments(state,today.slice(0,7),today).filter(({client})=>client.id===clientId&&client.status==='Активный')
    .flatMap(({charges,prior})=>[...charges,...prior].filter(({charge})=>charge.due===today).map(({charge,service,month})=>({service,month,...charge})));
  const upcoming=[...dueToday,...paymentReminders(state,today,days,{clientId,requireReminder:false}).filter(item=>item.due>today)];
  return {debts:debt?.totals||{},upcoming};
}

export function createAthleteTodayUI({state,el,append,text,button,formatDate,navigate,readAthleteWeek,saveWellbeing}){
  const dayFormat=new Intl.DateTimeFormat('ru-RU',{timeZone:TIMEZONE,weekday:'long',day:'numeric',month:'long'});

  function wellbeingPanel(client,today){
    const status=text('', 'muted small'),choices=el('div',null,'athlete-wellbeing-choices');
    const controls=[];let saving=false;
    status.setAttribute('aria-live','polite');
    function refresh(){
      const entry=athleteWellbeing(state(),client.id,today);
      controls.forEach(([value,control])=>{control.setAttribute('aria-pressed',String(entry?.athleteWellbeing===value));control.disabled=saving;});
      status.textContent=saving?'Сохраняю…':entry?(entry.athleteWellbeing==='poor'?'Плохое самочувствие передано тренеру':'Отметка сохранена в журнале'):'Отметку увидит тренер';
    }
    for(const [value,option] of Object.entries(WELLBEING_OPTIONS)){
      const control=append(button('',async()=>{
        if(saving)return;
        if(athleteWellbeing(state(),client.id,today)?.athleteWellbeing===value)return;
        saving=true;refresh();
        try{await saveWellbeing(client.id,today,value);}
        catch(error){saving=false;refresh();status.textContent='Не удалось сохранить отметку.';throw error;}
        saving=false;refresh();
      },'athlete-wellbeing-choice'),el('span',option.emoji,'athlete-wellbeing-emoji'),el('span',option.label));
      controls.push([value,control]);choices.append(control);
    }
    refresh();
    return append(el('section',null,'panel stack athlete-wellbeing'),el('h2','Как самочувствие?'),choices,status);
  }

  function workoutCard(item,{canJoin=false}={}){
    const summary=item.trainingPeaks?trainingPlanDisplay(item.trainingPeaks).summary:'';
    const card=append(button('',()=>navigate('#calendar/'+item.day),'athlete-today-workout'),
      append(el('span',null,'stack'),el('strong',item.title),summary&&text(summary),item.subtitle&&text(item.subtitle),
        item.cancelled&&text('Встреча отменена','warning-text small')),el('span','›','athlete-shortcut-chevron'));
    return append(el('div',null,'panel stack athlete-today-card'),card,
      canJoin&&button('Можно выполнить с группой ›',()=>navigate('#calendar/group/'+item.day),'subtle athlete-group-link'));
  }

  function dayItems(contents,day){
    const title=el('h2','Тренировка дня');
    const entries=contents.workouts;
    const empty=contents.unavailable?'Не удалось полностью обновить план.':contents.planAvailable?'На этот день нет назначенной тренировки.':'План на этот день пока не опубликован.';
    return append(el('section',null,'stack athlete-today-section'),title,
      ...entries.map(item=>workoutCard(item,{canJoin:contents.canJoin(item)})),
      !entries.length&&text(contents.races.length?'В этот день у тебя старт.':empty),
      !entries.length&&contents.groupMeetings.length>0&&button('Расписание группы · '+contents.groupMeetings.length+' ›',()=>navigate('#calendar/group/'+day),'subtle athlete-group-link'),
      contents.unavailable&&entries.length>0&&text('Часть расписания может быть устаревшей.','warning-text small'));
  }

  function paymentCard(payment,today){
    const debts=Object.entries(payment?.debts||{}),upcoming=payment?.upcoming||[];
    if(!debts.length&&!upcoming.length)return null;
    const rows=[];
    if(debts.length)rows.push(append(el('div',null,'row between athlete-payment-debt'),el('strong','Задолженность'),
      el('strong',debts.map(([currency,amount])=>money(amount,currency)).join(' · '),'danger-text')));
    for(const item of upcoming){
      const days=Math.round((Date.parse(item.due+'T12:00:00Z')-Date.parse(today+'T12:00:00Z'))/86400000);
      const label=days===0?'Сегодня':days===1?'Завтра':'Через '+dayCountText(days);
      rows.push(append(el('div',null,'stack athlete-payment-due'),
        append(el('div',null,'row between'),el('strong',label),el('strong',money(item.remaining,item.service.currency))),
        text(tariffLabel(item.service)+' · '+formatDate(item.due))));
    }
    return append(button('',()=>navigate('#account'),'panel stack athlete-payment-reminder'+(debts.length?' athlete-payment-overdue':'')),append(el('div',null,'row between'),el('strong','Оплата','athlete-payment-heading'),el('span','›','athlete-shortcut-chevron')),...rows);
  }
  function page(client,{today=localDate(),paused=false,feedback=[],payment,weeklyReport}={}){
    const tomorrow=addDays(today,1),start=athleteWeekStart(today),tomorrowWeek=athleteWeekStart(tomorrow);
    const raceBlock=el('div',null,'stack athlete-today-race'),workouts=el('div',null,'stack'),next=el('div',null,'stack'),notes=el('div',null,'stack');
    const body=append(el('div',null,'stack-lg athlete-today'),append(el('header',null,'stack'),el('h1','Сегодня'),text(dayFormat.format(new Date(today+'T12:00:00Z')))),
      Object.keys(payment?.debts||{}).length>0&&paymentCard(payment,today),
      !paused&&raceBlock,workouts,!paused&&wellbeingPanel(client,today),!paused&&weeklyReport,notes,...feedback,!paused&&next,
      !Object.keys(payment?.debts||{}).length&&paymentCard(payment,today));
    function showRace(sessions){
      const race=nextAthleteRace(state(),client.id,today,sessions);
      raceBlock.replaceChildren(...(race?[append(button('',()=>navigate(race.route),'panel athlete-today-race-card'),
        append(el('span',null,'stack'),text('Ближайший старт'),el('strong',race.title),text(formatDate(race.day))),
        el('strong',dayCountText(race.days),'athlete-race-count'))]:[]));
    }
    async function refresh(){
      workouts.replaceChildren(text('Загружаю календарь…'));
      next.replaceChildren();notes.replaceChildren();showRace([]);
      const starts=[...new Set([start,tomorrowWeek])];
      const result=await Promise.allSettled(starts.map(day=>readAthleteWeek(client.id,day)));
      if(!body.isConnected)return;
      const weeks=new Map(starts.map((day,i)=>[day,result[i].status==='fulfilled'?result[i].value:null]));
      const current=athleteDayContents(weeks.get(start),today),following=athleteDayContents(weeks.get(tomorrowWeek),tomorrow);
      showRace([...weeks.values()].flatMap(week=>week?.sessions||[]));
      workouts.replaceChildren(dayItems(current,today));
      if(following.workouts.length||following.races.length){
        const label=following.workouts.map(item=>item.title).join(' · ')||'Старт';
        next.replaceChildren(append(button('',()=>navigate('#calendar/'+tomorrow),'athlete-shortcut'),
          append(el('span',null,'stack'),el('strong','Завтра'),text(label)),el('span','›','athlete-shortcut-chevron')));
      }
      const otherNotes=current.notes.filter(item=>item.kind!=='weekly-report');
      if(otherNotes.length)notes.replaceChildren(append(el('section',null,'stack'),el('h2','Задачи и заметки'),
        ...otherNotes.map(item=>append(button('',()=>navigate('#calendar/'+item.day),'athlete-today-note'),el('strong',item.title),el('span','›','athlete-shortcut-chevron')))));
      if(result.some(entry=>entry.status==='rejected')||current.unavailable||following.unavailable)next.append(button('Обновить календарь',refresh,'subtle'));
    }
    if(paused)workouts.append(text('Тренировочный план и прогресс на паузе.'));
    else void refresh().catch(()=>{if(body.isConnected)workouts.replaceChildren(text('Не удалось загрузить календарь.','warning-text small'),button('Повторить',refresh,'subtle'));});
    return body;
  }
  return {page};
}
