// Compact, keyboard-accessible chooser styled like the race season menu.
export function inlineSelect(document,options,value,label,{search,secondaryOptions=[]}={}){
  const primaryCount=options.length;
  options=[...options,...secondaryOptions];
  let expanded=false;
  const element=document.createElement('details');element.className='catalog-control inline-select';
  const summary=document.createElement('summary'),list=document.createElement('div');
  summary.setAttribute('role','button');summary.setAttribute('aria-haspopup','listbox');
  list.className='catalog-control-options inline-select-options';list.setAttribute('role','listbox');list.setAttribute('aria-label',label);
  const query=search&&document.createElement('input');
  const empty=search&&document.createElement('div');
  const more=secondaryOptions.length&&document.createElement('button');
  let selected=options.some(([key])=>key===value)?value:options[0][0];
  const buttons=[];
  const visible=()=>buttons.filter(button=>!button.hidden);
  const close=()=>{element.open=false;summary.focus();};
  function update(){
    summary.textContent=options.find(([key])=>key===selected)[1];summary.setAttribute('aria-label',label+': '+summary.textContent);
    const focusable=buttons.find((button,index)=>!button.hidden&&options[index][0]===selected)??visible()[0];
    buttons.forEach((button,index)=>{button.setAttribute('aria-selected',String(options[index][0]===selected));button.tabIndex=button===focusable?0:-1;});
  }
  const normalize=text=>text.toLocaleLowerCase('ru').replace(/ё/g,'е');
  function filter(){
    const typed=query?.value.trim()||'';
    const words=normalize(typed).split(/\s+/);
    buttons.forEach((button,index)=>{button.hidden=(!expanded&&index>=primaryCount)||Boolean(typed&&!options[index][0])||
      !words.every(word=>normalize(button.textContent).includes(word));});
    if(empty){empty.hidden=visible().length>0;list.hidden=!empty.hidden;}
    update();
  }
  function set(value){
    if(options.some(([key])=>key===value)){selected=value;update();}
  }
  for(const [key,title] of options){
    const button=document.createElement('button');button.type='button';button.textContent=title;button.setAttribute('role','option');
    button.addEventListener('click',()=>{set(key);close();element.dispatchEvent(new Event('change',{bubbles:true}));});
    buttons.push(button);list.append(button);
  }
  if(query){
    query.type='search';query.placeholder=search;query.setAttribute('aria-label',search);
    empty.className='inline-select-empty';empty.textContent='Совпадений нет';empty.hidden=true;
    query.addEventListener('input',filter);
    query.addEventListener('keydown',event=>{
      if(event.key==='Enter'){
        event.preventDefault();
        if(visible().length===1)visible()[0].click();
      }
    });
  }
  if(more){
    more.type='button';more.className='subtle inline-select-more';
    const updateMore=()=>{more.textContent=expanded?'Скрыть остальных':'Показать остальных · '+secondaryOptions.length;more.setAttribute('aria-expanded',String(expanded));};
    more.addEventListener('click',()=>{expanded=!expanded;updateMore();filter();});updateMore();
  }
  element.addEventListener('toggle',()=>{
    if(!element.open){
      if(query?.value){query.value='';query.dispatchEvent(new Event('input'));}
      return;
    }
    const active=buttons.find(button=>!button.hidden&&button.getAttribute('aria-selected')==='true');
    if(active){
      const top=active.getBoundingClientRect().top-list.getBoundingClientRect().top;
      if(top<0||top+active.offsetHeight>list.clientHeight)list.scrollTop+=top;
    }
    if(query&&document.activeElement===summary)query.focus();
  });
  element.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&element.open){event.preventDefault();event.stopPropagation();close();return;}
    if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)&&!(event.target===query&&['Home','End'].includes(event.key))){
      event.preventDefault();const opened=element.open;element.open=true;
      const items=visible();
      if(!items.length)return;
      const current=items.indexOf(document.activeElement),chosen=items.findIndex(button=>button.getAttribute('aria-selected')==='true');
      const next=event.key==='Home'?0:event.key==='End'?items.length-1:!opened||current<0?Math.max(0,chosen):
        (current+(event.key==='ArrowUp'?-1:1)+items.length)%items.length;
      items[next].focus();
    }
  });
  element.addEventListener('focusout',event=>{if(event.relatedTarget&&!element.contains(event.relatedTarget))element.open=false;});
  element.append(summary);
  if(query)element.append(query,empty);
  element.append(list);if(more)element.append(more);filter();
  const field=document.createElement('div');field.className='inline-select-field';
  const caption=document.createElement('span');caption.textContent=label;field.append(caption,element);
  return {element,field,set,get value(){return selected;}};
}
