import {id} from './model-utils.js';

export const TASK_CATEGORY_EVENT = 'task-category';
export const TASK_CATEGORIES = {
  'athlete-wellbeing': 'Самочувствие спортсменов',
  'athlete-question': 'Вопросы спортсменов',
  coaching: 'Тренерские задачи',
  schedule: 'График и ограничения',
  contact: 'Связаться',
  other: 'Прочие задачи',
  partners: 'Задачи по партнёрам'
};

export function taskCategories(state) {
  const categories = {...TASK_CATEGORIES};
  for (const event of state.events) {
    if (event.type === TASK_CATEGORY_EVENT) categories[event.categoryId] = event.name;
  }
  return categories;
}

const nameKey = name => name.normalize('NFKC').toLocaleLowerCase('ru');
const validName = name => typeof name === 'string' && name === name.trim() && name.length > 0 && name.length <= 60 && !/[\r\n]/u.test(name);
const validId = key => Object.hasOwn(TASK_CATEGORIES,key) || /^custom-[a-f\d-]{36}$/u.test(key);

export function saveTaskCategory(state, name, previous = null) {
  const clean = name.trim().replace(/\s+/gu,' ');
  if (!validName(clean)) throw Error('Укажи название типа задачи · до 60 символов');
  const categories = taskCategories(state);
  if (previous && categories[previous.key] !== previous.name) throw Error('Тип задачи изменился. Открой его заново');
  if (Object.entries(categories).some(([key, label]) => key !== previous?.key && nameKey(label) === nameKey(clean)))
    throw Error('Тип задачи с таким названием уже есть');
  if (previous?.name === clean) return;
  const categoryId = previous?.key ?? id('custom');
  const eventId = TASK_CATEGORY_EVENT+'-'+categoryId;
  const index = state.events.findIndex(event => event.id === eventId);
  const at = new Date().toISOString();
  const entry = {id:eventId,type:TASK_CATEGORY_EVENT,categoryId,name:clean,at:state.events[index]?.at??at,updatedAt:at};
  if (index < 0) state.events.push(entry);
  else state.events[index] = entry;
}

export function validateTaskCategories(state) {
  for (const event of state.events) {
    if (event.type === TASK_CATEGORY_EVENT && (!validId(event.categoryId) || event.id !== TASK_CATEGORY_EVENT+'-'+event.categoryId
      || !validName(event.name) || !Number.isFinite(Date.parse(event.updatedAt)))) throw Error('Некорректный тип задачи');
  }
}

export function taskCategory(task, categories = TASK_CATEGORIES) {
  if (task.kind === 'athlete-wellbeing') return 'athlete-wellbeing';
  if (task.kind === 'athlete-question') return 'athlete-question';
  if (Object.hasOwn(categories, task.category)) return task.category;
  const title = (task.title || '').toLowerCase();
  if (task.calendarEvent || /расписани|график|не может.{0,40}тренир|недоступ.{0,40}(?:день|время)|(?:согласов|назнач|договор).{0,60}(?:заняти|трениров)/u.test(title)) return 'schedule';
  if (/чсс|пульс|порог|датчик|восстановлен|тест|нагрузк|профил.{0,20}зон|зон.{0,20}профил|тренирова|упражнен|резинк|видеотехник/u.test(title)) return 'coaching';
  if (task.needsReply || /связаться|написать|позвонить|спросить|напомнить|переписк/u.test(title)) return 'contact';
  return 'other';
}
