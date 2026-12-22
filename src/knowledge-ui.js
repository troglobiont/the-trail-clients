export const KNOWLEDGE_ROUTE='#club/knowledge';
const titles={training:'Виды тренировок',assessment:'Тестирование спортсменов',principles:'Принципы тренировочного процесса'};
const counts={training:'32 формата',assessment:'22 теста',principles:'14 статей'};
const guides={training:'Методика и источники',assessment:'Стандарты, интерпретация и источники',principles:'Методические материалы и источники'};

// No cached material survives a background transition, failed check or replaced view.
function watchAccess(host,read,show,unavailable){
  let last, running=false, generation=0;
  const clear=()=>{generation++;last=undefined;unavailable();};
  const refresh=async()=>{
    if(!host.isConnected||document.hidden||running)return;
    const current=generation;running=true;
    try{
      const result=await read();
      if(!host.isConnected||document.hidden||generation!==current)return;
      const signature=JSON.stringify(result);
      if(signature!==last){last=signature;show(result);}
    }catch{
      if(host.isConnected&&generation===current)clear();
    }finally{running=false;}
  };
  const visibility=()=>document.hidden?clear():void refresh();
  const offline=()=>clear();
  const cleanup=()=>{clearInterval(timer);document.removeEventListener('visibilitychange',visibility);window.removeEventListener('offline',offline);};
  const timer=setInterval(()=>{if(!host.isConnected){cleanup();return;}void refresh();},10000);
  document.addEventListener('visibilitychange',visibility);window.addEventListener('offline',offline);
  queueMicrotask(refresh);
}

export function knowledgeEntrance({read,el,shortcut}){
  const host=el('div');host.hidden=true;
  const hide=()=>{host.replaceChildren();host.hidden=true;};
  watchAccess(host,()=>read(null,null),result=>{
    if(!result?.allowed){hide();return;}
    host.replaceChildren(shortcut('База знаний','Тренировки, тестирование и принципы',KNOWLEDGE_ROUTE));host.hidden=false;
  },hide);
  return host;
}

export function knowledgePage({route,read,el,append,text,button,navigate,heading,shortcut,assessmentUI}){
  const [section,id]=route.slice(KNOWLEDGE_ROUTE.length).split('/').slice(1);
  const body=el('div',null,'stack-lg knowledge-page');
  const back=(title,parent)=>heading(title,parent,'Назад');
  const listRoute=KNOWLEDGE_ROUTE+'/'+section;
  const denied=result=>body.replaceChildren(back('База знаний','#club'),text(result?.reason==='test-not-confirmed'?'Результат этого теста ещё не подтверждён.':'Доступ к базе знаний не предоставлен.'));
  const unavailable=()=>body.replaceChildren(back('База знаний','#club'),text('Для просмотра нужна действующая облачная авторизация и соединение.'));
  body.append(back('База знаний','#club'),text('Проверяю доступ…'));
  watchAccess(body,()=>read(titles[section]?section:null,id||null),result=>{
    if(!result?.allowed){denied(result);return;}
    if(!titles[section]){
      body.replaceChildren(back('База знаний','#club'),...Object.keys(titles).filter(key=>key!=='assessment'||result.coach||result.assessmentCount>0).map(key=>shortcut(titles[key],key==='assessment'&&!result.coach?`${result.assessmentCount} подтверждено`:counts[key],KNOWLEDGE_ROUTE+'/'+key)));return;
    }
    if(!id){
      const search=el('input');search.type='search';search.placeholder='Найти по названию или теме';search.setAttribute('aria-label','Поиск в справочнике');
      const list=el('div',null,'stack-lg');
      const items=result.items||[];
      function update(){
        const query=search.value.trim().toLocaleLowerCase('ru');
        const matches=items.filter(item=>Object.values(item).join(' ').toLocaleLowerCase('ru').includes(query));
        if(section==='assessment'&&assessmentUI){list.replaceChildren(assessmentUI.list(matches));return;}
        const groups=[...new Set(matches.map(item=>item.category))];
        list.replaceChildren(...groups.map(category=>append(el('section',null,'stack'),el('h2',category),
          ...matches.filter(item=>item.category===category).map(item=>shortcut(item.title,null,listRoute+'/'+item.id)))),...(!matches.length?[text('Ничего не найдено.')]:[]));
      }
      search.addEventListener('input',update);update();
      body.replaceChildren(...[back(titles[section],KNOWLEDGE_ROUTE),search,result.coach&&shortcut(guides[section],null,listRoute+'/guide'),
        section==='training'&&text('Поиск учитывает цель, интенсивность, способ организации, длительность и рельеф.'),list].filter(Boolean));return;
    }
    const item=result.material;
    if(result.missing||!item&&!result.professional){body.replaceChildren(back('Материал недоступен',listRoute));return;}
    body.replaceChildren(back(item?.title||guides[section],listRoute));
    if(item){
      if(section==='assessment'&&assessmentUI)body.append(assessmentUI.detail(item));
      if(section==='principles')body.append(append(el('section',null,'panel stack knowledge-card'),markdown(item.body,{el,append,navigate})));
      else{
        const fields=section==='training'?[['Как выполняется',item.how],['Зачем',item.why]]:
          [['Что оцениваем',item.goal],['Как выполняется',item.procedure],['Условия',item.conditions],['Результат',item.result]];
        body.append(append(el('section',null,'panel stack knowledge-card'),...fields.flatMap(([name,value])=>[el('h2',name),text(value,'knowledge-copy')])));
        if(item.tags)body.append(text(item.tags.join(' · '),'muted small knowledge-copy'));
        const details=el('details',null,'panel stack');details.open=section==='assessment';
        body.append(append(details,el('summary','Безопасность и условия'),text(item.safety,'knowledge-copy')));
      }
    }
    if(result.coach&&result.professional)body.append(append(el('section',null,'panel stack'),el('h2',id==='guide'?'Руководство':'Методика для тренера'),
      text('Примеры дозировки и клубные протоколы — предложения. Назначение зависит от спортсмена.'),markdown(result.professional,{el,append,navigate})));
  },unavailable);
  return body;
}

