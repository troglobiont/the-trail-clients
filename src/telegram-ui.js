import {confirmedContact,normalizeSearch,TEMPLATES} from './core.js';
import {telegramPeer} from './client-details.js';
import {belgradeGroupIds,broadcastClients,broadcastGroups,broadcastPreview,MESSAGE_LIMIT,saveBroadcastGroup,SHORT_NAME} from './telegram-groups.js';
import {inlineSelect} from './inline-select.js';

function messageDate(client){
  const fromTelegram=client.telegramActivity;
  if(fromTelegram?.peerId===client.telegram?.peerId&&fromTelegram?.at)return fromTelegram.at;
  return client.lastContact?.channel==='Telegram'?client.lastContact.at:null;
}

export function createTelegramUI({state,el,append,button,row,field,input,text,section,modal,commit,render,formatDate,openClient,message,service,clientPanel,send,canManage,canConnect}){
  let mode='dialogs',groupId='',query='',selectedId='',limit=20,refreshing=false,sending=false;
  const draft=()=>({template:'',excluded:new Set(),custom:{},approved:new Set(),sent:new Set()});
  let campaign=draft();
  const greetings=['Привет! Как дела? Как самочувствие?',...TEMPLATES];
  const templates=greetings.map(template=>SHORT_NAME+', '+template.charAt(0).toLowerCase()+template.slice(1));
  const linkedClients=()=>Object.values(state().clients).filter(client=>client.role==='Клиент'&&!client.mergedInto&&telegramPeer(client.telegram?.peerId));
  const guard=()=>{if(!canManage())throw Error('Раздел доступен суперадмину');};

  function addressing(client){
    const value=client.telegramAddressing;
    return button(value?.shortName?'Обращение · '+value.shortName:'Указать короткое имя',()=>{
      guard();
      modal('Обращение · '+client.name,form=>{
        const name=input('text',value?.shortName||'');name.maxLength=45;
        append(form,field('Короткое имя',name),value?.language==='sr-Latn'&&text('Отдельный текст на сербском при каждой рассылке.'));
        return ()=>commit(s=>{
          guard();
          const current=s.clients[client.id];
          if(!current||current.mergedInto)throw Error('Клиент недоступен');
          current.telegramAddressing={...current.telegramAddressing,shortName:name.value.trim()};
        });
      });
    },'subtle');
  }

  function editGroup(group){
    guard();
    modal(group?'Состав группы':'Новая группа рассылки',(form,enable)=>{
      const name=input('text',group?.title??'');name.maxLength=60;
      const search=input('search','','Имя клиента');search.setAttribute('aria-label','Поиск участников');
      const fixed=new Set(group?.clientIds??[]),clients=broadcastClients(state());
      const list=el('div',null,'tg-member-list'),count=text('');
      const update=()=>{
        count.textContent='Выбрано · '+fixed.size;
        enable(Boolean(name.value.trim()&&fixed.size));
      };
      const draw=()=>{
        const words=search.value.trim().split(/\s+/).map(normalizeSearch).filter(Boolean);
        list.replaceChildren(...clients.filter(client=>words.every(word=>normalizeSearch(client.name).includes(word))).map(client=>{
          const checked=input('checkbox');checked.checked=fixed.has(client.id);
          checked.addEventListener('change',()=>{if(checked.checked)fixed.add(client.id);else fixed.delete(client.id);update();});
          return append(el('label',null,'checkbox'),checked,el('span',client.name));
        }));
      };
      search.addEventListener('input',draw);name.addEventListener('input',update);
      append(form,field('Название',name),row(button('Выбрать очных с тарифом «Группа»',()=>{
        for(const id of belgradeGroupIds(state()))fixed.add(id);draw();update();
      },'subtle'),button('Снять все',()=>{fixed.clear();draw();update();},'subtle')),search,count,list);
      draw();update();
      return async()=>{
        const saved=await commit(s=>{guard();return saveBroadcastGroup(s,group,{title:name.value,clientIds:[...fixed]});},false);
        groupId=saved.id;campaign=draft();render();
      };
    });
  }

  async function refreshActivity(){
    guard();
    if(refreshing)return;
    if(!canConnect())throw Error('Подключи Telegram в настройках Android-приложения');
    refreshing=true;
    try{
      const connection=await service('/telegram/status',{});
      const account=connection?.account?.peerId;
      if(!connection.connected||!telegramPeer(account))throw Error('Личный аккаунт Telegram не подтверждён');
      const people=linkedClients().filter(client=>client.telegram.accountPeerId===account);
      const byPeer=new Map(people.map(client=>[client.telegram.peerId,client.id]));
      const peers=[...byPeer.keys()],activities=[];
      for(let offset=0;offset<peers.length;offset+=150){
        const result=await service('/telegram/activity',{accountPeerId:account,peerIds:peers.slice(offset,offset+150)});
        if(!Array.isArray(result?.activity))throw Error('Сервис не вернул список переписок');
        activities.push(...result.activity);
      }
      await commit(s=>{
        guard();
        for(const item of activities){
          const client=s.clients[byPeer.get(item.peerId)];
          if(client?.telegram?.peerId!==item.peerId||client.telegram.accountPeerId!==account||
            !telegramPeer(item.messageId)||!Number.isFinite(Date.parse(item.at))||!['in','out'].includes(item.direction))continue;
          if(client.telegramActivity?.peerId===item.peerId&&Date.parse(client.telegramActivity.at)>=Date.parse(item.at))continue;
          const key=item.peerId+':'+item.messageId;
          client.telegramActivity={peerId:item.peerId,at:item.at};
          confirmedContact(s,client.id,{at:item.at,direction:item.direction,source:'telegram-api',messageKey:key});
        }
      });
      message('Переписки обновлены · '+activities.length);
    }finally{refreshing=false;}
  }

  async function resetChats(){
    guard();
    mode='dialogs';selectedId='';query='';limit=20;
    render();
    if(canConnect())await refreshActivity();
  }

  function dialogs(){
    const search=input('search',query,'Найти клиента');search.setAttribute('aria-label','Поиск переписки');
    const list=el('div',null,'stack tg-dialog-list');
    const draw=()=>{
      const words=search.value.trim().split(/\s+/).map(normalizeSearch).filter(Boolean);
      const clients=linkedClients().filter(client=>words.every(word=>normalizeSearch(client.name+' '+(client.telegram.username||'')).includes(word)))
        .sort((a,b)=>(Date.parse(messageDate(b))||0)-(Date.parse(messageDate(a))||0)||a.name.localeCompare(b.name,'ru'));
      list.replaceChildren(...clients.slice(0,limit).map(client=>{
        const last=messageDate(client),item=button('',()=>{selectedId=client.id;render();},'tg-dialog');
        return append(item,el('strong',client.name),text(last?formatDate(last,true):'Дата переписки неизвестна'));
      }),...(!clients.length?[text('Переписок не найдено.')]:[]),...(clients.length>limit?[button('Показать ещё',()=>{limit+=20;draw();},'subtle')]:[]));
    };
    const selected=state().clients[selectedId];
    const area=el('div',null,'stack');
    if(selected?.telegram?.peerId){
      return append(area,button('← К чатам',()=>{selectedId='';render();},'back subtle'),el('h2',selected.name),clientPanel(selected),
        button('Карточка клиента',()=>openClient(selected.id,'telegram'),'subtle'));
    }
    search.addEventListener('input',()=>{query=search.value;limit=20;draw();});draw();
    return append(area,search,list);
  }

  function confirmBroadcast(group,entries){
    const toSend=entries.filter(entry=>!entry.excluded&&!entry.problem);
    const confirmedDraft=campaign;
    modal('Проверить рассылку',form=>{
      const progress=text('');progress.setAttribute('role','status');
      append(form,text(group.title+' · личных сообщений: '+toSend.length),
        append(el('div',null,'stack tg-preview-list'),...toSend.map(({client,text:body})=>append(el('article',null,'tg-preview-item'),el('strong',client.name),text(body,'tg-message')))),progress);
      return async()=>{
        guard();
        if(sending||!canConnect())throw Error('Подключи Telegram в настройках Android-приложения');
        const current=broadcastGroups(state()).find(entry=>entry.id===group.id);
        if(current?.at!==group.at)throw Error('Состав группы изменился. Проверь рассылку заново');
        sending=true;
        let count=0;
        const remaining=toSend.filter(({client})=>!confirmedDraft.sent.has(client.id));
        try{
          const connection=await service('/telegram/status',{});
          if(!connection.connected||remaining.some(({client})=>client.telegram.accountPeerId!==connection.account?.peerId))
            throw Error('Аккаунт отправителя не совпадает с привязками');
          for(const {client,text:body} of remaining){
            progress.textContent='Отправлено '+confirmedDraft.sent.size;
            const result=await send(client,body,null,{broadcast:true});
            if(!result)throw Error('Отправлено '+confirmedDraft.sent.size+'. Проверь чат с '+client.name+' перед продолжением.');
            confirmedDraft.sent.add(client.id);count++;
            if(count<remaining.length)await new Promise(resolve=>setTimeout(resolve,1000));
          }
          message('Отправлено в Telegram · '+count);
        }finally{sending=false;}
        render();
      };
    },{saveLabel:'Отправить · '+toSend.length,cancelLabel:'Назад'});
  }

  function broadcast(){
    const groups=broadcastGroups(state());
    const group=groups.find(entry=>entry.id===groupId)??groups[0];
    const area=el('div',null,'stack tg-broadcast');
    const create=button('+ Группа',()=>editGroup(),'subtle');
    if(!group)return append(area,create,text('Создай группу и выбери получателей.'));
    groupId=group.id;
    const selectGroup=inlineSelect(document,groups.map(entry=>[entry.id,entry.title]),group.id,'Группа рассылки');
    selectGroup.element.addEventListener('change',()=>{groupId=selectGroup.value;campaign=draft();render();});
    const body=el('textarea');body.rows=3;body.maxLength=MESSAGE_LIMIT;body.value=campaign.template;
    const preset=inlineSelect(document,[['','Выбрать заготовку'],...greetings.map((value,index)=>[String(index),value])],'','Заготовки');
    const contacts=el('div',null,'stack'),summary=text(''),selection=section('Получатели','tg-recipients-'+group.id,[contacts]);
    const ready=button('Проверить рассылку',()=>confirmBroadcast(group,calculate()),'primary');
    const special=el('div',null,'stack');
    const calculate=()=>broadcastPreview(state(),group,new Set([...campaign.excluded,...campaign.sent]),body.value,campaign.custom).map(entry=>{
      const pending=state().settings.pendingTelegram?.[entry.client.id];
      if(entry.special&&!entry.excluded&&!entry.problem&&!campaign.approved.has(entry.client.id))return {...entry,problem:'Подтверди отдельный текст'};
      if(!entry.excluded&&!entry.problem&&pending?.delivery==='unknown'&&(pending.kind!=='broadcast'||pending.text!==entry.text))
        return {...entry,problem:'Проверь предыдущую отправку в карточке'};
      return entry;
    });
    function draw(){
      const entries=calculate();
      const valid=entries.filter(entry=>!entry.problem);
      selection.firstElementChild.textContent='Получатели · '+valid.length+' / '+entries.length;
      const blocked=entries.filter(entry=>!entry.excluded&&entry.problem);
      ready.disabled=!valid.length||blocked.length>0||sending;
      summary.textContent=sending?'Рассылка выполняется…':blocked.length?'Уточнить перед отправкой · '+blocked.length:
        'Готово к проверке · '+valid.length+(campaign.sent.size?' · отправлено '+campaign.sent.size:'');
      contacts.replaceChildren(...entries.map(entry=>{
        const toggle=input('checkbox');toggle.checked=!entry.excluded;toggle.disabled=campaign.sent.has(entry.client.id);
        toggle.addEventListener('change',()=>{if(toggle.checked)campaign.excluded.delete(entry.client.id);else campaign.excluded.add(entry.client.id);render();});
        const suffix=campaign.sent.has(entry.client.id)?'Отправлено':entry.problem||entry.client.telegramAddressing?.shortName;
        return append(el('label',null,'checkbox tg-recipient'),toggle,append(el('span'),el('strong',entry.client.name),suffix&&text(suffix)));
      }));
    }
    function updateBody(){campaign.template=body.value;draw();}
    body.addEventListener('input',updateBody);
    preset.element.addEventListener('change',()=>{if(preset.value!==''){body.value=templates[Number(preset.value)];updateBody();}});
    for(const {client} of calculate().filter(entry=>entry.special&&!entry.excluded)){
      const separate=el('textarea');separate.rows=2;separate.maxLength=MESSAGE_LIMIT;separate.value=campaign.custom[client.id]??'';
      separate.placeholder='Brate, kako si? Kako se osećaš?';
      const approval=input('checkbox');approval.checked=campaign.approved.has(client.id);
      separate.addEventListener('input',()=>{campaign.custom[client.id]=separate.value;campaign.approved.delete(client.id);approval.checked=false;draw();});
      approval.addEventListener('change',()=>{if(approval.checked)campaign.approved.add(client.id);else campaign.approved.delete(client.id);draw();});
      append(special,field('Отдельный текст · '+client.name,separate),append(el('label',null,'checkbox'),approval,el('span','Подтверждаю текст на сербском')));
    }
    append(area,selectGroup.field,row(create,button('Изменить состав',()=>editGroup(group),'subtle'),
      campaign.sent.size>0&&button('Новая рассылка',()=>{campaign=draft();render();},'subtle')),preset.field,field('Сообщение',body),
      button('+ Короткое имя',()=>{body.setRangeText(SHORT_NAME,body.selectionStart,body.selectionEnd,'end');body.focus();updateBody();},'subtle'),
      selection,special,summary,ready);
    draw();return area;
  }

  function page(){
    const header=append(el('div',null,'page-title'),el('h1','TG'),button(mode==='broadcast'?'← Чаты':'Рассылка',()=>{
      mode=mode==='broadcast'?'dialogs':'broadcast';render();
    },'subtle'));
    return append(el('div',null,'stack tg-page'),header,mode==='broadcast'?broadcast():dialogs());
  }
  return {page,addressing,resetChats};
}
