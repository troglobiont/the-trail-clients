import {confirmedContact,normalizeSearch,TEMPLATES} from './core.js';
import {telegramPeer} from './client-details.js';
import {isTeamMember} from './team.js';
import {telegramDialogPerson,linkedTelegramPeople,sortTelegramDialogs,telegramUnread,telegramContactDays,matchesTelegramChat,TELEGRAM_CHAT_SCOPES,TELEGRAM_CHAT_SEGMENTS,TELEGRAM_PING_DAYS} from './telegram-dialogs.js';
import {belgradeGroupIds,broadcastClients,broadcastGroups,broadcastPreview,MESSAGE_LIMIT,saveBroadcastGroup,SHORT_NAME} from './telegram-groups.js';
import {inlineSelect} from './inline-select.js';
import {createBroadcastRun,broadcastRunCounts,updateBroadcastRecipient,continueBroadcastRun,closeBroadcastRun,broadcastHistory,broadcastHistoryCounts,historyContinuation,historyRequestKey,resumeBroadcastHistory} from './telegram-broadcast.js';
import {TIMEZONE,localDate} from './model-utils.js';
import {createDirectTelegramUI} from './telegram-direct-ui.js';
import {sameTelegramDestination,telegramDeliveryNotice} from './telegram-delivery.js';

function messageDate(client){
  const fromTelegram=client.telegramActivity;
  if(fromTelegram?.peerId===client.telegram?.peerId&&fromTelegram?.at)return fromTelegram.at;
  return client.lastContact?.channel==='Telegram'?client.lastContact.at:null;
}

