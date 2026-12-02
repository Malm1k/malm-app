// Расписание напоминаний (копия логики из supabase/functions/malm-tick — держать в синхроне!).
// Повторы считаются по киевскому времени, корректно при переходе на летнее/зимнее время.
export const TZ = 'Europe/Kyiv';

function tzOffset(ts) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ts)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ts / 1000) * 1000;
}
export function local(ts) {
  const d = new Date(ts + tzOffset(ts));
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), wd: d.getUTCDay() };
}
export function fromLocal(y, m, d, h, mi) {
  const guess = Date.UTC(y, m, d, h, mi);
  let t = guess - tzOffset(guess);
  t = guess - tzOffset(t);
  return t;
}
export function nextOccurrence(due, repeat) {
  const L = local(due);
  switch (repeat) {
    case 'daily': return fromLocal(L.y, L.m, L.d + 1, L.h, L.mi);
    case 'weekly': return fromLocal(L.y, L.m, L.d + 7, L.h, L.mi);
    case 'weekdays': {
      let step = 1;
      while ([0, 6].includes((L.wd + step) % 7)) step++;
      return fromLocal(L.y, L.m, L.d + step, L.h, L.mi);
    }
    case 'monthly': {
      const days = new Date(Date.UTC(L.y, L.m + 2, 0)).getUTCDate();
      return fromLocal(L.y, L.m + 1, Math.min(L.d, days), L.h, L.mi);
    }
    case 'yearly': return fromLocal(L.y + 1, L.m, L.d, L.h, L.mi);
    default: return NaN;
  }
}

// Следующее срабатывание после момента `after`: { due_at, next_fire_at }
export function computeNext(r, after) {
  const due = new Date(r.due_at).getTime();
  const offs = r.offsets?.length ? r.offsets : [0];
  const firstAfter = (d) => offs.map((o) => d - o * 60_000).filter((t) => t > after).sort((a, b) => a - b)[0];

  const t = firstAfter(due);
  if (t !== undefined) return { due_at: new Date(due).toISOString(), next_fire_at: new Date(t).toISOString() };

  const nag = r.nag_minutes ? after + r.nag_minutes * 60_000 : undefined;
  if (r.repeat !== 'none') {
    let guard = 0;
    let nd = nextOccurrence(due, r.repeat);
    while (firstAfter(nd) === undefined && guard++ < 1000) nd = nextOccurrence(nd, r.repeat);
    const nt = firstAfter(nd);
    if (nag !== undefined && nag < nt) return { due_at: new Date(due).toISOString(), next_fire_at: new Date(nag).toISOString() };
    return { due_at: new Date(nd).toISOString(), next_fire_at: new Date(nt).toISOString() };
  }
  if (nag !== undefined) return { due_at: new Date(due).toISOString(), next_fire_at: new Date(nag).toISOString() };
  return { due_at: new Date(due).toISOString(), next_fire_at: null };
}

// Для нового/изменённого напоминания: первое срабатывание.
// Если время уже прошло — напомнит сразу (через минуту), если не задан повтор.
export function initialSchedule(r) {
  const now = Date.now();
  const n = computeNext(r, now);
  if (!n.next_fire_at && new Date(r.due_at).getTime() > now - 60_000) {
    return { due_at: r.due_at, next_fire_at: new Date(now + 30_000).toISOString() };
  }
  return n;
}

// Следующий раз для повторяющегося напоминания, когда его отметили выполненным
export function advanceRepeat(r) {
  let nd = nextOccurrence(new Date(r.due_at).getTime(), r.repeat);
  while (nd < Date.now()) nd = nextOccurrence(nd, r.repeat);
  const base = { ...r, due_at: new Date(nd).toISOString() };
  return { due_at: base.due_at, ...computeNext(base, Date.now()), last_fired_at: null };
}

// ---- форматирование ----
export function fmtWhen(iso) {
  const ts = new Date(iso).getTime();
  const L = local(ts), N = local(Date.now());
  const today = Date.UTC(N.y, N.m, N.d), day = Date.UTC(L.y, L.m, L.d);
  const diff = Math.round((day - today) / 86400e3);
  const time = `${String(L.h).padStart(2, '0')}:${String(L.mi).padStart(2, '0')}`;
  if (diff === 0) return `сегодня, ${time}`;
  if (diff === 1) return `завтра, ${time}`;
  if (diff === -1) return `вчера, ${time}`;
  const date = new Intl.DateTimeFormat('ru-RU', { timeZone: TZ, day: 'numeric', month: 'short', weekday: diff > 1 && diff < 7 ? 'short' : undefined }).format(new Date(ts));
  return `${date}, ${time}`;
}

// значение для <input type="datetime-local"> (по киевскому времени) и обратно
export function toInput(ts) {
  const L = local(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${L.y}-${p(L.m + 1)}-${p(L.d)}T${p(L.h)}:${p(L.mi)}`;
}
export function fromInput(v) {
  const [d, t] = v.split('T');
  const [y, m, dd] = d.split('-').map(Number);
  const [h, mi] = t.split(':').map(Number);
  return fromLocal(y, m - 1, dd, h, mi);
}
