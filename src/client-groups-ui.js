import {editClient,saveClientCity} from './core.js';
import {normalizeClientCity} from './client-details.js';
import {inlineSelect} from './inline-select.js';
import {CLIENT_GROUP_CATEGORIES,partnerAudienceGroups} from './partner-access.js';
import {broadcastGroups} from './telegram-groups.js';

const tariffForGroup={
  'tariff-belgrade-group':'belgrade','tariff-personal-gym':'personal-gym','tariff-personal-outside':'personal-outside',
  'tariff-online-basic':'online','tariff-online-premium':'coaching','tariff-trainingpeaks':'trainingpeaks','tariff-gym-plan':'gym'
};
const tariffCategory=key=>['local','online','plan'].includes(key);
const sorted=clients=>clients.sort((a,b)=>a.name.localeCompare(b.name,'ru'));
const format=client=>client.currentFormat||client.format||'Уточнить';

export function createClientGroupsUI({state,el,append,button,text,field,input,select,section,modal,commit,openClient,
  openTariffs,openClients,editSavedGroup,canManage}){
  const guard=()=>{if(!canManage())throw Error('Группы клиентов настраивает суперадмин');};

  function editClassification(category){
    guard();
    const city=category==='city';
    modal(city?'Изменить город':'Изменить формат',(form,enable)=>{
      const current=state(),clients=sorted(Object.values(current.clients).filter(client=>client.role==='Клиент'&&!client.mergedInto&&client.status==='Активный'));
      const picker=inlineSelect(form.ownerDocument,[['','Выбрать клиента'],...clients.map(client=>[client.id,client.name])],'','Клиент',{search:'Фамилия или имя'});
      const cityInput=input('text','','Например, Белград');cityInput.maxLength=120;
      const usual=select([['','Выбрать формат'],'Очно','Дистанционно'],'');
      const temporary=select([['','Без временного изменения'],['Очно','Временно очно'],['Дистанционно','Временно онлайн']],'');
      const controls=append(el('div',null,'stack'),city?field('Основной город',cityInput):field('Обычный формат',usual),
        !city&&field('Формат сейчас',temporary));
      let expected;
      function refresh(){
        const client=state().clients[picker.value];
        controls.hidden=!client;
        expected=client&&(city?normalizeClientCity(client.profile?.city):[client.format,client.currentFormat]);
        cityInput.value=client?normalizeClientCity(client.profile?.city):'';
        usual.value=client&&['Очно','Дистанционно'].includes(client.format)?client.format:'';
        temporary.value=client?.currentFormat||'';
        updateEnabled();
      }
      const updateEnabled=()=>enable(Boolean(picker.value&&(city||usual.value)));
      picker.element.addEventListener('change',refresh);usual.addEventListener('change',updateEnabled);
      append(form,picker.field,controls);refresh();
      return ()=>commit(s=>{
        guard();
        const client=s.clients[picker.value];
        if(!client||client.role!=='Клиент'||client.mergedInto||client.status!=='Активный')throw Error('Карточка клиента изменилась');
        const actual=city?normalizeClientCity(client.profile?.city):[client.format,client.currentFormat];
        if(JSON.stringify(actual)!==JSON.stringify(expected))throw Error('Данные клиента изменились. Выбери клиента заново');
        if(city)return saveClientCity(s,client.id,cityInput.value);
        if(!['Очно','Дистанционно'].includes(usual.value))throw Error('Выбери формат');
        return editClient(s,client.id,{format:usual.value,currentFormat:temporary.value||null});
      });
    });
  }

  function panel(){
    guard();
    const current=state(),groups=partnerAudienceGroups(current),saved=new Map(broadcastGroups(current).map(group=>['audience-'+group.id,group]));
    const people=ids=>sorted([...new Set(ids)].map(id=>current.clients[id]).filter(Boolean));
    const member=(client,category)=>{
      const detail=category==='city'?format(client):category==='format'?normalizeClientCity(client.profile?.city)||'Город не указан':
        category==='all'?[normalizeClientCity(client.profile?.city)||'Город не указан',format(client)].join(' · '):'';
      const subtitle=client.status!=='Активный'?client.status:client.engagement==='occasional'?'Разово':detail;
      const target=category==='city'?'profile':tariffCategory(category)?'tariffs':undefined;
      return append(button('',()=>openClient(client.id,target),'client-group-member'),
        append(el('span',null,'client-group-member-name'),el('strong',client.name),subtitle&&text(subtitle)),el('span','›','muted'));
    };
    const list=(clients,category)=>append(el('div',null,'client-group-members'),...clients.map(client=>member(client,category)),
      !clients.length&&text('Группа пока пуста.'));
    function groupFold(group){
      const members=people(group.clientIds),stored=saved.get(group.id),active=new Set(group.clientIds);
      const inactive=stored?people(stored.clientIds.filter(id=>!active.has(id))):[];
      const count=stored&&stored.clientIds.length!==members.length?members.length+' / '+stored.clientIds.length:String(members.length);
      const manage=stored?button('Изменить состав',()=>editSavedGroup(stored),'subtle'):
        tariffCategory(group.category)?button('Управлять тарифами',()=>openTariffs(tariffForGroup[group.id]),'subtle'):
        group.category==='all'?button('Клиенты',openClients,'subtle'):null;
      const fold=section(group.title+' · '+count,'admin-client-group-'+group.id,[
        manage,group.category==='all'&&text('Клиенты со статусом «Активный», включая разовые.'),
        stored&&stored.clientIds.length!==members.length&&text('Активные / сохранённые участники'),
        list(members,group.category),inactive.length&&section('Остальные в списке · '+inactive.length,'admin-client-group-inactive-'+group.id,[list(inactive,group.category)])
      ]);
      fold.classList.add('client-group-detail');
      return fold;
    }
    const categories=CLIENT_GROUP_CATEGORIES.map(({key,title,description})=>{
      const entries=groups.filter(group=>group.category===key);
      const action=key==='city'||key==='format'?button(key==='city'?'Изменить город':'Изменить формат',()=>editClassification(key),'subtle'):null;
      return section(title,'admin-client-groups-'+key,[text(description),action,...entries.map(groupFold),
        !entries.length&&text('Списки пока не созданы.')]);
    });
    const used=new Set(Object.values(current.partners||{}).flatMap(partner=>partner.access?.groupIds||[]));
    const legacy=groups.filter(group=>group.category==='legacy'&&used.has(group.id));
    return append(el('div',null,'stack client-groups-panel'),groupFold(groups.find(group=>group.category==='all')),...categories,
      legacy.length&&section('Прежние правила доступа','admin-client-groups-legacy',legacy.map(groupFold)));
  }
  return {panel};
}