export function createTelegramUI({state,el,append,button,row,field,input,text,section,modal,commit,render,formatDate,openClient,message,service,clientPanel,send,canManage,canConnect,navigate,bindPerson,openTeam,connectionForSend,openConnection}){
  let mode='dialogs',groupId='',query='',selectedId='',scope='active',segment='all',pingEnabled=false,pingDays=7,oldestFirst=false,limit=20,historyLimit=6,refreshing=false,sending=false,dialogListDraw=null,unreadBadge=null;
  const draft=()=>({template:SHORT_NAME+', ',excluded:new Set(),custom:{},approved:new Set()});
  let campaign=draft();
  const greetings=['Привет! Как дела? Как самочувствие?',...TEMPLATES];
  const templates=greetings.map(template=>SHORT_NAME+', '+template.charAt(0).toLowerCase()+template.slice(1));
  const linkedClients=()=>linkedTelegramPeople(state());
  const guard=()=>{if(!canManage())throw Error('Раздел доступен суперадмину');};

  const direct=createDirectTelegramUI({native:()=>window.TrailNative?.telegram,state,el,append,button,row,field,input,text,modal,formatDate,render,message,service,canManage,activePage:()=>location.hash==='#tg'&&!document.hidden,activeConnectionPage:()=>location.hash==='#settings'&&!document.hidden,onActivity:recordDirectActivity,onSummariesChanged:()=>{dialogListDraw?.();drawUnreadTotal();}});
  window.addEventListener('hashchange',()=>{if(location.hash!=='#tg'){dialogListDraw=null;selectedId='';mode='dialogs';void direct.leave();}else if(canManage())void direct.refreshStatus().then(()=>direct.refreshSummaries({force:true}));});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)void direct.leave();else if(direct.enabled()&&canManage()){if(location.hash==='#tg'){if(mode==='dialogs')render();void direct.refreshStatus().then(()=>direct.refreshSummaries({force:true}));}else if(location.hash==='#settings')void direct.refreshStatus();}});

  function drawUnreadTotal(){
    if(!unreadBadge)return;
    const count=direct.totalUnread();
    unreadBadge.hidden=count===null||count===0;
    unreadBadge.textContent=count===null?'':String(count);
    unreadBadge.parentElement?.setAttribute('aria-label',count>0?'Чаты · '+count+' непрочитанных':'Чаты');
  }

  async function recordDirectActivity(account,items){
    if(!canManage())return;
    const peers=new Map(linkedClients().filter(c=>c.telegram.accountPeerId===account).map(c=>[c.telegram.peerId,c.id]));
    const updates=items.flatMap(({peerId,last})=>{
      const client=state().clients[peers.get(peerId)];
      if(!client||last?.status!=='sent'||!telegramPeer(last.id)||!Number.isFinite(last.date)||last.date<=0)return [];
      const at=new Date(last.date*1000).toISOString();
      return client.telegramActivity?.peerId===peerId&&Date.parse(client.telegramActivity.at)>=Date.parse(at)?[]:[{clientId:client.id,peerId,last,at}];
    });
    if(!updates.length)return;
    await commit(s=>{
      guard();
      for(const {clientId,peerId,last,at} of updates){
        const client=s.clients[clientId];
        if(client?.telegram?.peerId!==peerId||client.telegram.accountPeerId!==account||
          client.telegramActivity?.peerId===peerId&&Date.parse(client.telegramActivity.at)>=Date.parse(at))continue;
        client.telegramActivity={peerId,at};
        confirmedContact(s,clientId,{at,direction:last.outgoing?'out':'in',source:'telegram-api',messageKey:'tdlib:'+peerId+':'+last.id});
      }
    },false);
  }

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
      const fixed=new Set(group?.clientIds??[]);
      const clients=[...new Set([...broadcastClients(state()),...Array.from(fixed,id=>state().clients[id]).filter(Boolean)])]
        .sort((a,b)=>a.name.localeCompare(b.name,'ru'));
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
          return append(el('label',null,'checkbox'),checked,el('span',client.name+(client.status==='Активный'?'':' · '+client.status)));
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
    await direct.leave();
    mode='dialogs';selectedId='';query='';scope='active';segment='all';pingEnabled=false;pingDays=7;oldestFirst=false;limit=20;
    render();
    if(direct.enabled()){await direct.refreshStatus();await direct.refreshSummaries({force:true});}
    else if(canConnect())await refreshActivity();
  }

  function openChat(personId){
    guard();
    const person=state().clients[personId];
    if(!telegramDialogPerson(person)||!telegramPeer(person.telegram?.peerId))throw Error('Сначала привяжи переписку');
    mode='dialogs';selectedId=personId;dialogListDraw=null;
    if(location.hash==='#tg'){render();window.scrollTo(0,0);}else navigate('#tg');
  }

  function refreshChatButton(){
    const control=button('',()=>direct.refreshChat(),'subtle tg-chat-refresh');
    control.setAttribute('aria-label','Обновить переписку');control.title='Обновить переписку';
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
    const path=document.createElementNS('http://www.w3.org/2000/svg','path');
    path.setAttribute('d','M20 7v5h-5 M4 17v-5h5 M20 12a8 8 0 0 0-14-5 M4 12a8 8 0 0 0 14 5');
    path.setAttribute('fill','none');path.setAttribute('stroke','currentColor');path.setAttribute('stroke-width','1.8');path.setAttribute('stroke-linecap','round');path.setAttribute('stroke-linejoin','round');svg.append(path);control.append(svg);return control;
  }

  function chatContact(selected){
    guard();
    modal('Telegram · '+selected.name,form=>{
      form.append(clientPanel(selected,{onUnbound:()=>form.closest('dialog')?.close()}),button(isTeamMember(selected)?'Карточка сотрудника':'Карточка клиента',()=>{
        form.closest('dialog')?.close();
        if(isTeamMember(selected))openTeam(selected.id);else openClient(selected.id,'telegram');
      },'subtle'));
    },{saveLabel:null,cancelLabel:'Закрыть'});
  }

  function dialogs(){
    const selected=state().clients[selectedId];
    const area=el('div',null,'stack');
    if(selected?.telegram?.peerId){
      dialogListDraw=null;
      const back=button('←',async()=>{await direct.leave();selectedId='';render();window.scrollTo(0,0);void direct.refreshSummaries({force:true});},'subtle tg-chat-back');
      back.setAttribute('aria-label','К чатам');
      const person=button(selected.name,()=>chatContact(selected),'subtle tg-chat-person');
      person.setAttribute('aria-label','Действия Telegram · '+selected.name);
      if(direct.enabled())area.classList.add('tg-active-chat');
      return append(area,append(el('div',null,'tg-chat-heading'),back,person,direct.enabled()&&direct.connected()&&refreshChatButton()),
        direct.enabled()?direct.chatPanel(selected,openConnection):append(el('div',null,'stack'),text('Переписка доступна в установленном Android-приложении.'),button('Действия Telegram',()=>chatContact(selected),'subtle')));
    }
    if(selectedId){selectedId='';void direct.leave();}
    const search=input('search',query,'Поиск по всей базе');search.setAttribute('aria-label','Поиск переписки');
    const list=el('div',null,'stack tg-dialog-list'),scopeSelect=inlineSelect(document,TELEGRAM_CHAT_SCOPES,scope,'Статус клиентов'),
      segmentSelect=inlineSelect(document,TELEGRAM_CHAT_SEGMENTS,segment,'Формат занятий');
    const sort=button(oldestFirst?'Давние сверху':'Свежие сверху',()=>{oldestFirst=!oldestFirst;limit=20;draw();},'subtle tg-dialog-sort');
    const count=text('');
    const ping=button('Пинг',()=>{
      pingEnabled=!pingEnabled;
      if(pingEnabled){scope='active';scopeSelect.set('active');oldestFirst=true;}
      else oldestFirst=false;
      limit=20;draw();
    },'subtle tg-ping-toggle');
    const thresholds=TELEGRAM_PING_DAYS.map(days=>({days,control:button('> '+days+' дн.',()=>{pingDays=days;limit=20;draw();},'subtle')}));
    const pingFilters=append(el('div',null,'segmented tg-ping-filters'),...thresholds.map(({control})=>control));
    const filters=append(el('div',null,'tg-dialog-filters'),scopeSelect.element,segmentSelect.element);
    const draw=()=>{
      const words=search.value.trim().split(/\s+/).map(normalizeSearch).filter(Boolean),s=state(),today=localDate();
      filters.hidden=ping.hidden=words.length>0;
      pingFilters.hidden=!pingEnabled||words.length>0;
      ping.setAttribute('aria-pressed',String(pingEnabled));
      if(pingEnabled&&!words.length){
        for(const {days,control} of thresholds){
          const total=Object.values(s.clients).filter(person=>matchesTelegramChat(s,person,{scope:'ping',segment,
            summary:direct.summary(person),today,pingDays:days})).length;
          control.textContent='> '+days+' дн. · '+total;
          control.setAttribute('aria-label','Больше '+days+' дней · '+total+' клиентов');
          control.setAttribute('aria-pressed',String(days===pingDays));
        }
      }
      sort.textContent=oldestFirst?'Давние сверху':'Свежие сверху';sort.setAttribute('aria-pressed',String(oldestFirst));
      const people=Object.values(s.clients).filter(person=>telegramDialogPerson(person)&&
        (telegramPeer(person.telegram?.peerId)||words.length)&&
        (words.length?words.every(word=>normalizeSearch([person.name,...(person.aliases||[]),person.telegram?.username,person.telegramAddressing?.shortName].filter(Boolean).join(' ')).includes(word)):
          matchesTelegramChat(s,person,{scope:pingEnabled?'ping':scope,segment,summary:direct.summary(person),today,pingDays})));
      const clients=sortTelegramDialogs(people,direct.summary,{oldestFirst,confirmedOnly:pingEnabled&&!words.length});
      count.textContent=words.length?'Найдено · '+clients.length:'Переписок · '+clients.length;
      list.replaceChildren(...clients.slice(0,limit).map(person=>{
        const bound=telegramPeer(person.telegram?.peerId),last=messageDate(person),summary=direct.summary(person),unread=telegramUnread(summary);
        const days=bound?telegramContactDays(person,summary,today):null;
        const age=bound?el('span',days===null?'Нет данных':days===0?'Сегодня':days+' дн.','tg-dialog-age'+(days===null||days===0?' muted':'')):null;
        if(age)age.setAttribute('aria-label',days===null?'Дата последнего общения неизвестна':days===0?'Общались сегодня':'Последнее общение '+days+' дн. назад');
        const item=button('',()=>bound?openChat(person.id):bindPerson(person,()=>openChat(person.id)),'tg-dialog'+(unread?' tg-dialog-unread':''));
        item.setAttribute('aria-label',person.name+(unread?' · непрочитанных '+unread:'')+(age?' · '+age.getAttribute('aria-label'):''));
        const preview=summary?.last?(summary.last.outgoing?'Вы: ':'')+direct.labelFor(summary.last):bound?'':'Привязать Telegram';
        const date=summary?.last?direct.dateFor(summary.last):last?formatDate(last,true):'';
        const receipt=summary?.last?.outgoing&&summary.last.status==='sent'?(summary.last.read?'✓✓':'✓'):'';
        const status=isTeamMember(person)?'Команда':person.status==='Активный'?(person.engagement==='occasional'?'Разово':''):person.status;
        return append(item,append(el('span',null,'tg-dialog-main'),el('strong',person.name),status&&el('span',status,'tg-dialog-status'),preview&&el('span',preview,'tg-dialog-preview')),
          append(el('span',null,'tg-dialog-right'),append(el('span',null,'tg-dialog-age-row'),age,unread&&el('span',String(unread),'tg-unread')),date&&text((receipt?receipt+' ':'')+date)));
      }),...(!clients.length?[text('Переписок не найдено.')]:[]),...(clients.length>limit?[button('Показать ещё',()=>{limit+=20;draw();},'subtle')]:[]));
    };
    scopeSelect.element.addEventListener('change',()=>{scope=scopeSelect.value;segment='all';segmentSelect.set('all');pingEnabled=false;limit=20;draw();});
    segmentSelect.element.addEventListener('change',()=>{segment=segmentSelect.value;limit=20;draw();});
    dialogListDraw=()=>{if(list.isConnected)draw();};
    search.addEventListener('input',()=>{query=search.value;limit=20;draw();});draw();
    return append(area,direct.enabled()&&!direct.connected()&&button('Подключение Telegram',openConnection,'subtle'),search,filters,
      append(el('div',null,'row between tg-dialog-sort-row'),count,ping,sort),pingFilters,list);
  }

  async function executeBroadcast(run,progress,{recipientIds,onlyWaiting=false}={}){
    guard();
    if(sending||!canConnect())throw Error('Подключи Telegram в настройках Android-приложения');
    sending=true;
    try{
      await commit(s=>{if(s.settings.telegramBroadcastRun?.id===run.id)delete s.settings.telegramBroadcastRun.error;},false);
      const connection=await connectionForSend();
      const chosen=recipientIds&&new Set(recipientIds);
      if(!connection.connected||run.recipients.some(entry=>(!chosen||chosen.has(entry.clientId))&&
        !['sent','skipped'].includes(entry.status)&&entry.accountPeerId!==connection.account?.peerId))
        throw Error('Аккаунт отправителя не совпадает с привязками');
      await commit(s=>{const current=s.settings.telegramBroadcastRun;if(current?.id!==run.id)throw Error('Рассылка изменилась');
        for(const entry of current.recipients)if(entry.status==='waiting'&&!entry.transport&&(!chosen||chosen.has(entry.clientId)))entry.transport=connection.transport;
      },false);
      run=state().settings.telegramBroadcastRun;
      const completed=await continueBroadcastRun(run,{
        recipientIds,onlyWaiting,
        save:async(clientId,patch)=>{
          await commit(s=>updateBroadcastRecipient(s,run.id,clientId,patch),false);
          const counts=broadcastRunCounts(state().settings.telegramBroadcastRun);
          progress.textContent='Отправлено '+counts.sent+' / '+run.recipients.length+' · осталось '+counts.remaining;
        },
        send:async entry=>{
          guard();
          const client=state().clients[entry.clientId];
          if(!client||!sameTelegramDestination(client.telegram,entry))throw Error('Привязка клиента изменилась');
          const result=await send(client,entry.text,null,{broadcast:true,operationKey:entry.key,recipientTransport:entry.transport,recipientStatus:entry.status,dispatchStarted:entry.dispatchStarted===true});
          if(!result){
            const attempt=state().settings.pendingTelegram?.[client.id];
            const failure=Error(attempt?telegramDeliveryNotice(attempt):'Telegram не подтвердил отправку');
            failure.telegramDelivery=attempt?.delivery;throw failure;
          }
          return result;
        }
      });
      const counts=broadcastRunCounts(state().settings.telegramBroadcastRun);
      if(onlyWaiting&&completed&&!counts.remaining)await commit(s=>closeBroadcastRun(s,run.id),false);
      message(completed?(onlyWaiting?'Выбранные сообщения отправлены':'Рассылка завершена · отправлено '+counts.sent):
        'Рассылка приостановлена · отправлено '+counts.sent+' · осталось '+counts.remaining,!completed);
    }catch(error){
      await commit(s=>{if(s.settings.telegramBroadcastRun?.id===run.id)s.settings.telegramBroadcastRun.error=String(error.message||'Сбой отправки').slice(0,240);},false);
      throw error;
    }finally{sending=false;render();}
  }

  function confirmBroadcast(group,entries){
    const toSend=entries.filter(entry=>!entry.excluded&&!entry.problem);
    modal('Проверить рассылку',form=>{
      const progress=text('');progress.setAttribute('role','status');
      append(form,text(group.title+' · личных сообщений: '+toSend.length),
        append(el('div',null,'stack tg-preview-list'),...toSend.map(({client,text:body})=>append(el('article',null,'tg-preview-item'),el('strong',client.name),text(body,'tg-message')))),progress);
      return async()=>{
        guard();
        if(sending||!canConnect())throw Error('Подключи Telegram в настройках Android-приложения');
        const current=broadcastGroups(state()).find(entry=>entry.id===group.id);
        if(current?.at!==group.at)throw Error('Состав группы изменился. Проверь рассылку заново');
        const run=await commit(s=>createBroadcastRun(s,group,toSend,{excluded:entries.filter(entry=>entry.excluded),message:campaign.template.trim()}),false);
        try{await executeBroadcast(run,progress);}
        catch(error){message('Рассылка сохранена. '+error.message,true);}
      };
    },{saveLabel:'Отправить · '+toSend.length,cancelLabel:'Назад'});
  }

  function runPanel(run){
    const counts=broadcastRunCounts(run),progress=text('Отправлено '+counts.sent+' / '+run.recipients.length+' · осталось '+counts.remaining+(counts.skipped?' · пропущено '+counts.skipped:'')+(counts.uncertain?' · не подтверждено '+counts.uncertain:''));
    progress.setAttribute('role','status');
    const resume=button(sending?'Отправляю…':'Продолжить рассылку',async()=>executeBroadcast(run,progress),'primary');
    resume.disabled=sending||!counts.remaining;
    const clear=async()=>{
      if(sending)throw Error('Дождись остановки рассылки');
      await commit(s=>closeBroadcastRun(s,run.id),false);
      campaign=draft();render();
    };
    const finish=button(counts.remaining?'Завершить рассылку':'Новая рассылка',()=>{
      if(!counts.remaining)return clear();
      modal('Завершить рассылку',form=>{
        form.append(text('Осталось '+counts.remaining+' получателей. Список продолжения будет закрыт. Перед новой рассылкой проверь неподтверждённые сообщения.'));
        return clear;
      },{saveLabel:'Завершить'});
    },'subtle');
    finish.disabled=sending;
    const labels={waiting:'Ожидает',sending:'Отправка не подтверждена',failed:'Ошибка · проверь доставку',sent:'Отправлено',skipped:'Пропущено'};
    const list=append(el('div',null,'stack tg-recipient-list'),...run.recipients.map(entry=>{
      const issue=['sending','failed'].includes(entry.status);
      const skip=issue&&!sending&&button('Пропустить',()=>{
        modal('Пропустить получателя',form=>{
          form.append(text('Проверь переписку с '+entry.name+'. Пропуск сохранит статус доставки как неизвестный.'));
          return ()=>commit(s=>updateBroadcastRecipient(s,run.id,entry.clientId,{status:'skipped',detail:'Доставка не подтверждена'}));
        },{saveLabel:'Пропустить'});
      },'subtle');
      return append(el('article',null,'tg-preview-item'),el('strong',entry.name),text(labels[entry.status]||'Ожидает'),entry.detail&&text(entry.detail),
        issue&&row(button('Карточка',()=>openClient(entry.clientId,'telegram'),'subtle'),skip));
    }));
    return append(el('div',null,'stack tg-broadcast'),el('h2',run.title),progress,
      counts.remaining&&text('Продолжение использует сохранённые идентификаторы сообщений. Уже подтверждённые получатели пропускаются.'),
      run.error&&text(run.error,'warning-text small'),
      counts.remaining?resume:null,section('Получатели · '+run.recipients.length,'tg-run-'+run.id,[list]),finish);
  }

  function broadcast(){
    const savedRun=state().settings.telegramBroadcastRun;
    if(savedRun)return runPanel(savedRun);
    const groups=broadcastGroups(state());
    const group=groups.find(entry=>entry.id===groupId)??groups[0];
    const area=el('div',null,'stack tg-broadcast');
    const create=button('+ Группа',()=>editGroup(),'subtle');
    if(!group)return append(area,create,text('Создай группу и выбери получателей.'));
    groupId=group.id;
    const selectGroup=inlineSelect(document,groups.map(entry=>[entry.id,entry.title]),group.id,'Группа рассылки');
    selectGroup.element.addEventListener('change',()=>{groupId=selectGroup.value;campaign=draft();render();});
    const body=el('textarea');body.rows=3;body.maxLength=MESSAGE_LIMIT;body.value=campaign.template;body.setSelectionRange(body.value.length,body.value.length);
    const preset=inlineSelect(document,[['','Выбрать заготовку'],...greetings.map((value,index)=>[String(index),value])],'','Заготовки');
    const contacts=el('div',null,'stack'),summary=text(''),selection=section('Получатели','tg-recipients-'+group.id,[contacts]);
    const ready=button('Проверить рассылку',()=>confirmBroadcast(group,calculate()),'primary');
    const special=el('div',null,'stack');
    const calculate=()=>broadcastPreview(state(),group,campaign.excluded,body.value,campaign.custom).map(entry=>{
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
        'Готово к проверке · '+valid.length;
      contacts.replaceChildren(...entries.map(entry=>{
        const toggle=input('checkbox');toggle.checked=!entry.excluded;
        toggle.addEventListener('change',()=>{if(toggle.checked)campaign.excluded.delete(entry.client.id);else campaign.excluded.add(entry.client.id);render();});
        const suffix=entry.problem||entry.client.telegramAddressing?.shortName;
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
    append(area,selectGroup.field,row(create,button('Изменить состав',()=>editGroup(group),'subtle')),preset.field,field('Сообщение',body),
      selection,special,summary,ready);
    draw();return area;
  }

  function continueFromHistory(record){
    guard();
    if(sending)throw Error('Дождись завершения текущей отправки');
    const current=state().settings.telegramBroadcastRun;
    if(current&&current.id!==record.id&&broadcastRunCounts(current).remaining)throw Error('Сначала заверши текущую рассылку');
    const entries=historyContinuation(state(),record);
    const ready=entries.filter(entry=>!entry.problem);
    modal('Продолжить рассылку', (form,enable)=>{
      const values=new Map(ready.map(entry=>[entry.clientId,entry.text]));
      const progress=text('');progress.setAttribute('role','status');
      const validate=()=>enable(ready.length>0&&ready.every(entry=>values.get(entry.clientId)?.trim()));
      const list=append(el('div',null,'stack tg-preview-list'),...entries.map(entry=>{
        const item=append(el('article',null,'tg-preview-item'),el('strong',entry.name));
        if(entry.problem)return append(item,text(entry.problem+' · останется в истории','warning-text small'));
        if(entry.text)return append(item,text(entry.text,'tg-message'));
        const body=el('textarea');body.rows=2;body.maxLength=MESSAGE_LIMIT;body.placeholder='Введи исходный текст';
        body.addEventListener('input',()=>{values.set(entry.clientId,body.value);validate();});
        return append(item,field('Текст прежней рассылки не сохранился',body));
      }));
      append(form,text(record.title+' · к отправке '+ready.length+(entries.length>ready.length?' · недоступно '+(entries.length-ready.length):'')),list,progress);
      validate();
      return async()=>{
        guard();
        if(sending||!canConnect())throw Error('Подключи Telegram в настройках Android-приложения');
        const choices=await Promise.all(ready.map(async entry=>({clientId:entry.clientId,text:values.get(entry.clientId),
          peerId:entry.client.telegram.peerId,accountPeerId:entry.client.telegram.accountPeerId,
          key:entry.requestKey??await historyRequestKey(record.id,entry.clientId)})));
        const run=await commit(s=>resumeBroadcastHistory(s,record.id,record.updatedAt,choices),false);
        try{await executeBroadcast(run,progress,{recipientIds:choices.map(entry=>entry.clientId),onlyWaiting:true});}
        catch(error){message('Рассылка сохранена. '+error.message,true);}
      };
    },{saveLabel:'Отправить · '+ready.length,cancelLabel:'Назад'});
  }

  function history(){
    const records=broadcastHistory(state());
    const area=el('div',null,'stack tg-history');
    if(!records.length)return append(area,text('История рассылок пока пуста.'));
    const date=new Intl.DateTimeFormat('ru-RU',{timeZone:TIMEZONE,day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'});
    const labels={waiting:'Не отправлено',sending:'Не подтверждено',failed:'Не подтверждено',sent:'Отправлено',skipped:'Пропущено · не подтверждено',excluded:'Исключено'};
    for(const record of records.slice(0,historyLimit)){
      const counts=broadcastHistoryCounts(record);
      const summary='Отправлено '+counts.sent+' / '+counts.total+
        (counts.uncertain?' · не подтверждено '+counts.uncertain:'')+(counts.excluded?' · исключено '+counts.excluded:'');
      const recipients=append(el('div',null,'stack tg-history-list'),...record.recipients.map(entry=>{
        const status=entry.status==='sent'?'success-text small':['failed','sending','waiting','skipped'].includes(entry.status)?'warning-text small':'muted small';
        const info=append(el('div',null,'tg-history-recipient'),el('strong',entry.name),
          append(el('div',null,'tg-history-status'),text(labels[entry.status]||'Не подтверждено',status),
            entry.sentAt&&text(formatDate(entry.sentAt,true))));
        return append(el('article',null,'tg-preview-item'),info,entry.detail&&text(entry.detail));
      }));
      const card=section(record.title+' · '+date.format(new Date(record.at)),'tg-history-'+record.id,[
        record.message&&text(record.message,'tg-message'),recipients]);
      const statusRow=append(el('span',null,'tg-history-summary'),el('span',summary,'muted small'));
      if(counts.notSent){
        const continuation=button('Не отправлено '+counts.notSent,()=>continueFromHistory(record),'subtle tg-history-resume');
        continuation.disabled=sending;
        continuation.addEventListener('click',event=>event.stopPropagation());
        statusRow.append(continuation);
      }
      card.firstElementChild.append(statusRow);
      append(area,card);
    }
    if(records.length>historyLimit)append(area,button('Показать ещё',()=>{historyLimit+=6;render();},'subtle'));
    return area;
  }

  async function setMode(key){
    if(mode==='dialogs'&&(key!=='dialogs'||selectedId)){dialogListDraw=null;await direct.leave();selectedId='';}
    mode=key;render();window.scrollTo(0,0);
    if(direct.enabled())void direct.refreshStatus().then(()=>direct.refreshSummaries({force:true}));
  }
  function broadcastPage(){
    return append(el('div',null,'stack'),broadcast(),section('История рассылок','tg-broadcast-history',[history()]));
  }
  function page(){
    const navigation=el('div',null,'tg-tabs');
    for(const [key,label] of [['dialogs','Чаты'],['broadcast','Рассылка']]){
      const tab=button(label,()=>setMode(key),mode===key?'primary':'subtle');
      if(key==='dialogs'){
        unreadBadge=el('span',null,'tg-tab-unread');unreadBadge.setAttribute('aria-live','polite');tab.append(unreadBadge);drawUnreadTotal();
      }
      tab.setAttribute('aria-pressed',String(mode===key));navigation.append(tab);
    }
    if(direct.enabled())queueMicrotask(()=>void direct.refreshStatus());
    const content=mode==='broadcast'?broadcastPage():dialogs();
    const chat=content.classList.contains('tg-active-chat');
    return append(el('div',null,'stack tg-page'+(chat?' tg-page-chat':'')),!chat&&append(el('div',null,'page-title'),el('h1','TG')),navigation,content);
  }
  return {page,addressing,resetChats,openChat,editGroup,connectionPanel:direct.connectionPanel};
}
