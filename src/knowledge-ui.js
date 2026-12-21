import catalog from './data/knowledge-athlete.json';

export const KNOWLEDGE_ROUTE='#club/knowledge';
const titles={training:'Виды тренировок',assessment:'Тестирование спортсменов'};
const guides={training:'Методика и источники',assessment:'Стандарты, интерпретация и источники'};

export function knowledgePage({route,coach=false,readCoach,el,append,text,button,navigate,heading,shortcut}){
  const [section,id]=route.slice(KNOWLEDGE_ROUTE.length).split('/').slice(1);
  const body=el('div',null,'stack-lg knowledge-page');
  const back=(title,parent)=>heading(title,parent,'Назад');
  if(!titles[section])return append(body,back('База знаний','#club'),
    shortcut(titles.training,'32 формата',KNOWLEDGE_ROUTE+'/training'),
    shortcut(titles.assessment,'22 теста',KNOWLEDGE_ROUTE+'/assessment'));
  const listRoute=KNOWLEDGE_ROUTE+'/'+section;
  if(!id){
    const search=el('input');search.type='search';search.placeholder='Найти по названию или теме';search.setAttribute('aria-label','Поиск в справочнике');
    const list=el('div',null,'stack-lg');
    function update(){
      const query=search.value.trim().toLocaleLowerCase('ru');
      const matches=catalog[section].filter(item=>Object.values(item).join(' ').toLocaleLowerCase('ru').includes(query));
      const groups=[...new Set(matches.map(item=>item.category))];
      list.replaceChildren(...groups.map(category=>append(el('section',null,'stack'),el('h2',category),
        ...matches.filter(item=>item.category===category).map(item=>shortcut(item.title,null,listRoute+'/'+item.id)))),
        ...(!matches.length?[text('Ничего не найдено.')]:[]));
    }
    search.addEventListener('input',update);update();
    return append(body,back(titles[section],KNOWLEDGE_ROUTE),search,
      coach&&shortcut(guides[section],null,listRoute+'/guide'),
      section==='training'&&text('Поиск учитывает цель, интенсивность, способ организации, длительность и рельеф.'),list);
  }
  const item=catalog[section].find(value=>value.id===id);
  if(!item&&!(coach&&id==='guide'))return append(body,back('Материал недоступен',listRoute));
  body.append(back(item?.title||guides[section],listRoute));
  if(item){
    const fields=section==='training'?[['Как выполняется',item.how],['Зачем',item.why]]:
      [['Что оцениваем',item.goal],['Как выполняется',item.procedure],['Условия',item.conditions],['Результат',item.result]];
    body.append(append(el('section',null,'panel stack knowledge-card'),...fields.flatMap(([name,value])=>[el('h2',name),text(value,'knowledge-copy')])));
    if(item.tags)body.append(text(item.tags.join(' · '),'muted small knowledge-copy'));
    const safety=section==='training'?catalog.trainingSafety:catalog.assessmentSafety;
    const details=el('details',null,'panel stack');details.open=section==='assessment';
    body.append(append(details,el('summary','Безопасность и условия'),text(safety,'knowledge-copy')));
  }
  if(coach){
    const host=append(el('section',null,'panel stack'),text('Загружаю методику…'));
    body.append(host);
    const load=async()=>{
      host.replaceChildren(text('Загружаю методику…'));
      try{
        if(!readCoach)throw Error('Подключи облачный аккаунт тренера.');
        const data=await readCoach(section,id);
        if(!host.isConnected)return;
        if(!data||data.id!==id||typeof data.body!=='string')throw Error('Материал ещё не доступен в облаке.');
        host.replaceChildren(el('h2',id==='guide'?'Руководство':'Методика для тренера'),
          text('Примеры дозировки и клубные протоколы — предложения. Назначение зависит от спортсмена.'),
          markdown(data.body,{el,append}));
      }catch(error){if(host.isConnected)host.replaceChildren(text(error.message||'Материал недоступен.'),button('Повторить',load));}
    };
    queueMicrotask(load);
  }
  return body;
}

// Render only text, link labels, and HTTPS links from the server-authored Markdown.
function markdown(value,{el,append}){
  const root=el('div',null,'stack knowledge-markdown');
  const rich=(tag,line)=>{
    const node=el(tag);const pattern=/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)|\*\*([^*]+)\*\*/g;
    let cursor=0;
    for(const match of line.matchAll(pattern)){
      node.append(document.createTextNode(line.slice(cursor,match.index)));
      if(match[3])node.append(el('strong',match[3]));
      else{const link=el('a',match[1]);link.href=match[2];link.target='_blank';link.rel='noopener noreferrer';node.append(link);}
      cursor=match.index+match[0].length;
    }
    node.append(document.createTextNode(line.slice(cursor)));return node;
  };
  for(const line of value.split('\n')){
    const clean=line.trim();if(!clean)continue;
    if(/^\|[\s|:-]+\|$/.test(clean))continue;
    const headline=clean.match(/^#{1,6}\s+(.+)/);
    if(headline)root.append(rich('h3',headline[1]));
    else if(clean.startsWith('|')){
      const cells=clean.split('|').slice(1,-1).map(cell=>cell.trim());
      root.append(append(el('div',null,'knowledge-table-row'),...cells.map(cell=>rich('p',cell))));
    }else root.append(rich('p',clean));
  }
  return root;
}
