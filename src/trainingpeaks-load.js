import {addDays,localDate,validDate} from './model-utils.js';

const MAX_DAYS=366;
const MAX_SIZE=4*1024*1024;

function rows(csv){
  if(typeof csv!=='string'||csv.length>MAX_SIZE)throw Error('CSV слишком большой');
  const result=[];
  const pattern=/(?:"((?:[^"]|"")*)"|([^",\r\n]*))([,\n])/gy;
  const source=csv.replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').trimEnd()+'\n';
  let row=[];
  while(pattern.lastIndex<source.length){
    const match=pattern.exec(source);
    if(!match)throw Error('Проверь формат CSV');
    const [,quoted,plain,separator]=match;
    row.push(quoted?.replace(/""/g,'"')??plain);
    if(separator==='\n'){if(row.length>1||row[0])result.push(row);row=[];}
  }
  if(row.length)result.push(row);
  return result;
}

const count=value=>Number.isInteger(value)&&value>=0&&value<10000;
export function validateTrainingPeaksLoad(data){
  const {source,importedOn,from,through,days,completed}=data??{};
  if((source!==undefined&&!['calendar','workout-summary'].includes(source))
    ||!validDate(importedOn)||!validDate(from)||!validDate(through)||through<from||through>importedOn
    ||through>addDays(from,MAX_DAYS-1)||!days||typeof days!=='object'||!count(completed)||!completed
    ||!Object.keys(days).length||!Object.hasOwn(days,from)||!Object.hasOwn(days,through))throw Error('Проверь историю TSS TrainingPeaks');
  for(const [day,item] of Object.entries(days)){
    if(!validDate(day)||day<from||day>through||!Number.isFinite(item?.tss)||item.tss<0||item.tss>5000
      ||!count(item.scored)||!count(item.missing)||!(item.scored+item.missing))throw Error('Проверь дневные TSS TrainingPeaks');
  }
  if(Object.values(days).reduce((count,item)=>count+item.scored+item.missing,0)!==completed)throw Error('Проверь число тренировок TrainingPeaks');
  return data;
}

export function parseTrainingPeaksLoad(csv, importedOn=localDate()){
  const [header,...data]=rows(csv);
  const columns=Object.fromEntries((header??[]).map((name,index)=>[name.trim().toLowerCase(),index]));
  if(!['workoutday','timetotalinhours','tss'].every(key=>Object.hasOwn(columns,key)))throw Error('Нужен CSV Workout Summary из TrainingPeaks');
  const days={};
  let completed=0;
  for(const row of data){
    if(row.length!==header.length)throw Error('Некорректная строка CSV');
    const date=row[columns.workoutday].trim();
    if(!validDate(date))throw Error('Некорректная дата в CSV TrainingPeaks');
    if(date>importedOn||!(Number(row[columns.timetotalinhours])>0||Number(row[columns.distanceinmeters])>0))continue;
    const raw=row[columns.tss].trim(), tss=raw===''?NaN:Number(raw);
    const entry=days[date]??={tss:0,scored:0,missing:0};
    if(Number.isFinite(tss)&&tss>=0){entry.tss+=tss;entry.scored++;}
    else entry.missing++;
    completed++;
  }
  const dates=Object.keys(days).sort();
  if(!dates.length)throw Error('В CSV нет выполненных тренировок');
  if(!Object.values(days).some(item=>item.scored))throw Error('В выполненных тренировках нет TSS');
  return validateTrainingPeaksLoad({source:'workout-summary',importedOn,from:dates[0],through:dates.at(-1),days,completed});
}

export function saveTrainingPeaksLoad(client,data){
  if(!client||client.role!=='Клиент'||client.mergedInto)throw Error('Выбери карточку спортсмена');
  validateTrainingPeaksLoad(data);
  const previous=client.trainingPeaksLoad;
  if(previous&&data.through<previous.through)throw Error('Этот файл старше сохранённой выгрузки');
  client.trainingPeaksLoad=data;
}

export function trainingPeaksLoad(data,today=localDate()){
  if(!data)return null;
  const values=[];
  const available=data.through<today?data.through:today;
  let through=available;
  while(through>=data.from&&data.days[through]?.missing)through=addDays(through,-1);
  for(let day=through;day>=data.from&&!data.days[day]?.missing;day=addDays(day,-1))values.unshift(data.days[day]?.tss??0);
  const smooth=(days,period)=>{
    if(days.length<period)return null;
    let value=days.slice(0,period).reduce((sum,day)=>sum+day,0)/period;
    for(const day of days.slice(period))value+=(day-value)/period;
    return value;
  };
  const previous=values.slice(0,-1);
  const previousCtl=smooth(previous,42);
  return {atl:smooth(values,7),ctl:smooth(values,42),tsb:previousCtl===null?null:previousCtl-smooth(previous,7),
    through:values.length?through:null,today:today===through?values.at(-1):null,streak:values.length};
}
