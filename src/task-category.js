export const TASK_CATEGORIES = {
  coaching: 'Тренерские задачи',
  schedule: 'График и ограничения',
  contact: 'Связаться',
  other: 'Прочие задачи'
};

export function taskCategory(task) {
  if (Object.hasOwn(TASK_CATEGORIES, task.category)) return task.category;
  const title = (task.title || '').toLowerCase();
  if (task.calendarEvent || /расписани|график|не может.{0,40}тренир|недоступ.{0,40}(?:день|время)|(?:согласов|назнач|договор).{0,60}(?:заняти|трениров)/u.test(title)) return 'schedule';
  if (/чсс|пульс|порог|датчик|восстановлен|тест|нагрузк|профил.{0,20}зон|зон.{0,20}профил|тренирова|упражнен|резинк|видеотехник/u.test(title)) return 'coaching';
  if (task.needsReply || task.kind === 'athlete-question' || /связаться|написать|позвонить|спросить|напомнить|переписк/u.test(title)) return 'contact';
  return 'other';
}
