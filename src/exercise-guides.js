const entry = (ru, en) => ({ru,en});
const EXERCISE_GUIDES = {
  'kickstand-rdl': entry(
    ['Румынская тяга с опорой','Вес на передней ноге, задняя помогает держать равновесие. Отведи таз назад и опускай гантели плавно.',
      ['Старт','Передняя стопа на полу, задняя — на носке.'],['Нижняя точка','Таз назад. Гантели у середины голени.']],
    ['Kickstand Romanian deadlift','Keep your weight on the front leg. Use the back foot for balance, send your hips back and lower the dumbbells smoothly.',
      ['Setup','Front foot flat, back heel raised.'],['Bottom position','Hips back, dumbbells close to mid-shin.']]),
  step: entry(
    ['Зашагивания','Поставь всю стопу на тумбу. Поднимись усилием ноги на тумбе, вниз сходи подконтрольно.',
      ['Стопа на опоре','Вся передняя стопа на тумбе.'],['Верхняя точка','Выпрямись, свободное колено вперёд.']],
    ['Step-ups','Plant your whole foot on the box. Push through that leg and step down under control.',
      ['Foot on the platform','Plant your whole front foot on the box.'],['Top position','Stand tall and bring the free knee forward.']]),
  'seated-calf-raise': entry(
    ['Подъём пяток сидя','Колени остаются согнутыми. Двигай пяткой плавно. На карточке показана техника на одной ноге.',
      ['Старт','Рабочая стопа целиком на полу.'],['Верхняя точка','Подними пятку, носок остаётся на полу.']],
    ['Seated calf raise','Keep your knees bent and move your heel smoothly. The photos show the single-leg technique.',
      ['Setup','Keep the working foot flat on the floor.'],['Top position','Lift your heel and keep the ball of your foot down.']]),
  'farmer-carry': entry(
    ['Фермерская прогулка','Иди обычным шагом. Корпус ровно, плечи не поднимай.',
      ['Старт','Встань ровно, руки свободно опущены.'],['Шаг','Шагай коротко и держи корпус ровно.']],
    ['Farmer carry','Walk at a natural pace. Keep your torso upright and your shoulders relaxed.',
      ['Setup','Stand tall with your arms hanging straight.'],['Walking step','Take short steps and keep your torso steady.']]),
  deadbug: entry(
    ['Мёртвый жук','На выдохе медленно выпрямляй разноимённые руку и ногу, не усиливай прогиб в пояснице.',
      ['Старт','Руки вверх, колени над тазом.'],['Вытяжение','Опускай противоположные руку и ногу.']],
    ['Dead bug','Exhale as you slowly extend opposite arm and leg, keeping your lower back steady.',
      ['Setup','Reach your arms up with knees over hips.'],['Reach','Lower the opposite arm and leg together.']])
};
export const hasExerciseGuide = key => typeof key==='string'&&Object.prototype.hasOwnProperty.call(EXERCISE_GUIDES,key);

export function exerciseGuidePanel({el,append,button,text}, keys, imageURL=key=>'./exercise-guides/'+key+'.webp') {
  if (!keys?.length) return null;
  const panel=append(el('section',null,'training-exercise-guides'),el('h3','Перед тренировкой'));
  let language='ru';
  const rows=keys.map(key=>{
    const guide=EXERCISE_GUIDES[key];
    const name=el('strong');
    const cue=text('');
    const control=button('',()=>open(key,control),'training-exercise-guide');
    append(control,append(el('span'),name,cue),el('span','›','training-calendar-chevron'));
    control.lastElementChild.setAttribute('aria-hidden','true');
    panel.append(control);
    return {guide,name,cue};
  });
  const updateRows=()=>{
    for(const {guide,name,cue} of rows) [name.textContent,cue.textContent]=guide[language];
  };
  updateRows();

  function open(key, trigger) {
    const dialog=el('dialog',null,'training-exercise-dialog');
    const picture=el('img',null,'training-exercise-photo');
    picture.src=imageURL(key);
    const heading=el('h3');
    const steps=el('div',null,'training-exercise-steps');
    const cancel=button('',()=>dialog.close(),'subtle');
    const russian=button('RU',()=>{language='ru';draw();},'subtle');
    const english=button('EN',()=>{language='en';draw();},'subtle');
    const locale=append(el('div',null,'row'),russian,english);
    locale.setAttribute('role','group');
    locale.setAttribute('aria-label','Язык / Language');
    function draw() {
      const [title,,...captions]=EXERCISE_GUIDES[key][language];
      dialog.lang=language;
      dialog.setAttribute('aria-label',title);
      heading.textContent=title;
      picture.alt=title;
      cancel.textContent=language==='ru'?'Назад':'Back';
      russian.setAttribute('aria-pressed',String(language==='ru'));
      english.setAttribute('aria-pressed',String(language==='en'));
      steps.replaceChildren(...captions.map(([label,caption])=>append(el('div'),el('strong',label),text(caption))));
      updateRows();
    }
    draw();
    append(dialog,append(el('div',null,'row between'),cancel,locale),heading,picture,steps);
    panel.append(dialog);
    dialog.addEventListener('close',()=>{dialog.remove();trigger.focus({preventScroll:true});},{once:true});
    dialog.showModal();
  }
  return panel;
}
