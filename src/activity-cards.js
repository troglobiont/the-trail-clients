const sports = new Map([
  [0, 'WALKING'], [1, 'RUNNING'], [2, 'CYCLING'], [11, 'HIKING'],
  [21, 'SWIMMING'], [22, 'TRAIL_RUNNING'], [24, 'NORDIC_WALKING'], [53, 'TREADMILL_RUNNING']
]);

export const activityTypes = ['Прогулка','Бег','Велосипед','Поход','Плавание','Трейл',
  'Скандинавская ходьба','Беговая дорожка','Другое'];

export function activityEdit({polar,suunto}, displayType, hidden=false) {
  return {p_polar:polar?.id ?? null,p_suunto:suunto?.id ?? null,p_type:displayType || null,p_hidden:hidden};
}

function matches(polar, suunto) {
  if (!polar.clientId || polar.clientId !== suunto.clientId) return false;
  const sport = sports.get(suunto.activity);
  if (!sport || sport !== (polar.detail || polar.sport)) return false;
  const startA = Date.parse(polar.start) / 1000;
  const startB = Date.parse(suunto.start) / 1000;
  const shorter = Math.min(polar.seconds, suunto.seconds);
  const longer = Math.max(polar.seconds, suunto.seconds);
  if (!(shorter > 0 && shorter >= longer * 0.7)) return false;
  if (Math.abs(startA - startB) > 60) return false;
  const overlap = Math.min(startA + polar.seconds, startB + suunto.seconds) - Math.max(startA, startB);
  return overlap >= shorter * 0.8;
}

// Only a unique candidate on both sides can share a card. Keep the original measurements.
export function activityCards(polar, suunto) {
  const candidates = new Map();
  const counts = new Map();
  for (const workout of polar) {
    const options = suunto.filter(other => matches(workout, other));
    candidates.set(workout, options);
    for (const other of options) counts.set(other, (counts.get(other) || 0) + 1);
  }
  const paired = new Set();
  const cards = polar.map(workout => {
    const options = candidates.get(workout);
    const other = options[0];
    if (options.length !== 1 || counts.get(other) !== 1) return {polar:workout};
    paired.add(other);
    return {polar:workout, suunto:other};
  });
  for (const workout of suunto) {
    if (!paired.has(workout)) cards.push({suunto:workout});
  }
  const start = card => Math.max(Date.parse(card.polar?.start) || 0, Date.parse(card.suunto?.start) || 0);
  return cards.sort((a,b) => start(b) - start(a));
}
