const number=value=>Number(value.replace(',','.'));
const paceSeconds=value=>value.split(':').reduce((sum,part)=>sum*60+Number(part),0);

function stepLength(prescription){
  const match=prescription.match(/^\s*(\d+(?:[.,]\d+)?)\s*(sec(?:onds?)?|s|min(?:utes?)?|m|h(?:r|ours?)?|km|mi|meters?|metres?)\b/iu);
  if(!match)return null;
  const value=number(match[1]),unit=match[2].toLowerCase();
  if(!(value>0))return null;
  if(unit==='km'||unit==='mi'||unit==='m'||/^met[er]/u.test(unit))return {basis:'distance',value:value*(unit==='km'?1000:unit==='mi'?1609.344:1)};
  return {basis:'time',value:value*(unit.startsWith('h')?3600:unit.startsWith('min')?60:1)};
}

function stepTarget(prescription){
  const target=prescription.split('@').slice(1).join('@').trim();
  const pace=target.match(/^(\d{1,3}:\d{2})(?:\s*[-–—]\s*(\d{1,3}:\d{2}))?\s*(min\s*\/\s*(?:km|mi))\b/iu);
  if(pace){
    const average=(paceSeconds(pace[1])+paceSeconds(pace[2]||pace[1]))/2;
    if(average>0)return {basis:pace[3].replace(/\s/g,'').toLowerCase(),value:1/average};
  }
  const range=target.match(/^(\d+(?:[.,]\d+)?)(?:\s*[-–—]\s*(\d+(?:[.,]\d+)?))?\s*(.+)$/u);
  if(!range)return null;
  const basis=range[3].trim().toLowerCase().replace(/\s+/gu,' ');
  if(!/^(?:%.*|bpm|beats\/min|w(?:atts?)?|km\/h|mph|rpm)$/u.test(basis))return null;
  const value=(number(range[1])+number(range[2]||range[1]))/2;
  return value>0?{basis,value}:null;
}

function stepKind(name){
  if(/warm\s*up|размин/iu.test(name))return 'warm';
  if(/cool\s*down|замин/iu.test(name))return 'cool';
  if(/recover|rest|отдых|восстанов/iu.test(name))return 'recovery';
  return 'active';
}

// A common scaling basis is required before using widths or heights as quantities.
export function builderChartData(steps){
  const values=steps.map(step=>({...step,length:stepLength(step.prescription),target:stepTarget(step.prescription),kind:stepKind(step.name)}));
  const lengthBasis=values[0]?.length?.basis;
  const weighted=Boolean(lengthBasis&&values.every(step=>step.length?.basis===lengthBasis));
  const targetBasis=values.find(step=>step.target)?.target.basis;
  const scaled=Boolean(targetBasis&&values.every(step=>step.target?.basis===targetBasis));
  const maxTarget=scaled?Math.max(...values.map(step=>step.target.value)):1;
  return {lengthBasis:weighted?lengthBasis:null,targetBasis:scaled?targetBasis:null,steps:values.map(step=>({...step,
    weight:weighted?step.length.value:1,height:scaled?Math.max(4,100*step.target.value/maxTarget):60}))};
}

export function builderChart({el,append,text,button},steps){
  if(!steps.length)return null;
  const chart=builderChartData(steps),bars=el('div',null,'builder-chart-bars');
  bars.setAttribute('role','group');bars.setAttribute('aria-label','Интервалы тренировки');
  const selected=text('','builder-chart-selection'),controls=[];
  function select(index){
    const step=chart.steps[index];
    for(const [i,bar] of controls)bar.setAttribute('aria-pressed',String(i===index));
    selected.textContent=(index+1)+'. '+step.name+' · '+step.prescription+(step.zone?' · '+step.zone:'');
  }
  chart.steps.forEach((step,index)=>{
    const label=(index+1)+'. '+step.name+' · '+step.prescription;
    const control=button('',()=>select(index),'builder-chart-segment');
    control.style.flexGrow=String(step.weight);control.dataset.kind=step.kind;
    control.title=label;control.setAttribute('aria-label',label);
    const bar=el('span',null,'builder-chart-bar');bar.style.height=step.height+'%';
    bar.setAttribute('aria-hidden','true');
    if(chart.steps.length<=12)bar.append(el('span',String(index+1),'builder-chart-index'));
    control.append(bar);bars.append(control);controls.push([index,control]);
  });
  // Group identical targets so short, repeated intervals stay readable on a phone.
  const targets=new Map();
  chart.steps.forEach((step,index)=>{
    const key=JSON.stringify([step.name,step.prescription,step.zone]);
    if(!targets.has(key))targets.set(key,{step,indexes:[]});
    targets.get(key).indexes.push(index);
  });
  const legend=append(el('div',null,'builder-chart-legend'),...[...targets.values()].map(({step,indexes})=>{
    const mark=el('span',null,'builder-chart-key');mark.dataset.kind=step.kind;
    const label=step.name+(indexes.length>1?' × '+indexes.length:'');
    return append(el('div',null,'builder-chart-legend-row'),mark,append(el('span'),el('strong',label),text(step.prescription,'small')));
  }));
  const caption=[chart.lengthBasis==='time'?'Ширина — время':chart.lengthBasis==='distance'?'Ширина — дистанция':'Шаги по порядку',chart.targetBasis?'высота — относительная интенсивность':null].filter(Boolean).join(' · ');
  select(0);
  return append(el('section',null,'builder-chart'),el('strong','Интервалы'),bars,text(caption,'muted small'),selected,legend);
}
