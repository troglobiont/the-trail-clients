import {canonicalTrainingLocation} from './training-venues.js';
import {localDate} from './model-utils.js';
import {failedTelegramAttempt,sameTelegramDestination} from './telegram-delivery.js';

export function cancellationText(event, date, time, comment) {
  const title=event.kind==='group'?'Групповая тренировка отменена':'Персональная тренировка отменена';
  const place=canonicalTrainingLocation(event.location).trim().replace(/\s+/gu,' ').slice(0,180);
  return [title+'.', [date,time,place].filter(Boolean).join(' · '), comment.trim()].filter(Boolean).join('\n');
}

export async function notifyCancellation({connectionForSend,sendOperation,state,event,recipients,body}) {
  const results=[];
  const peers=new Map();
  let status,connectionError;
  try{status=await connectionForSend('tdlib');}
  catch(error){connectionError=error.message;}
  for(const {client,binding,attempt} of recipients){
    let error,delivery=attempt;
    if(!sameTelegramDestination(state().clients[client.id]?.telegram,binding))
      error='Привязка Telegram изменилась';
    else if(!status?.connected||status.transport!=='tdlib')
      error=connectionError||'Подключи Telegram через Настройки → Агент и Telegram';
    else if(!binding.accountPeerId||binding.accountPeerId!==status.account?.peerId)
      error='Проверь привязку к подключённому аккаунту Telegram';
    else {
      if(!peers.has(binding.peerId)){
        const identity=JSON.stringify([event.id,Date.parse(event.start),binding.peerId]);
        const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(identity)));
        const key='message-cancel-'+Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('');
        const operation={key,transport:'tdlib',kind:'training-cancellation',peerId:binding.peerId,
          accountPeerId:binding.accountPeerId,text:body};
        try{
          await sendOperation(operation,{resumeOnly:attempt?.key===key&&attempt.delivery!=='not-sent'});
          peers.set(binding.peerId,{error:null,attempt:null});
        }catch(failure){
          peers.set(binding.peerId,{error:failure.message||'Telegram не подтвердил отправку',
            attempt:failedTelegramAttempt(operation,attempt,failure)});
        }
      }
      ({error,attempt:delivery}=peers.get(binding.peerId));
    }
    results.push({client,binding,error,attempt:delivery});
  }
  return results;
}

export function createScheduleCancellation({state,canNotifyTelegram,connectionForSend,sendOperation,roleContext,el,append,text,button,field,input,modal,
    formatDate,timeRange,message,recipientsFor}) {
  function report(results, unavailable, body, retry){
    const failed=results.filter(item=>item.error);
    const delivered=results.length-failed.length;
    modal('Тренировка отменена',form=>{
      form.append(text('Telegram подтвердил отправку: '+delivered+' из '+results.length+'.'));
      if(failed.length)form.append(text('Требуется проверка'),...failed.map(({client,error})=>text(client.name+' · '+error)));
      if(unavailable.length)form.append(text('Без привязки к Telegram'),...unavailable.map(client=>text(client.name)));
      if(failed.length||unavailable.length){
        const copy=el('textarea');copy.value=body;copy.readOnly=true;copy.rows=4;
        form.append(field('Текст уведомления',copy));
      }
      if(failed.length)form.append(button('Повторить неподтверждённые',async()=>{
        const retried=await retry(failed);
        results=[...results.filter(item=>!item.error),...retried];
        report(results,unavailable,body,retry);
      },'subtle'));
    },{saveLabel:null,cancelLabel:'Готово'});
  }

  return function cancelTraining(event,cancel,onCancelled){
    const group=event.kind==='group';
    const day=formatDate(localDate(new Date(event.start))),time=timeRange(event);
    const mayNotify=roleContext().role==='superadmin'&&Date.parse(event.start)>Date.now();
    const clients=mayNotify?recipientsFor(event):[];
    const available=clients.filter(client=>client.telegram?.peerId);
    const unavailable=clients.filter(client=>!client.telegram?.peerId);
    const connected=canNotifyTelegram?.();
    let results,body;
    const retry=recipients=>{
      if(roleContext().role!=='superadmin')throw Error('Уведомления об отмене отправляет суперадмин');
      return notifyCancellation({connectionForSend,sendOperation,state,event,recipients,body});
    };

    modal(group?'Отменить групповую тренировку':'Отменить тренировку',form=>{
      const includeComment=input('checkbox');
      const comment=el('textarea',null,'cancellation-comment');comment.rows=2;comment.maxLength=300;
      comment.setAttribute('aria-label','Комментарий к отмене');
      const commentText=()=>includeComment.checked?comment.value.trim():'';
      const notify=input('checkbox');
      const label=group?'Уведомить участников в Telegram':clients.length?'Уведомить в Telegram · '+clients[0].name:'Уведомить в Telegram';
      notify.disabled=!available.length||!connected;
      const audience=el('div',null,'stack cancellation-audience');
      const statuses=el('details',null,'fold');
      const list=el('div',null,'fold-body cancellation-recipients');
      const count=el('summary');
      const choices=available.map(client=>{
        const check=input('checkbox');check.checked=true;
        if(group)list.append(append(el('label',null,'checkbox'),check,el('span',client.name)));
        return {check,client,binding:{...client.telegram}};
      });
      if(group)for(const client of unavailable)list.append(text(client.name+' · Нет привязки'));
      const preview=text('','cancellation-preview muted small');
      const update=()=>{
        count.textContent='Получатели · '+choices.filter(({check})=>check.checked).length+' из '+clients.length;
        comment.hidden=!includeComment.checked;
        audience.hidden=!notify.checked;
        preview.textContent=cancellationText(event,day,time,commentText());
      };
      audience.append(...[group&&append(statuses,count,list),preview].filter(Boolean));
      form.append(text([day,time,canonicalTrainingLocation(event.location)].filter(Boolean).join(' · ')),
        text('Встреча будет убрана из расписания и Google Календаря.'),
        append(el('label',null,'checkbox'),includeComment,el('span','Комментарий к отмене')),comment);
      if(mayNotify){
        form.append(append(el('label',null,'checkbox'),notify,el('span',label)),audience);
        if(!notify.disabled)form.append(text('Сообщение отправится после подтверждения отмены.'));
        else form.append(text(!clients.length
          ? group?'Для этой встречи в календаре спортсменов не найдены участники.':'Уточни клиента в карточке тренировки.'
          :!available.length?'У получателей нет привязки к Telegram.':'Подключи Telegram через Настройки → Агент и Telegram.'));
      }
      for(const control of [notify,includeComment,comment,...choices.map(({check})=>check)])control.addEventListener('input',update);
      update();
      return async()=>{
        const chosen=notify.checked?choices.filter(({check})=>check.checked):[];
        if(notify.checked&&!chosen.length)throw Error('Выбери хотя бы одного получателя');
        const note=commentText();
        body=cancellationText(event,day,time,note);
        await cancel(note);
        if(chosen.length)results=await retry(chosen);
      };
    },{saveLabel:'Отменить',saveClass:'danger',cancelLabel:'Назад',actionsClass:'calendar-action-row',onSaved:()=>{
      onCancelled();
      if(results)report(results,unavailable,body,retry);
      else message('Тренировка отменена');
    }});
  };
}
