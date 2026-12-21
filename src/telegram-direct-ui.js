import {telegramDialogPeers,telegramUnread} from './telegram-dialogs.js';
import {TEMPLATES} from './core.js';
import {personalTelegramTemplate} from './telegram-groups.js';
import {inlineSelect} from './inline-select.js';
const mediaLabels={messagePhoto:'Фото',messageVideo:'Видео',messageVoiceNote:'Голосовое сообщение',messageAudio:'Аудио',
  messageDocument:'Документ',messageSticker:'Стикер',messageAnimation:'Анимация',messageVideoNote:'Видеосообщение',
  messageLocation:'Геопозиция',messageContact:'Контакт'};
const authFields={authorizationStateWaitPhoneNumber:['phone','Номер телефона','tel','+381…'],
  authorizationStateWaitCode:['code','Код из Telegram','text','Код'],authorizationStateWaitPassword:['password','Облачный пароль Telegram','password',''],
  authorizationStateWaitEmailAddress:['email','Электронная почта','email',''],authorizationStateWaitEmailCode:['email-code','Код из письма','text','']};

export function createDirectTelegramUI({native,state,el,append,button,row,field,input,text,modal,formatDate,render,message,service,canManage,activePage,activeConnectionPage=()=>false,onActivity=async()=>{},onSummariesChanged=()=>{}}){
  let status=null,statusRequest=null,listener=false,summaryRequest=null,summaries=new Map(),summaryAccount='',summaryPeers='',mounted=null,updateTimer=null;
  const drafts=new Map(),dirtyPeers=new Set();
  let fullRefreshNeeded=false;
  const REFRESH_INTERVAL=12000;
  const enabled=()=>Boolean(native());
  const allowed=()=>enabled()&&canManage()&&activePage();
  const connectionAllowed=()=>enabled()&&canManage()&&(activePage()||activeConnectionPage());
  const connected=()=>status?.state==='authorizationStateReady'&&Boolean(status.account?.peerId);
  const matching=client=>connected()&&client?.telegram?.accountPeerId===status.account.peerId;
  const summary=client=>matching(client)?summaries.get(client.telegram.peerId):null;
  const totalUnread=()=>connected()&&summaryAccount===status.account.peerId
    ?telegramDialogPeers(state(),status.account.peerId).reduce((total,peer)=>total+telegramUnread(summaries.get(peer)),0):null;
  const dateFor=entry=>entry?.date?formatDate(new Date(entry.date*1000).toISOString(),true):'';
  const labelFor=entry=>entry.type==='messageText'?(entry.text||'Сообщение'):[mediaLabels[entry.type]||'Вложение или служебное сообщение',entry.text].filter(Boolean).join(' · ');

  function listen(){
    if(listener||!enabled())return;
    listener=true;
    Promise.resolve(native().onUpdate(event=>{
      if(event.kind==='status'){if(connectionAllowed())void refreshStatus();return;}
      if(!allowed())return;
      if(event.kind==='reactions'){if(mounted?.client.telegram.peerId===event.peerId)mounted.updateReactions(event.messageId,event.reactions);return;}
      if(event.kind!=='chat'||!event.peerId)return;
      dirtyPeers.add(event.peerId);
      if(mounted?.client.telegram.peerId===event.peerId)void mounted.refresh();
      // Throttle instead of debounce: continuous updates must not postpone a chat refresh.
      if(updateTimer===null)updateTimer=setTimeout(()=>{
        updateTimer=null;void refreshSummaries();
      },180);
    })).catch(()=>{listener=false;});
  }

  async function refreshStatus(){
    if(!enabled()||!canManage())return;
    if(statusRequest)return statusRequest;
    statusRequest=(async()=>{
      const old=status;
      try{status=await native().status();}
      catch(error){status={available:true,state:'error',error:error.message||'Telegram не ответил'};}
      if(status.available)listen();
      if(old?.account?.peerId!==status.account?.peerId){summaries=new Map();summaryAccount='';summaryPeers='';dirtyPeers.clear();fullRefreshNeeded=true;drafts.clear();}
      if(connectionAllowed()&&(!old||old.state!==status.state||old.error!==status.error||old.account?.peerId!==status.account?.peerId))render();
      if(connected()&&allowed()&&!mounted)void refreshSummaries();
      if(connectionAllowed()&&['initializing','authorizationStateWaitTdlibParameters','authorizationStateLoggingOut','authorizationStateClosing'].includes(status.state)&&!status.error)setTimeout(()=>{if(connectionAllowed())void refreshStatus();},1200);
    })().finally(()=>{statusRequest=null;});
    return statusRequest;
  }

  async function refreshSummaries({force=false}={}){
    if(force)fullRefreshNeeded=true;
    if(!connected()||!allowed())return;
    const account=status.account.peerId;
    const peers=telegramDialogPeers(state(),account),key=peers.join(',');
    if(summaryAccount!==account||summaryPeers!==key)fullRefreshNeeded=true;
    if(summaryRequest)return summaryRequest;
    const full=fullRefreshNeeded;
    const requested=full?peers:peers.filter(peer=>dirtyPeers.has(peer));
    if(!full&&!requested.length){dirtyPeers.clear();return;}
    fullRefreshNeeded=false;
    // Keep updates arriving during a read queued for the next read.
    dirtyPeers.clear();
    summaryRequest=(async()=>{
      try{
        const values=[];
        for(let i=0;i<requested.length;i+=150){const response=await native().summaries(account,requested.slice(i,i+150));values.push(...(response.chats||[]));}
        if(!connected()||status.account.peerId!==account)return;
        const next=full?new Map():new Map(summaries);
        for(const value of values)if(requested.includes(value.peerId))next.set(value.peerId,value);
        summaries=next;
        if(full){summaryAccount=account;summaryPeers=key;}
        void onActivity(account,values).catch(()=>{});
        if(allowed())onSummariesChanged();
      }catch(error){
        if(force&&allowed())message(error.message||'Не удалось обновить Telegram',true);
        // The periodic refresh retries failed reads without a busy request loop.
      }
    })().finally(()=>{
      summaryRequest=null;
      if(allowed()&&(fullRefreshNeeded||dirtyPeers.size))void refreshSummaries();
    });
    return summaryRequest;
  }

  // Reconcile read state and recent activity even when a native event was missed
  // while Android WebView was backgrounded.
  setInterval(()=>{
    if(!allowed()||!connected())return;
    if(mounted)void mounted.refresh();
    else void refreshSummaries({force:true});
  },REFRESH_INTERVAL);

  function manualConfiguration(){
    modal('Подключить Telegram на телефоне',form=>{
      const apiId=input('text','','API ID'),apiHash=input('password','','API hash');
      apiId.autocomplete='off';apiHash.autocomplete='off';
      append(form,text('Данные приложения доступны в my.telegram.org → API development tools.'),field('API ID',apiId),field('API hash',apiHash));
      return async()=>{if(!canManage())throw Error('Раздел доступен суперадмину');
        status=await native().configure(apiId.value.trim(),apiHash.value.trim());apiHash.value='';listen();render();void refreshStatus();};
    },{saveLabel:'Подключить'});
  }

  function configurationPanel(){
    return append(el('div',null,'stack'),text('Подключи свой аккаунт Telegram на этом телефоне. После входа личные чаты доступны напрямую.'),
      button('Использовать текущее подключение',async()=>{
        if(!canManage())throw Error('Раздел доступен суперадмину');
        try{const config=await service('/telegram/device-config',{});status=await native().configure(config.apiId,config.apiHash);listen();render();void refreshStatus();}
        catch(error){message('Не удалось получить данные приложения. Можно ввести API ID и API hash вручную.',true);}
      },'primary'),button('Ввести API ID и API hash',manualConfiguration,'subtle'));
  }

  function logout(){
    modal('Выйти из Telegram на этом устройстве',form=>{
      form.append(text('Для доступа к чатам потребуется войти снова.'));
      return async()=>{if(!canManage())throw Error('Раздел доступен суперадмину');await leave();await native().logout();status={available:true,state:'authorizationStateLoggingOut'};summaries.clear();summaryAccount='';summaryPeers='';drafts.clear();render();void refreshStatus();};
    },{saveLabel:'Выйти'});
  }

  function connectionPanel(){
    if(!enabled())return null;
    queueMicrotask(()=>void refreshStatus());
    if(status&&['initializing','authorizationStateWaitTdlibParameters','authorizationStateLoggingOut','authorizationStateClosing'].includes(status.state)&&!status.error)setTimeout(()=>{if(connectionAllowed())void refreshStatus();},1200);
    if(!status)return text('Проверяю прямое подключение Telegram…');
    if(!status.available){const link=el('a','Скачать установщик','subtle');link.href='https://github.com/troglobiont/the-trail-clients/releases/latest/download/THE-TRAIL-Clients-Android.apk';return append(el('div',null,'stack'),text('Для прямого Telegram установи новый Android APK.'),link);}
    if(connected()){queueMicrotask(()=>void refreshSummaries());return append(el('div',null,'tg-direct-account'),append(el('div'),el('strong',status.account.displayName||'Telegram'),text('Telegram · напрямую')),
      button('Выйти',logout,'subtle'));}
    if(status.state==='not-configured'||status.state==='authorizationStateWaitTdlibParameters'&&status.error)return configurationPanel();
    const auth=authFields[status.state];
    if(auth){const [step,label,type,placeholder]=auth,value=input(type,'',placeholder);value.autocomplete='off';
      return append(el('div',null,'stack'),status.error&&text(status.error,'warning-text small'),field(label,value),button('Продолжить',async()=>{
        if(!canManage())throw Error('Раздел доступен суперадмину');
        status=await native().authenticate(step,value.value);value.value='';render();void refreshStatus();
      },'primary'),button('Обновить состояние',refreshStatus,'subtle'));
    }
    const explanation=status.state==='authorizationStateWaitRegistration'?'Войди в существующий аккаунт Telegram.':status.state==='authorizationStateWaitPremiumPurchase'?'Telegram требует дополнительного подтверждения в официальном клиенте.':status.error||'Соединяюсь с Telegram…';
    return append(el('div',null,'stack'),text(explanation),button('Проверить подключение',refreshStatus,'subtle'));
  }

  async function leave(){
    mounted?.dispose();mounted=null;
    clearTimeout(updateTimer);updateTimer=null;
    if(connected())try{await native().closeChat();}catch{}
  }

  function chatPanel(client,openSettings){
    mounted?.dispose();mounted=null;
    if(!enabled())return null;
    if(!status||!connected())return append(el('div',null,'stack'),text('Подключи Telegram в разделе «Агент и Telegram» общих настроек.'),button('Подключить Telegram',openSettings,'subtle'));
    if(!matching(client))return text('Telegram подключён под другим аккаунтом. Проверь привязку клиента.','warning-text small');
    const area=el('div',null,'stack tg-direct-chat'),list=el('div',null,'tg-message-list'),indicator=text('Загружаю переписку…');
    const draft=el('textarea');draft.rows=2;draft.maxLength=4096;draft.placeholder='Сообщение';draft.setAttribute('aria-label','Сообщение');draft.value=drafts.get(client.id)||'';
    draft.addEventListener('input',()=>drafts.set(client.id,draft.value));
    const messages=new Map(),reactionsDuringLoad=new Map();let loading=false,sending=false,hasMore=true,followLatest=true,refreshPending=false,refreshTimer=null,olderTimer=null,historyRetryAt=0;
    const current=()=>{const linked=state().clients[client.id];return allowed()&&area.isConnected&&mounted?.area===area&&matching(linked)&&linked.telegram.peerId===client.telegram.peerId;};
    function reactionRow(entry){
      const reactions=Array.isArray(entry.reactions)?entry.reactions.filter(reaction=>reaction?.emoji&&reaction.count>0):[];
      if(!reactions.length)return null;
      return append(el('div',null,'tg-reactions'),...reactions.map(reaction=>{
        const badge=el('span',null,'tg-reaction'+(reaction.chosen?' tg-reaction-mine':''));
        badge.setAttribute('aria-label',(reaction.chosen?'Твоя реакция: ':'Реакция: ')+reaction.emoji+' · '+reaction.count);
        badge.title=(reaction.chosen?'Твоя реакция: ':'Реакция: ')+(reaction.kind==='custom'?'Пользовательский эмодзи':reaction.emoji);
        return append(badge,el('span',reaction.emoji),reaction.count>1&&el('span',String(reaction.count),'tg-reaction-count'));
      }));
    }
    function openReactionPicker(entry){
      if(!current()||entry.status!=='sent'||typeof native()?.reactionOptions!=='function'||document.querySelector('dialog[open]'))return;
      modal('Реакция',form=>{
        const resultArea=el('div',null,'stack'),notice=text('Загружаю реакции…');
        resultArea.append(notice);form.append(resultArea);
        let choosing=false;
        const active=()=>current()&&form.isConnected&&form.closest('dialog')?.open;
        const close=()=>form.closest('dialog')?.close();
        const optionButton=option=>{
          const choice=button(option.emoji,async()=>{
            if(!active()||choosing)return;
            choosing=true;
            try{
              const result=await native().setReaction(client.telegram.accountPeerId,client.telegram.peerId,entry.id,option.emoji,!option.chosen);
              if(current())updateReactions(entry.id,result.reactions||[]);
              if(active())close();
            }catch(error){if(active())notice.textContent=error.message||'Telegram не подтвердил реакцию';}
            finally{choosing=false;}
          },'tg-reaction-choice'+(option.chosen?' tg-reaction-selected':''));
          choice.setAttribute('aria-label',(option.chosen?'Убрать реакцию ':'Поставить реакцию ')+option.emoji);
          choice.setAttribute('aria-pressed',String(option.chosen));return choice;
        };
        if(entry.text)form.append(button('Скопировать текст',async()=>{
          try{await navigator.clipboard.writeText(entry.text);}
          catch{
            const copy=el('textarea');copy.value=entry.text;form.append(copy);copy.select();
            const copied=document.execCommand?.('copy');copy.remove();if(!copied)throw Error('Не удалось скопировать текст');
          }
          close();message('Текст скопирован');
        },'subtle'));
        void native().reactionOptions(client.telegram.accountPeerId,client.telegram.peerId,entry.id).then(response=>{
          if(!active())return;
          const options=Array.isArray(response.options)?response.options:[];
          if(!options.length){notice.textContent='Для этого сообщения реакции недоступны.';return;}
          notice.textContent='';
          const first=append(el('div',null,'tg-reaction-picker'),...options.slice(0,7).map(optionButton));
          resultArea.insertBefore(first,notice);
          if(options.length>7)resultArea.insertBefore(append(el('details',null,'tg-reaction-more'),el('summary','Ещё'),append(el('div',null,'tg-reaction-picker'),...options.slice(7).map(optionButton))),notice);
        }).catch(error=>{if(active())notice.textContent=error.message||'Не удалось получить реакции Telegram';});
      },{saveLabel:null,cancelLabel:'Закрыть'});
    }
    function messageBubble(entry){
      const bubble=append(el('article',null,'tg-direct-message '+(entry.outgoing?'out':'in')),
        el('div',labelFor(entry),'tg-message'),reactionRow(entry),text(dateFor(entry)+(entry.outgoing?(entry.status==='pending'?' · отправляется':entry.status==='failed'?' · ошибка':entry.read?' · прочитано':' · отправлено'):''),'tg-message-meta'));
      bubble.dataset.messageId=entry.id;
      if(entry.status!=='sent'||typeof native()?.reactionOptions!=='function')return bubble;
      bubble.classList.add('tg-reaction-target');bubble.tabIndex=0;bubble.setAttribute('aria-haspopup','dialog');
      let timer=null,startX=0,startY=0;
      const cancel=()=>{if(timer!==null)clearTimeout(timer);timer=null;};
      const show=()=>{cancel();if(bubble.isConnected)openReactionPicker(entry);};
      bubble.addEventListener('pointerdown',event=>{if(event.button!==0||!event.isPrimary)return;cancel();startX=event.clientX;startY=event.clientY;timer=setTimeout(show,500);});
      bubble.addEventListener('pointermove',event=>{if(Math.abs(event.clientX-startX)>10||Math.abs(event.clientY-startY)>10)cancel();});
      for(const event of ['pointerup','pointercancel','pointerleave'])bubble.addEventListener(event,cancel);
      bubble.addEventListener('contextmenu',event=>{event.preventDefault();show();});
      bubble.addEventListener('keydown',event=>{if(['Enter',' ','ContextMenu'].includes(event.key)||(event.shiftKey&&event.key==='F10')){event.preventDefault();show();}});
      return bubble;
    }
    const nearLatest=()=>list.scrollTop+list.clientHeight>=list.scrollHeight-40;
    const nearBeginning=()=>list.scrollTop<=80;
    const fits=()=>list.scrollHeight<=list.clientHeight+1;
    let measuredHeight=0,measuredScrollHeight=0;
    const measure=()=>{measuredHeight=list.clientHeight;measuredScrollHeight=list.scrollHeight;};
    list.addEventListener('scroll',()=>{
      if(measuredHeight===list.clientHeight&&measuredScrollHeight===list.scrollHeight){
        followLatest=nearLatest();
        requestOlder();
      }
    });
    const resizeObserver=typeof ResizeObserver==='function'?new ResizeObserver(()=>{
      if(!current())return;
      if(followLatest)list.scrollTop=list.scrollHeight;
      measure();
      requestOlder();
    }):null;
    resizeObserver?.observe(list);
    const sortedMessages=()=>[...messages.values()].sort((a,b)=>a.date-b.date||(BigInt(a.id)<BigInt(b.id)?-1:1));
    function draw({scroll=followLatest}={}){
      const oldTop=list.scrollTop,top=list.getBoundingClientRect().top;
      const anchor=!scroll&&[...list.children].find(node=>node.getBoundingClientRect().bottom>top);
      const offset=anchor?anchor.getBoundingClientRect().top-top:0;
      list.replaceChildren(...sortedMessages().map(messageBubble));
      if(scroll)list.scrollTop=list.scrollHeight;
      else if(anchor){
        const match=[...list.children].find(node=>node.dataset.messageId===anchor.dataset.messageId);
        if(match)list.scrollTop+=match.getBoundingClientRect().top-list.getBoundingClientRect().top-offset;
        else list.scrollTop=oldTop;
      }
      followLatest=nearLatest();measure();
    }
    function updateReactions(id,reactions){
      if(!current()||!id||!Array.isArray(reactions))return;
      if(loading)reactionsDuringLoad.set(id,reactions);
      const entry=messages.get(id);
      if(!entry)return;
      messages.set(id,{...entry,reactions});
      draw();
    }
    function putMessage(entry){
      if(reactionsDuringLoad.has(entry.id))entry={...entry,reactions:reactionsDuringLoad.get(entry.id)};
      const changed=JSON.stringify(messages.get(entry.id))!==JSON.stringify(entry);
      messages.set(entry.id,entry);
      return changed;
    }
    const oldestMessage=()=>[...messages.values()].filter(item=>BigInt(item.id)>0n).reduce((first,item)=>!first||BigInt(item.id)<BigInt(first.id)?item:first,null);
    async function fetchOlder(){
      const first=oldestMessage();
      if(!first){hasMore=false;return false;}
      const response=await native().history(client.telegram.accountPeerId,client.telegram.peerId,first.id);
      if(!current())return false;
      const previousCount=messages.size;
      let changed=false;
      for(const entry of response.messages||[])changed=putMessage(entry)||changed;
      hasMore=Boolean(response.hasMore)&&messages.size>previousCount;
      return changed;
    }
    function requestOlder(){
      if(!current()||loading||!messages.size||!hasMore||!nearBeginning()||Date.now()<historyRetryAt||olderTimer!==null)return;
      olderTimer=setTimeout(()=>{olderTimer=null;if(nearBeginning()&&hasMore)void load(true);},100);
    }
    function requestRefresh(){
      if(!current())return;
      if(loading){refreshPending=true;return;}
      if(refreshTimer===null)refreshTimer=setTimeout(()=>{refreshTimer=null;void load();},180);
    }
    async function load(older=false){
      if(!current())return;
      if(loading){if(!older)refreshPending=true;return;}
      loading=true;list.setAttribute('aria-busy','true');reactionsDuringLoad.clear();
      try{
        let changed=false,scroll=followLatest;
        if(older){
          changed=await fetchOlder();
          scroll=fits();
        }else{
          const response=await native().history(client.telegram.accountPeerId,client.telegram.peerId,'');
          if(!current())return;
          const incoming=response.messages||[];
          const last=incoming.filter(entry=>entry.status==='sent').sort((a,b)=>b.date-a.date)[0];
          if(last)void onActivity(client.telegram.accountPeerId,[{peerId:client.telegram.peerId,last}]).catch(()=>{});
          // The newest page is authoritative. Keep already loaded older pages and remove messages deleted from this page.
          const min=incoming.length?incoming.reduce((n,item)=>BigInt(item.id)<n?BigInt(item.id):n,BigInt(incoming[0].id)):0n;
          const first=oldestMessage(),incomingIds=new Set(incoming.map(entry=>entry.id));
          const hadOlder=first&&BigInt(first.id)<min;
          for(const [id,item] of messages){
            if(!incoming.length||(item.status==='pending'||BigInt(id)>=min)&&!incomingIds.has(id)){
              messages.delete(id);changed=true;
            }
          }
          for(const entry of incoming)changed=putMessage(entry)||changed;
          if(!first||!incoming.length||!hadOlder&&(hasMore||min<BigInt(first.id)))hasMore=Boolean(response.hasMore)&&messages.size>0;
          scroll=followLatest;
        }
        if(!current())return;
        indicator.textContent=messages.size?'':'Переписка пока пуста.';
        if(changed||!list.childElementCount)draw({scroll});
      }catch(error){
        if(current()){
          if(older)historyRetryAt=Date.now()+5000;
          indicator.textContent=error.message||'Не удалось загрузить переписку';
        }
      }finally{
        loading=false;list.setAttribute('aria-busy','false');reactionsDuringLoad.clear();
        if(refreshPending){refreshPending=false;requestRefresh();}
        requestOlder();
      }
    }
    const shortName=client.telegramAddressing?.shortName?.trim();
    const templateOptions=[['','Заготовка'],...TEMPLATES.map(value=>[value,value]),
      ...(shortName?TEMPLATES.map(value=>{const personal=personalTelegramTemplate(value,shortName);return [personal,personal];}):[])];
    const template=inlineSelect(document,templateOptions,'','Заготовка');
    template.element.addEventListener('change',()=>{
      if(!template.value)return;
      draft.value=(draft.value.trim()?draft.value.trimEnd()+'\n':'')+template.value;
      drafts.set(client.id,draft.value);template.set('');draft.focus();
    });
    const sendNotice=text('','warning-text small tg-chat-indicator');
    sendNotice.setAttribute('role','status');
    let restoreDraftFocus=false;
    const sendButton=button('Отправить',async()=>{
      const keepFocus=restoreDraftFocus||document.activeElement===draft;
      restoreDraftFocus=false;
      if(!current()||sending)return;
      const value=draft.value;if(!value.trim())return;
      if(keepFocus)draft.focus({preventScroll:true});
      sending=true;sendButton.textContent='Отправляю…';sendNotice.textContent='';
      // Clear only the submitted text, allowing the next message to be typed while TDLib responds.
      drafts.delete(client.id);draft.value='';
      try{
        const response=await native().sendText(client.telegram.accountPeerId,client.telegram.peerId,value);
        if(!response.message)throw Error('Telegram не вернул сообщение');
        if(current()){messages.set(response.message.id,response.message);indicator.textContent='';draw({scroll:true});requestRefresh();}
      }catch(error){
        const linked=state().clients[client.id];
        if(matching(linked)&&linked.telegram.peerId===client.telegram.peerId){
          const next=drafts.get(client.id),restored=value+(next?'\n'+next:'');
          drafts.set(client.id,restored);
          if(current())draft.value=restored;
        }
        if(current()){
          sendNotice.textContent=(error.message||'Отправка не подтверждена')+' Проверь переписку перед повтором.';
          requestRefresh();
        }
      }finally{sending=false;sendButton.textContent='Отправить';}
    },'primary');
    // The keyboard must stay open until the click completes. Otherwise the chat changes height between pointer down and up.
    const keepKeyboard=event=>{
      if(event.button===0&&document.activeElement===draft){restoreDraftFocus=true;event.preventDefault();}
    };
    sendButton.addEventListener('pointerdown',event=>{restoreDraftFocus=false;keepKeyboard(event);});
    sendButton.addEventListener('mousedown',keepKeyboard);
    sendButton.addEventListener('pointercancel',()=>{restoreDraftFocus=false;});
    append(area,list,indicator,append(el('div',null,'tg-direct-compose'),sendNotice,draft,
      append(el('div',null,'tg-direct-compose-actions'),template.element,sendButton)));
    indicator.classList.add('tg-chat-indicator');
    mounted={area,client,refresh:requestRefresh,updateReactions,dispose:()=>{resizeObserver?.disconnect();clearTimeout(refreshTimer);clearTimeout(olderTimer);}};
    queueMicrotask(()=>void load());
    return area;
  }

  return {enabled,connected,matching,summary,totalUnread,labelFor,dateFor,connectionPanel,chatPanel,leave,refreshStatus,refreshSummaries,refreshChat:()=>mounted?.refresh()};
}
