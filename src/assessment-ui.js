import {assessmentAttempts,assessmentCounts,assessmentRoster,assessmentText,assignAssessments,confirmedAssessments,saveAssessment,ASSESSMENT_STATUSES} from './assessments.js';
import {partnerAudienceGroups} from './partner-access.js';
import {localDate} from './model-utils.js';
import {saveJournalEntry,createTask,completeTask} from './core.js';
const groups={confirmed:'Подтверждены',review:'На проверке',incomplete:'Не завершили',assigned:'Назначены',none:'Не проходили / нет результата'};
const detailRoute=id=>'#club/knowledge/assessment/'+id;
export function createAssessmentUI({state,el,append,button,row,text,field,input,select,section,modal,commit,navigate,formatDate,render,message,heading,shortcut}){
  const label=entry=>ASSESSMENT_STATUSES[entry.assessment.status];
  function historyFor(client,testId){
    return confirmedAssessments(state(),client.id).filter(entry=>!testId||entry.assessment.testId===testId);
  }
  function testsLink(client){
    const count=new Set(historyFor(client).map(entry=>entry.assessment.testId)).size;
    return shortcut('Тесты',count?`Подтверждено · ${count}`:'Пока нет результатов','#progress/tests');
  }
  function testsPage(client){
    const entries=historyFor(client);
    const ids=[...new Set(entries.map(entry=>entry.assessment.testId))];
    return append(el('div',null,'stack-lg'),heading('Тесты','#progress','К прогрессу'),
      ...(ids.length?ids.map(testId=>{
        const history=entries.filter(entry=>entry.assessment.testId===testId),latest=history[0],a=latest.assessment;
        const summary=[assessmentText(a),formatDate(latest.day),history.length>1?`Результатов · ${history.length}`:''].filter(Boolean).join(' · ');
        return shortcut(a.title,summary,'#progress/test/'+testId);
      }):[text('Подтверждённых результатов пока нет.')]));
  }
  function testPage(client,testId){
    const history=historyFor(client,testId);
    if(!history.length)return append(el('div',null,'stack-lg'),heading('Тесты','#progress/tests','К тестам'),text('Результат этого теста ещё не подтверждён.'));
    return append(el('div',null,'stack-lg'),heading(history[0].assessment.title,'#progress/tests','К тестам'),
      resultCard(history[0]),history.length>1&&append(el('section',null,'stack'),el('h2','История результатов'),...history.slice(1).map(resultCard)),
      shortcut('Описание теста',null,'#progress/test/'+testId+'/about'));
  }
  function clientPanel(client,canManage){
    const entries=assessmentAttempts(state(),null,client.id);
    if(!entries.length)return null;
    return section('Тестирование · '+entries.length,client.id+'-assessment-history',entries.map(entry=>{
      const a=entry.assessment;
      return append(el('div',null,'panel stack'),el('strong',a.title),text(formatDate(entry.day)+' · '+label(entry)),
        a.value&&text(a.label+' · '+assessmentText(a)),a.workingValue&&text('Рабочий LT2 · '+a.workingValue+' уд/мин'),a.note&&text(a.note),
        canManage&&button('Изменить результат',()=>edit({id:a.testId,title:a.title},client,entry),'subtle'));
    }));
  }
  function resultCard(entry){
    const a=entry.assessment;
    return append(el('article',null,'panel stack'),text(formatDate(entry.day)+' '+entry.day.slice(0,4)),
      append(el('div',null,'detail-line'),text(a.label),el('strong',assessmentText(a))),
      a.workingValue&&append(el('div',null,'detail-line'),text('Рабочий LT2'),el('strong',a.workingValue+' уд/мин')),
      text('✓ Подтверждено ведущим тренером'),a.note&&text(a.note,'feature-copy'));
  }
  function list(items){
    return append(el('div',null,'stack knowledge-assessment-list'),...items.map(item=>{
      const counts=assessmentCounts(assessmentRoster(state(),item.id));
      return append(button('',()=>navigate(detailRoute(item.id)),'athlete-shortcut'),append(el('span',null,'stack'),el('strong',item.title),
        counts.assigned&&text('Назначено '+counts.assigned)),el('span',`${counts.confirmed}/${counts.total}`,'chip'),el('span','›','athlete-shortcut-chevron'));
    }));
  }
  function detail(item){
    const root=el('section',null,'stack-lg');const onlyActive=input('checkbox');onlyActive.checked=true;
    const content=el('div',null,'stack');
    function update(){
      const roster=assessmentRoster(state(),item.id,{includeHistory:!onlyActive.checked}),counts=assessmentCounts(roster);
      content.replaceChildren(append(el('div',null,'panel stack'),append(el('div',null,'row between'),el('strong',`${counts.confirmed} из ${counts.total}`),text('Подтверждено')),
        el('progress',null,'assessment-progress')),
        ...Object.entries(groups).map(([key,title])=>{
          const members=roster.filter(person=>person.group===key);
          return section(title+' · '+members.length,'assessment-roster-'+item.id+'-'+key,members.length?members.map(person=>personRow(item,person)): [text('Нет записей.')]);
        }));
      const progress=content.querySelector('progress');progress.max=Math.max(1,counts.total);progress.value=counts.confirmed;
    }
    onlyActive.addEventListener('change',update);update();
    return append(root,append(el('div',null,'row between'),el('h2','Тестирование клиентов'),button('Назначить тест',()=>assign(item),'subtle')),
      append(el('label',null,'checkbox'),onlyActive,el('span','Только активные')),content);
  }
  function personRow(item,{client,latest,history}){
    const a=latest?.assessment;
    const summary=latest?[formatDate(latest.day),label(latest),assessmentText(a)].filter(Boolean).join(' · '):'Нет записи';
    const actions=[button(latest?'Изменить / результат':'Внести результат',()=>edit(item,client,latest),'subtle'),
      client.status==='Активный'&&button('Назначить',()=>assign(item,[client.id]),'subtle')];
    if(history.length>1)actions.push(section('История · '+history.length,'assessment-history-'+item.id+'-'+client.id,history.map(entry=>append(el('div',null,'row between'),
      text([formatDate(entry.day),label(entry),assessmentText(entry.assessment)].filter(Boolean).join(' · ')),button('Изменить',()=>edit(item,client,entry),'subtle')))));
    return append(el('div',null,'stack'),el('strong',client.name),text(summary),a?.note&&text(a.note),row(...actions.slice(0,2)),actions[2]);
  }
  function assign(item,initial=[]){
    modal('Назначить тест',form=>{
      const day=input('date',localDate()),groupList=partnerAudienceGroups(state()).filter(group=>group.category!=='legacy'&&group.clientIds.length);
      const group=select([['','Выбрать группу'],...groupList.map(group=>[group.id,group.title+' · '+group.clientIds.length])],'');
      const chosen=new Set(initial),search=input('search','','Фамилия или имя'),count=text(''),list=el('div',null,'stack');
      const clients=Object.values(state().clients).filter(c=>c.role==='Клиент'&&!c.mergedInto&&c.status==='Активный').sort((a,b)=>a.name.localeCompare(b.name,'ru'));
      const update=()=>{
        count.textContent='Выбрано · '+chosen.size;
        list.replaceChildren(...clients.filter(c=>c.name.toLocaleLowerCase('ru').includes(search.value.trim().toLocaleLowerCase('ru'))).map(client=>{
          const control=input('checkbox');control.checked=chosen.has(client.id);control.disabled=false;
          control.addEventListener('change',()=>{control.checked?chosen.add(client.id):chosen.delete(client.id);count.textContent='Выбрано · '+chosen.size;});
          return append(el('label',null,'checkbox'),control,el('span',client.name));
        }));
      };
      group.addEventListener('change',()=>{const selected=groupList.find(g=>g.id===group.value);if(selected)selected.clientIds.forEach(id=>chosen.add(id));group.value='';update();});
      search.addEventListener('input',update);update();
      const clear=button('Снять выбор',()=>{chosen.clear();update();},'subtle');
      append(form,text(item.title,'task-title'),field('Дата',day),field('Добавить группу',group),row(count,clear),search,list,
        text('Назначение создаст задачу спортсмену в приложении. Результат появится только после подтверждения.'));
      return async()=>{if(!chosen.size)throw Error('Выбери спортсменов');const n=await commit(s=>assignAssessments(s,{clientIds:[...chosen],testId:item.id,title:item.title,day:day.value},saveJournalEntry,createTask));message('Назначено тестов · '+n);render();};
    });
  }
  function edit(item,client,entry){
    const old=entry?.assessment;
    modal('Результат теста',form=>{
      const day=input('date',entry?.day||localDate()),status=select(Object.entries(ASSESSMENT_STATUSES),old?.status||'review');
      const label=input('text',old?.label||'','Например: дистанция, средняя ЧСС');label.maxLength=100;
      const value=input('text',old?.value||'','Результат');value.maxLength=100;
      const unit=input('text',old?.unit||'','Единица измерения');unit.maxLength=40;
      const note=el('textarea');note.rows=3;note.maxLength=1000;note.value=old?.note||'';
      const working=item.id==='test-4-4'?input('text',old?.workingValue||'','При наличии подтверждения'):null;
      append(form,text(client.name,'task-title'),text(item.title),field('Дата',day),field('Статус',status),field('Показатель',label),field('Результат',value),field('Единица',unit),working&&field('Рабочий LT2 · уд/мин',working),field('Краткий комментарий спортсмену',note),
        text('Статус «Подтверждён» открывает спортсмену результат и описание этого теста.'));
      return async()=>{await commit(s=>{
        const record=saveAssessment(s,{recordId:entry?.id,clientId:client.id,testId:item.id,title:item.title,day:day.value,status:status.value,label:label.value,value:value.value,unit:unit.value,note:note.value,workingValue:working?.value||null},saveJournalEntry);
        for(const task of Object.values(s.tasks))if(task.sourceRecordId===record.id&&task.kind==='assessment-assignment'){
          task.due=day.value;completeTask(s,task.id,status.value!=='assigned');
        }
      });render();};
    });
  }
  return {list,detail,testsLink,testsPage,testPage,clientPanel};
}
