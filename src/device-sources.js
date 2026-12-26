const providers = {
  polar: {name:'Polar Flow', login:'https://flow.polar.com/oauth2/authorization'},
  suunto: {name:'Suunto App', login:'https://cloudapi-oauth.suunto.com/oauth/authorize'}
};

export function authorizationLink(provider, value) {
  const url = new URL(value);
  if (!Object.hasOwn(providers,provider) || url.origin+url.pathname!==providers[provider].login ||
      url.username || url.password || url.hash || !url.searchParams.has('state')) {
    throw Error('Не удалось проверить ссылку подключения.');
  }
  return url.href;
}

const lastUpdate = new Intl.DateTimeFormat('ru-RU', {
  day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'
});

function status(source) {
  if (!source.enabled) return 'Импорт приостановлен';
  if (!source.connected) return 'Не подключён';
  if (source.issue==='polar_reauthorization_required') return 'Нужно подключить заново';
  if (source.issue==='polar_consent_required') return 'Проверь разрешения в Polar Flow';
  if (source.issue) return 'Ошибка импорта · повторим автоматически';
  return 'Подключён';
}

export function deviceSourcesPanel({client,allowed,read,authorize,clientName,el,append,button,row,text,section,modal}) {
  const body=el('div',null,'stack');
  const panel=client?section('Синхронизация аккаунтов','settings-device-sources',[body]):body;
  const notice=text('');
  notice.setAttribute('role','status');
  let request=0;
  const current=()=>panel.isConnected&&allowed();

  async function connect(source) {
    if(!current())return;
    const result=await authorize(source.provider);
    if(!current())return;
    const link=el('a','Открыть '+providers[source.provider].name,'inline-link');
    link.href=authorizationLink(source.provider,result.url);
    link.target='_blank';
    link.rel='noopener noreferrer';
    notice.replaceChildren(link,text('После авторизации вернись сюда и нажми «Обновить».'));
    link.click();
  }

  function confirmConnection(source) {
    const name=providers[source.provider].name;
    if(!source.connected)return connect(source);
    modal('Подключить '+name+' заново?',form=>{
      form.append(text('Используй тот же аккаунт. Подтверждение в сервисе заменит действующее подключение.'));
      return ()=>connect(source);
    },{saveLabel:'Продолжить'});
  }

  function sourceCard(source) {
    const name=providers[source.provider].name;
    const title=name+' · '+status(source);
    const details=el('div',null,'stack');
    if(source.lastSuccess)details.append(text('Последнее обновление · '+lastUpdate.format(new Date(source.lastSuccess))));
    if(source.connected||!source.enabled)details.append(button(source.enabled?'Приостановить импорт':'Возобновить импорт',
      ()=>refresh({provider:source.provider,enabled:!source.enabled}),'subtle'));
    if(source.enabled)details.append(button(source.connected?'Подключить заново':'Подключить',
      ()=>confirmConnection(source),source.connected?'subtle':'primary'));
    return section(title,'device-source-'+source.provider,[details]);
  }

  function render({clientId,sources}) {
    if(!Array.isArray(sources)||!clientId||client&&clientId!==client.id)throw Error('Подключение недоступно.');
    const list=sources.filter(source=>Object.hasOwn(providers,source.provider));
    const cards=list.map(sourceCard);
    const refreshButton=button('Обновить',()=>refresh(),'subtle');
    const actions=row(refreshButton);
    if(!client){
      const available=list.filter(source=>!source.enabled||!source.connected);
      actions.prepend(button('+ Добавить источник',()=>modal('Добавить источник',form=>{
        form.append(text('Доступ только для '+clientName(clientId)+'.'));
        if(!available.length)form.append(text('Polar Flow и Suunto App уже подключены.'));
        for(const source of available)form.append(button(providers[source.provider].name,async()=>{
          form.closest('dialog').close();
          if(!source.enabled)await refresh({provider:source.provider,enabled:true});
          else await connect(source);
        },'subtle'));
      },{saveLabel:null,closeInHeader:true}),'primary'));
    }
    body.replaceChildren(...(client?[]:[text('Доступ только для '+clientName(clientId))]),actions,notice,...cards);
  }

  async function refresh(change) {
    if(!current())return;
    const version=++request;
    body.replaceChildren(text('Проверяю подключения…'));
    notice.textContent='';
    try {
      const data=await read(change);
      if(version===request&&current())render(data);
    }catch(error){
      if(version!==request||!current())return;
      if(client&&error.status===403){panel.remove();return;}
      const message=error.status===409?'Идёт синхронизация. Повтори через минуту.':
        error.status===403?'Нет доступа к подключениям.':'Проверь подключение к облаку и попробуй ещё раз.';
      body.replaceChildren(text(message),button('Повторить',()=>refresh(),'subtle'));
    }
  }
  queueMicrotask(()=>refresh());
  return panel;
}