const decisionLabel={inherit:'По роли',allow:'Разрешить',deny:'Закрыть'};
export function knowledgeRuleDecision(rules,role,person){
  const own=rules.find(rule=>rule.role===role&&rule.person===person);
  const group=rules.find(rule=>rule.role===role&&rule.person==='*');
  const value=own||group;
  return {allowed:value?.allowed===true,reason:own?'Индивидуальное решение':group?'Правило роли':'По умолчанию закрыто',individual:own?own.allowed?'allow':'deny':'inherit'};
}
export function knowledgeAdminPage({read,write,people,el,append,text,button,heading,select}){
  const body=append(el('div',null,'stack-lg'),heading('Доступ к базе знаний','#admin','К админу'));
  const host=el('div',null,'stack-lg');body.append(host);
  let role='coach',query='',rules=[],saving=false;
  const draw=()=>{
    const group=rules.find(rule=>rule.role===role&&rule.person==='*');
    const selected=group?group.allowed?'allow':'deny':'inherit';
    const options=Object.entries(decisionLabel);
    const change=async(control,person)=>{
      if(saving)return; saving=true;host.querySelectorAll('select,button').forEach(e=>e.disabled=true);
      try{rules=await write(role,person,control.value);draw();}catch(error){draw();host.prepend(text(error.message||'Не удалось изменить доступ','danger-text'));}finally{saving=false;}
    };
    const groupSelect=select([['inherit','Закрыто по умолчанию'],['allow','Разрешить всем'],['deny','Закрыть всем']],selected);
    groupSelect.addEventListener('change',()=>void change(groupSelect,'*'));
    const search=el('input');search.type='search';search.placeholder='Фамилия или имя';search.value=query;search.setAttribute('aria-label','Найти человека');
    const roster=el('div',null,'stack');
    const update=()=>{
      query=search.value;roster.replaceChildren(...people[role].filter(person=>person.name.toLocaleLowerCase('ru').includes(query.trim().toLocaleLowerCase('ru'))).map(person=>{
        const status=knowledgeRuleDecision(rules,role,person.id);
        const control=select(options,status.individual);control.setAttribute('aria-label','Доступ '+person.name);
        control.addEventListener('change',()=>void change(control,person.id));
        return append(el('div',null,'panel stack'),append(el('div',null,'row between'),el('strong',person.name),text(status.allowed?'Открыто':'Закрыто')),
          text(status.reason),control);
      }));
    };search.addEventListener('input',update);update();
    host.replaceChildren(append(el('div',null,'row'),...Object.entries({coach:'Тренеры',athlete:'Спортсмены'}).map(([key,label])=>button(label,()=>{role=key;query='';draw();},role===key?'selected':'subtle'))),
      append(el('section',null,'panel stack'),el('strong','Правило роли'),groupSelect,text('Индивидуальное решение имеет приоритет.')),search,roster);
  };
  const load=async()=>{host.replaceChildren(text('Проверяю права…'));try{rules=await read();if(host.isConnected)draw();}catch(error){if(host.isConnected)host.replaceChildren(text(error.message||'Доступ недоступен'),button('Повторить',load));}};
  queueMicrotask(load);return body;
}

// Render only text, safe research links, and known internal links.
function markdown(value,{el,append,navigate}){
  const root=el('div',null,'stack knowledge-markdown');
  const internal={'../training-methods/athlete.md':KNOWLEDGE_ROUTE+'/training','../the-trail-training-assessments.md':KNOWLEDGE_ROUTE+'/assessment','athlete.md':KNOWLEDGE_ROUTE+'/principles'};
  const rich=(tag,line)=>{
    const node=el(tag);const pattern=/\[([^\]]+)\]\(([^\s)]+)\)|\*\*([^*]+)\*\*/g;let cursor=0;
    for(const match of line.matchAll(pattern)){
      node.append(document.createTextNode(line.slice(cursor,match.index)));
      if(match[3])node.append(el('strong',match[3]));
      else if(/^https:\/\//u.test(match[2])||internal[match[2]]){
        const link=el('a',match[1]);link.href=internal[match[2]]||match[2];
        if(internal[match[2]])link.addEventListener('click',event=>{event.preventDefault();navigate(internal[match[2]]);});
        else{link.target='_blank';link.rel='noopener noreferrer';}node.append(link);
      }else node.append(document.createTextNode(match[1]));
      cursor=match.index+match[0].length;
    }
    node.append(document.createTextNode(line.slice(cursor)));return node;
  };
  for(const line of String(value||'').split('\n')){
    const clean=line.trim();if(!clean||/^\|[\s|:-]+\|$/.test(clean))continue;
    const headline=clean.match(/^#{1,6}\s+(.+)/);
    if(headline)root.append(rich('h3',headline[1]));
    else if(clean.startsWith('|')){const cells=clean.split('|').slice(1,-1).map(cell=>cell.trim());root.append(append(el('div',null,'knowledge-table-row'),...cells.map(cell=>rich('p',cell))));}
    else root.append(rich('p',clean));
  }
  return root;
}
