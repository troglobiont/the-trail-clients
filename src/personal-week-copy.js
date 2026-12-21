import {canonicalTrainingLocation} from './training-venues.js';
import {addDays,localDate,TIMEZONE,validDate} from './model-utils.js';

const clock=new Intl.DateTimeFormat('en-GB',{timeZone:TIMEZONE,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const minutes=value=>Number(value.slice(0,2))*60+Number(value.slice(3,5));
const wallMinute=value=>Date.parse(localDate(new Date(value))+'T00:00Z')/60000+minutes(clock.format(new Date(value)));
const draftStart=({day,time})=>Date.parse(day+'T00:00Z')/60000+minutes(time);

export function personalCopyRow(event,client,day){
  return {sourceId:event.id,sourceStart:event.start,sourceEnd:event.end,sourceLocation:event.location,sourceTitle:event.title,
    clientId:client.id,clientName:client.name,day,time:clock.format(new Date(event.start)),
    minutes:Math.round((Date.parse(event.end)-Date.parse(event.start))/60000),location:canonicalTrainingLocation(event.location),allowSameDay:true};
}

export function personalCopyStatus(item, target, from, matchesPlace, now=new Date()){
  if(target.some(event=>event.copyWeek===from&&event.copySource===item.sourceId))return 'existing';
  const {day,time,location,clientId}=item;
  if(!validDate(day)||day<from||day>=addDays(from,7)||!/^([01]\d|2[0-3]):[0-5]\d$/u.test(time)
    ||!Number.isInteger(item.minutes)||item.minutes<1||item.minutes>1440||!matchesPlace(location))return 'invalid-slot';
  const start=draftStart(item);
  if(start<=wallMinute(now))return 'past';
  if(start+item.minutes>Date.parse(addDays(from,7)+'T00:00Z')/60000)return 'invalid-slot';
  const sameClient=event=>event.clientId===clientId&&matchesPlace(event.location);
  if(target.some(event=>sameClient(event)&&wallMinute(event.start)===start))return 'existing';
  if(target.some(event=>start<wallMinute(event.end)&&start+item.minutes>wallMinute(event.start)))return 'overlap';
  if(!item.allowSameDay&&target.some(event=>sameClient(event)&&localDate(new Date(event.start))===day))return 'same-day';
  return null;
}
