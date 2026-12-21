const account=binding=>binding?.accountPeerId||null;

export function sameTelegramDestination(binding,attempt){
  return Boolean(binding?.peerId)&&(!attempt.peerId||binding.peerId===attempt.peerId&&account(binding)===account(attempt));
}

export function prepareTelegramAttempt(previous,binding,{key,text,taskId,kind,transport}){
  if(!binding?.peerId)throw Error('Сначала привяжи переписку');
  if(previous&&!sameTelegramDestination(binding,previous))throw Error('Получатель изменился. Сначала закрой предыдущую попытку');
  const retry=previous?.text===text&&previous.kind===kind;
  if(previous&&!retry&&previous.delivery!=='not-sent')
    throw Error('Сначала проверь предыдущую попытку отправки');
  return {key:retry?previous.key:key,text,taskId:retry?previous.taskId:taskId,...(kind&&{kind}),...(transport&&{transport}),
    peerId:binding.peerId,accountPeerId:account(binding),delivery:'unknown'};
}

// A previously uncertain request must finish through the same transport.
export function requiredTelegramTransport(previous,{text,kind,operationKey,recipientTransport,recipientStatus}={}){
  const same=previous&&previous.text===text&&previous.kind===kind&&(!operationKey||previous.key===operationKey);
  if(same&&previous.delivery!=='not-sent')return previous.transport||'service';
  if(same&&previous.delivery==='not-sent')return undefined;
  if(recipientTransport)return recipientTransport;
  if(recipientStatus&&recipientStatus!=='waiting')return 'service';
  return undefined;
}

export function nativeTelegramFailure(result){
  const error=Error('Telegram не подтвердил отправку');
  error.telegramDelivery=result?.delivery==='not-sent'?'not-sent':'unknown';
  error.telegramReason=['native-missing','native-pending','native-rejected'].includes(result?.reason)?result.reason:'native-pending';
  if(Number.isInteger(result?.code))error.telegramCode=result.code;
  return error;
}

export function failedTelegramAttempt(operation,previous,error){
  if(operation.transport==='tdlib'){
    return {...operation,delivery:error.telegramDelivery==='not-sent'?'not-sent':'unknown',reason:error.telegramReason||'native-pending',
      ...(error.telegramCode?{code:error.telegramCode}:{})};
  }
  const message=String(error?.message||'');
  const reasons=[
    ['address',/unable to resolve host|unknownhostexception|could not resolve host|err_name_not_resolved/i],
    ['key',/проверь ключ сервиса|\bHTTP 401\b/i],
    ['limited',/сервис недоступен \(429\)|HTTP 429/i],
    ['rejected',/сервис недоступен \(400\)|HTTP 400/i],
    ['service',/сервис недоступен|timeout|timed out|failed to connect|unreachable|network/i]
  ];
  const reason=reasons.find(([,pattern])=>pattern.test(message))?.[0]||'unconfirmed';
  // A definitive error on a retry cannot resolve a previous uncertain send.
  const uncertain=previous?.key===operation.key&&previous.delivery!=='not-sent';
  const delivery=!uncertain&&['address','key'].includes(reason)?'not-sent':'unknown';
  return {...operation,delivery,reason};
}

export function telegramDeliveryNotice(attempt){
  const reason={
    address:'Адрес сервиса Telegram недоступен.',
    key:'Сервис отклонил ключ подключения.',
    service:'Сервис Telegram не ответил. Проверь, доступен ли Mac.',
    limited:'Отправка временно ограничена (429). Подожди и проверь переписку.',
    rejected:'Сервис отклонил запрос (400). Проверь привязку клиента и текст.',
    unconfirmed:'Сервис не подтвердил отправку.',
    'native-pending':'Telegram ещё не подтвердил отправку. Повторная проверка использует эту же попытку.',
    'native-missing':'На этом устройстве нет подтверждения предыдущей отправки.',
    'native-rejected':'Telegram отклонил отправку'+(attempt.code?' ('+attempt.code+')':'')+'.'
  }[attempt.reason]||'Отправка не подтверждена.';
  return attempt.delivery==='not-sent'
    ?'Заготовка не отправлена. '+reason
    :reason+' Перед ручной отправкой проверь чат, чтобы не продублировать сообщение.';
}

export async function telegramConnectionForDelivery({direct,service,serviceAvailable,requiredTransport,pause=()=>new Promise(resolve=>setTimeout(resolve,500))}){
  if(requiredTransport!=='service'&&direct?.sendConfirmed){
    let status=await direct.status();
    const starting=value=>['initializing','authorizationStateWaitTdlibParameters'].includes(value.state)&&!value.error;
    // Restoring a device session is asynchronous after Android opens the app.
    for(let attempt=0;attempt<16&&starting(status);attempt++){
      await pause();status=await direct.status();
    }
    if(starting(status))throw Error('Telegram ещё подключается на телефоне. Повтори через несколько секунд.');
    if(status.state==='authorizationStateReady'&&status.account?.peerId)return {connected:true,account:status.account,transport:'tdlib',connection:status.connection};
    if(requiredTransport==='tdlib'||!serviceAvailable)throw Error('Войди в Telegram через Настройки → Агент и Telegram');
  }
  if(requiredTransport==='tdlib')throw Error('Эту отправку нужно проверить в подключённом Telegram на телефоне');
  if(!serviceAvailable)throw Error('Подключи Telegram в настройках');
  const status=await service('/telegram/status',{});
  return {...status,transport:'service'};
}

export async function sendTelegramOperation(operation,{direct,service,resumeOnly=false}){
  let result;
  if(operation.transport==='tdlib'){
    result=await direct.sendConfirmed(operation.accountPeerId,operation.peerId,operation.text,operation.key,resumeOnly);
    if(result?.delivery!=='sent')throw nativeTelegramFailure(result);
  }else result=await service('/telegram/send',{peerId:operation.peerId,accountPeerId:operation.accountPeerId,text:operation.text,idempotencyKey:operation.key,...(operation.kind&&{kind:operation.kind})});
  if(!result?.messageId||!result.sentAt||!Number.isFinite(Date.parse(result.sentAt)))throw Error('Telegram не подтвердил отправку');
  return result;
}
