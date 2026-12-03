// MALM — серверный «тик» (Supabase Edge Function).
// Вызывается pg_cron каждые ~20 секунд (заголовок x-cron-secret) и делает:
//   1) опрос тревог alerts.in.ua → таблица alert_state + push при начале/смене уровня/отбое;
//   2) срабатывание напоминаний (таблица reminders) → push.
// Также принимает запросы из приложения (с токеном пользователя): {action: 'test'} — тестовый push.
//
// Секреты: ALERTS_TOKEN — в Supabase → Edge Functions → Secrets (вставляет владелец, не в коде!).
// Ключи VAPID создаются автоматически при первом запуске и хранятся в app_secrets / app_config.
// JWT-проверку для функции нужно ВЫКЛЮЧИТЬ (verify_jwt = false): защита — cron-секрет и проверка токена.

import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const TZ = 'Europe/Kyiv';
const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

// ---------------------------------------------------------------- секреты и VAPID
async function loadSecrets(): Promise<Record<string, string>> {
  const { data, error } = await sb.from('app_secrets').select('key, value');
  if (error) throw error;
  return Object.fromEntries((data ?? []).map((r) => [r.key, r.value]));
}

async function ensureVapid(secrets: Record<string, string>) {
  if (!secrets.vapid_private || !secrets.vapid_public) {
    const keys = webpush.generateVAPIDKeys();
    await sb.from('app_secrets').upsert([
      { key: 'vapid_private', value: keys.privateKey },
      { key: 'vapid_public', value: keys.publicKey },
    ]);
    secrets.vapid_private = keys.privateKey;
    secrets.vapid_public = keys.publicKey;
  }
  await sb.from('app_config').upsert({ key: 'vapid_public', value: secrets.vapid_public });
  webpush.setVapidDetails('https://malm1k.github.io/malm-app/', secrets.vapid_public, secrets.vapid_private);
}

// ---------------------------------------------------------------- отправка push
type Payload = { title: string; body?: string; url?: string; tag?: string };

// Эмодзи убираем, КРОМЕ цветных кругов уровня тревоги 🟢🟡🔴 (пользователь хочет их в начале заголовка)
const clean = (t?: string) =>
  t?.replace(/(?![\u{1F7E2}\u{1F7E1}\u{1F534}])[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{1F1E6}-\u{1F1FF}]/gu, '')
    .replace(/\s{2,}/g, ' ').replace(/^[\s:·-]+/, '').trim();

async function pushToUsers(userIds: string[], payload: Payload) {
  if (!userIds.length) return 0;
  payload = { ...payload, title: clean(payload.title) || 'MALM', body: clean(payload.body) };
  const { data: subs } = await sb.from('push_subscriptions').select('*').in('user_id', [...new Set(userIds)]);
  let sent = 0;
  await Promise.all((subs ?? []).map(async (s) => {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify(payload),
        { TTL: 900, urgency: 'high' },
      );
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await sb.from('push_subscriptions').delete().eq('id', s.id); // подписка умерла
      else console.error('push error', code, (e as Error).message);
    }
  }));
  return sent;
}

// ---------------------------------------------------------------- тревоги
// В ответе API у районов/громад поле location_oblast_uid не равно id области, поэтому область
// определяем по названию (location_oblast).
const OBLASTS: Record<string, string> = {
  'Хмельницька область': '3', 'Вінницька область': '4', 'Рівненська область': '5', 'Волинська область': '8',
  'Дніпропетровська область': '9', 'Житомирська область': '10', 'Закарпатська область': '11',
  'Запорізька область': '12', 'Івано-Франківська область': '13', 'Київська область': '14',
  'Кіровоградська область': '15', 'Луганська область': '16', 'Миколаївська область': '17',
  'Одеська область': '18', 'Полтавська область': '19', 'Сумська область': '20', 'Тернопільська область': '21',
  'Харківська область': '22', 'Херсонська область': '23', 'Черкаська область': '24',
  'Чернігівська область': '25', 'Чернівецька область': '26', 'Львівська область': '27',
  'Донецька область': '28', 'Автономна Республіка Крим': '29', 'м. Севастополь': '30', 'м. Київ': '31',
};
const RANK: Record<string, number> = { yellow: 1, red: 2 };

// Особо опасные угрозы — о них сообщаем отдельно, даже если уровень тревоги не менялся
const DANGER = new Set(['ballistic_missiles', 'mig31k_departure', 'cruise_missiles', 'unspecified_missiles']);
const THREAT_RU: Record<string, string> = {
  ballistic_missiles: '🚀 баллистика', mig31k_departure: '✈️ взлёт МиГ-31К (Кинжал)', cruise_missiles: '🚀 крылатые ракеты',
  unspecified_missiles: '🚀 ракетная опасность', strategic_aircraft_activity: '✈️ стратегическая авиация',
  tactic_aircraft_activity: '✈️ тактическая авиация', guided_aerial_bombs: '💣 КАБы', drones: '🛩 ударные дроны',
  air_defense: '🛡 работа ПВО', unknown: 'угроза',
};

type Row = {
  location_uid: string; key: string; title: string; location_type: string; oblast_uid: string | null;
  level: string | null; threats: string[]; changed_at?: string; started_at?: string | null;
};

// Ключ места: область/Киев/Севастополь — их uid, остальное — "<uid области>|<название>"
const apos = (t: string) => t.replace(/[’ʼ`]/g, "'");
function placeKey(title: string, type: string, oblastUid: string | null, uid: string) {
  if (type === 'oblast' || !oblastUid) return uid;
  return `${oblastUid}|${apos(title)}`;
}

async function pollAlerts() {
  const token = Deno.env.get('ALERTS_TOKEN');
  if (!token) return 'нет ALERTS_TOKEN';

  const res = await fetch('https://api.alerts.in.ua/v1/alerts/active.json', {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return `alerts.in.ua: HTTP ${res.status}`;
  const data = await res.json();

  // Текущее состояние: только воздушные тревоги; по каждому месту — макс. уровень и все угрозы
  const now = new Map<string, Row>();
  for (const a of data.alerts ?? []) {
    if (a.alert_type !== 'air_raid') continue;
    const uid = String(a.location_uid);
    const level = a.alert_level === 'yellow' ? 'yellow' : 'red';
    const isOblast = a.location_type === 'oblast' || OBLASTS[a.location_title] === uid;
    const oblastUid = isOblast ? null : (OBLASTS[a.location_oblast] ?? null);
    const type = isOblast ? 'oblast' : a.location_type;
    const threats = (a.threats ?? []).map((t: { threat_type: string }) => t.threat_type);
    const started = a.started_at ? new Date(a.started_at).toISOString() : null;   // когда началась тревога
    const prev = now.get(uid);
    if (prev) {
      if (RANK[level] > RANK[prev.level!]) prev.level = level;
      prev.threats = [...new Set([...prev.threats, ...threats])];
      if (started && (!prev.started_at || started < prev.started_at)) prev.started_at = started;
    } else {
      now.set(uid, { location_uid: uid, key: placeKey(a.location_title, type, oblastUid, uid), title: a.location_title,
        location_type: type, oblast_uid: oblastUid, level, threats, started_at: started });
    }
  }

  const { data: prevRows } = await sb.from('alert_state').select('*');
  const hasKey = new Set((prevRows ?? []).filter((r) => r.key).map((r) => r.location_uid));
  const before = new Map<string, Row>((prevRows ?? []).map((r) => [r.location_uid, { ...r, threats: r.threats ?? [],
    key: r.key ?? placeKey(r.title, r.location_type, r.oblast_uid, r.location_uid) }]));
  const bootstrap = before.size === 0 || !(prevRows ?? []).some((r) => r.key); // первый запуск — без уведомлений

  const upserts: Record<string, unknown>[] = [];
  const deletes: string[] = [];
  const ts = new Date().toISOString();
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

  for (const [uid, r] of now) {
    const old = before.get(uid);
    const sameStart = +new Date(old?.started_at ?? 0) === +new Date(r.started_at ?? 0);
    if (!old || old.level !== r.level || !same(old.threats, r.threats) || !hasKey.has(uid) || !sameStart) {
      upserts.push({ ...r, started_at: r.started_at ?? (old?.level ? old.started_at : ts) ?? ts, changed_at: old && old.level === r.level ? old.changed_at : ts });
    }
  }
  for (const [uid, old] of before) {
    if (now.has(uid) || !old.level) continue;
    if (old.location_type === 'oblast' || OBLASTS[old.title]) upserts.push({ ...old, level: null, threats: [], started_at: null, changed_at: ts });
    else deletes.push(uid);
  }
  for (const [title, uid] of Object.entries(OBLASTS)) {
    if (!now.has(uid) && !before.has(uid)) upserts.push({ location_uid: uid, key: uid, title, location_type: 'oblast', oblast_uid: null, level: null, threats: [], changed_at: ts });
  }
  if (upserts.length) await sb.from('alert_state').upsert(upserts);
  await recordHistory(now, ts).catch((e) => console.error('history', e));
  // Отметка «сервер проверил тревоги» — приложение показывает, насколько свежие данные
  await sb.from('app_config').upsert({ key: 'alerts_polled_at', value: ts });
  if (deletes.length) await sb.from('alert_state').delete().in('location_uid', deletes);
  if (bootstrap) return { active: now.size, bootstrap: true };

  // Уведомления: для каждой подписки сравниваем «итоговое» состояние места (само место + родители) до и после
  const byKeyNow = new Map<string, Row>(); for (const r of now.values()) byKeyNow.set(r.key, r);
  const byKeyBefore = new Map<string, Row>(); for (const r of before.values()) if (r.level) byKeyBefore.set(r.key, r);
  const eff = (m: Map<string, Row>, keys: string[]) => {
    let level: string | null = null; const threats = new Set<string>();
    let since: string | null = null;
    for (const k of keys) {
      const r = m.get(k);
      if (!r?.level) continue;
      if (!level || RANK[r.level] > RANK[level]) level = r.level;
      r.threats.forEach((t) => threats.add(t));
      const st = r.started_at || r.changed_at || null;
      if (st && (!since || st < since)) since = st;
    }
    return { level, threats, since };
  };

  const { data: subs } = await sb.from('alert_locations').select('*');
  let pushed = 0;
  for (const s of subs ?? []) {
    const keys = [s.location_uid, ...(s.parents ?? [])];
    const a = eff(byKeyBefore, keys), b = eff(byKeyNow, keys);
    const newDanger = [...b.threats].filter((t) => DANGER.has(t) && !a.threats.has(t));
    let msg: Payload | null = null;
    if (a.level !== b.level) {
      const lvl = b.level ?? a.level;
      if (lvl === 'red' ? s.notify_red : s.notify_yellow) msg = alertText(s, a.level, b.level, [...b.threats], a.since);
    } else if (b.level && newDanger.length && s.notify_red) {
      msg = dangerText(s, newDanger);
    }
    if (msg) pushed += await pushToUsers([s.user_id], msg);
  }
  return { active: now.size, pushed };
}

function threatLine(threats: string[]) {
  const t = threats.filter((x) => THREAT_RU[x]).sort((x, y) => Number(DANGER.has(y)) - Number(DANGER.has(x)));
  return t.length ? 'Угроза: ' + t.map((x) => THREAT_RU[x]).join(', ') + '.' : '';
}

// Формат (по просьбе пользователя):
//   🟡 Воздушная тревога. Бориспольский район  /  Киевская область · Обычный уровень угрозы
//   🔴 Воздушная тревога. Киев                 /  Особо опасный уровень угрозы. Угроза: баллистика. В укрытие!
//   🟢 Отбой тревоги. Киев                     /  Тревога длилась 1 ч 5 мин.
type Sub = { title: string; location_uid: string; parents?: string[] | null };
const UID_TITLE = Object.fromEntries(Object.entries(OBLASTS).map(([t, u]) => [u, t]));
// Для района/громады — «Киевская область · », для области/города — пусто
function oblLine(s: Sub) {
  const uid = s.parents?.length ? s.parents[s.parents.length - 1] : null;
  const t = uid && UID_TITLE[uid];
  return t && t !== s.title ? `${ruPlace(t)} · ` : '';
}
function durText(fromIso: string | null) {
  if (!fromIso) return '';
  const m = Math.max(0, Math.round((Date.now() - new Date(fromIso).getTime()) / 60000));
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  return [d && `${d} д`, h && `${h} ч`, (mm || !m) && `${mm} мин`].filter(Boolean).join(' ');
}

function alertText(s: Sub, from: string | null, to: string | null, threats: string[], since: string | null): Payload {
  const place = ruPlace(s.title);
  const tag = `alert-${s.title}`;
  const url = './#/war';
  const tl = threatLine(threats);
  const ob = oblLine(s);
  if (to === 'red') {
    return { title: `🔴 Воздушная тревога. ${place}`,
      body: `${ob}${from === 'yellow' ? 'Уровень повышен: о' : 'О'}собо опасный уровень угрозы.${tl ? ' ' + tl : ''} Немедленно в укрытие!`, tag, url };
  }
  if (to === 'yellow') {
    return { title: `🟡 Воздушная тревога. ${place}`,
      body: `${ob}${from === 'red' ? 'Уровень снижен: о' : 'О'}бычный уровень угрозы.${tl ? ' ' + tl : ''}`, tag, url };
  }
  const d = durText(since);
  return { title: `🟢 Отбой тревоги. ${place}`, body: `${ob}${d ? `Тревога длилась ${d}.` : 'Тревога закончилась.'}`, tag, url };
}

function dangerText(s: Sub, newDanger: string[]): Payload {
  return {
    title: `🔴 Воздушная тревога. ${ruPlace(s.title)}`,
    body: `${oblLine(s)}Особо опасный уровень угрозы: ${newDanger.map((x) => THREAT_RU[x]).join(', ')}. Немедленно в укрытие!`,
    tag: `alert-${s.title}`, url: './#/war',
  };
}

// ---------------------------------------------------------------- напоминания
// Часовой пояс: повторы считаются по киевскому времени (корректно при переходе на летнее время).
function tzOffset(ts: number): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ts)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ts / 1000) * 1000;
}
function local(ts: number) {
  const d = new Date(ts + tzOffset(ts));
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), wd: d.getUTCDay() };
}
function fromLocal(y: number, m: number, d: number, h: number, mi: number): number {
  const guess = Date.UTC(y, m, d, h, mi);
  let t = guess - tzOffset(guess);
  t = guess - tzOffset(t);
  return t;
}
function nextOccurrence(due: number, repeat: string): number {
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

type Rem = { due_at: string; repeat: string; offsets: number[]; nag_minutes: number | null };

// Следующее срабатывание после момента `after`. Возвращает новый due_at (для повторов) и next_fire_at.
function computeNext(r: Rem, after: number): { due_at: string; next_fire_at: string | null } {
  let due = new Date(r.due_at).getTime();
  const offs = (r.offsets?.length ? r.offsets : [0]);
  const firstAfter = (d: number) => offs.map((o) => d - o * 60_000).filter((t) => t > after).sort((a, b) => a - b)[0];

  let t = firstAfter(due);
  if (t !== undefined) return { due_at: new Date(due).toISOString(), next_fire_at: new Date(t).toISOString() };

  // Всё по текущему разу уже отправлено
  const nag = r.nag_minutes ? after + r.nag_minutes * 60_000 : undefined;
  if (r.repeat !== 'none') {
    let guard = 0;
    let nd = nextOccurrence(due, r.repeat);
    while (firstAfter(nd) === undefined && guard++ < 1000) nd = nextOccurrence(nd, r.repeat);
    const nt = firstAfter(nd)!;
    // «Повторять, пока не отмечу» — до начала следующего раза
    if (nag !== undefined && nag < nt) return { due_at: new Date(due).toISOString(), next_fire_at: new Date(nag).toISOString() };
    return { due_at: new Date(nd).toISOString(), next_fire_at: new Date(nt).toISOString() };
  }
  if (nag !== undefined) return { due_at: new Date(due).toISOString(), next_fire_at: new Date(nag).toISOString() };
  return { due_at: new Date(due).toISOString(), next_fire_at: null };
}

function fmtTime(iso: string) {
  return new Intl.DateTimeFormat('ru-RU', { timeZone: TZ, hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' }).format(new Date(iso));
}

async function tickReminders() {
  const nowTs = Date.now();
  const { data: due, error } = await sb.from('reminders').select('*')
    .eq('done', false).is('deleted_at', null).not('next_fire_at', 'is', null).lte('next_fire_at', new Date(nowTs).toISOString()).limit(200);
  if (error) throw error;
  let pushed = 0;
  for (const r of due ?? []) {
    const dueTs = new Date(r.due_at).getTime();
    const mins = Math.round((dueTs - nowTs) / 60_000);
    let body: string;
    if (mins > 1) body = `Через ${mins >= 1440 ? Math.round(mins / 1440) + ' дн.' : mins >= 60 ? Math.round(mins / 60) + ' ч' : mins + ' мин'} · ${fmtTime(r.due_at)}`;
    else if (mins < -1) body = `Просрочено · было в ${fmtTime(r.due_at)}`;
    else body = 'Сейчас';
    if (r.note) body += `\n${r.note}`;
    pushed += await pushToUsers([r.user_id], { title: `Напоминание: ${r.title}`, body, tag: `rem-${r.id}`, url: './#/reminders' });
    const next = computeNext(r, nowTs);
    await sb.from('reminders').update({ last_fired_at: new Date(nowTs).toISOString(), ...next }).eq('id', r.id);
  }
  return { fired: (due ?? []).length, pushed };
}

// ---------------------------------------------------------------- очередь отложенных push
// Приложение кладёт сюда сообщение с временем отправки (например, тест для Apple Watch через 15 с).
async function pushQueue() {
  const { data } = await sb.from('push_queue').select('*').lte('send_at', new Date().toISOString()).limit(50);
  let sent = 0;
  for (const q of data ?? []) {
    await sb.from('push_queue').delete().eq('id', q.id);
    if (Date.now() - new Date(q.send_at).getTime() > 10 * 60_000) continue;   // протухшее — не шлём
    sent += await pushToUsers([q.user_id], q.payload as Payload);
  }
  return sent;
}

// ---------------------------------------------------------------- утренняя крипто-сводка
const FG_RU: Record<string, string> = {
  'Extreme Fear': 'крайний страх', 'Fear': 'страх', 'Neutral': 'нейтрально', 'Greed': 'жадность', 'Extreme Greed': 'крайняя жадность',
};
function kyivNow() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit' })
    .formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: +p.hour };
}
const usd = (v: number) => '$' + (v >= 1000 ? Math.round(v).toLocaleString('ru-RU') : v >= 1 ? v.toFixed(2) : v.toPrecision(3));
const pctS = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`;

async function cryptoDigest() {
  const { date, hour } = kyivNow();
  const { data: due } = await sb.from('crypto_prefs').select('*').eq('digest_enabled', true).eq('digest_hour', hour);
  const todo = (due ?? []).filter((p) => p.last_digest !== date);
  if (!todo.length) return 0;

  const [g, fg] = await Promise.all([
    fetch('https://api.coingecko.com/api/v3/global').then((r) => r.json()).then((j) => j.data),
    fetch('https://api.alternative.me/fng/?limit=2').then((r) => r.json()).then((j) => j.data).catch(() => null),
  ]);
  const ids = [...new Set(['bitcoin', 'ethereum', ...todo.flatMap((p) => p.favorites ?? [])])].slice(0, 100);
  const coins: { id: string; symbol: string; current_price: number; price_change_percentage_24h: number }[] =
    await fetch(`https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${ids.join(',')}&per_page=100`).then((r) => r.json());
  const byId = Object.fromEntries((coins ?? []).map((c) => [c.id, c]));
  const line = (id: string) => { const c = byId[id]; return c ? `${c.symbol.toUpperCase()} ${usd(c.current_price)} ${pctS(c.price_change_percentage_24h ?? 0)}` : ''; };

  const cap = g?.total_market_cap?.usd, capCh = g?.market_cap_change_percentage_24h_usd;
  const head = [
    cap ? `Рынок $${(cap / 1e12).toFixed(2)} трлн (${pctS(capCh ?? 0)})` : '',
    g?.market_cap_percentage?.btc ? `доминация BTC ${g.market_cap_percentage.btc.toFixed(1)}%` : '',
    fg?.[0] ? `страх/жадность ${fg[0].value} — ${FG_RU[fg[0].value_classification] ?? fg[0].value_classification}` : '',
  ].filter(Boolean).join(' · ');

  let sent = 0;
  for (const p of todo) {
    const favs = (p.favorites ?? []).filter((id: string) => id !== 'bitcoin' && id !== 'ethereum');
    const movers = favs.map((id: string) => byId[id]).filter(Boolean)
      .sort((a: { price_change_percentage_24h: number }, b: { price_change_percentage_24h: number }) =>
        Math.abs(b.price_change_percentage_24h ?? 0) - Math.abs(a.price_change_percentage_24h ?? 0))
      .slice(0, 5).map((c: { id: string }) => line(c.id));
    const body = [head, [line('bitcoin'), line('ethereum')].filter(Boolean).join(' · '), movers.length ? 'Избранное: ' + movers.join(' · ') : '']
      .filter(Boolean).join('\n');
    sent += await pushToUsers([p.user_id], { title: 'Крипта: утренняя сводка', body, tag: 'crypto-digest', url: './#/crypto' });
    await sb.from('crypto_prefs').update({ last_digest: date }).eq('user_id', p.user_id);
  }
  return sent;
}

// ---------------------------------------------------------------- перевод названий (копия js/i18n-ua.js)
const RAION_RU: Record<string, string> = {"Бахчисарайський":"Бахчисарайский","Білогірський":"Белогорский","Джанкойський":"Джанкойский","Євпаторійський":"Евпаторийский","Керченський":"Керченский","Курманський":"Курманский","Перекопський":"Перекопский","Сімферопольський":"Симферопольский","Феодосійський":"Феодосийский","Ялтинський":"Ялтинский","Вінницький":"Винницкий","Гайсинський":"Гайсинский","Жмеринський":"Жмеринский","Могилів-Подільський":"Могилев-Подольский","Тульчинський":"Тульчинский","Хмільницький":"Хмельницкий","Володимирський":"Владимирский","Камінь-Каширський":"Камень-Каширский","Ковельський":"Ковельский","Луцький":"Луцкий","Дніпровський":"Днипровский","Кам'янський":"Каменский","Криворізький":"Криворожский","Нікопольський":"Никопольский","Самарівський":"Самаровский","Павлоградський":"Павлоградский","Синельниківський":"Синельниковский","Бахмутський":"Бахмутский","Волноваський":"Волновахский","Горлівський":"Горловский","Донецький":"Донецкий","Кальміуський":"Кальмиусский","Краматорський":"Краматорский","Маріупольський":"Мариупольский","Покровський":"Покровский","Бердичівський":"Бердичевский","Житомирський":"Житомирский","Коростенський":"Коростенский","Звягельський":"Звягельский","Берегівський":"Береговский","Мукачівський":"Мукачевский","Рахівський":"Раховский","Тячівський":"Тячевский","Ужгородський":"Ужгородский","Хустський":"Хустский","Бердянський":"Бердянский","Василівський":"Васильевский","Запорізький":"Запорожский","Мелітопольський":"Мелитопольский","Пологівський":"Пологовский","Верховинський":"Верховинский","Івано-Франківський":"Ивано-Франковский","Калуський":"Калушский","Коломийський":"Коломыйский","Косівський":"Косовский","Надвірнянський":"Надворнянский","Білоцерківський":"Белоцерковский","Бориспільський":"Бориспольский","Броварський":"Броварский","Бучанський":"Бучанский","Вишгородський":"Вышгородский","Обухівський":"Обуховский","Фастівський":"Фастовский","Голованівський":"Голованевский","Кропивницький":"Кропивницкий","Новоукраїнський":"Новоукраинский","Олександрійський":"Александрийский","Алчевський":"Алчевский","Довжанський":"Должанский","Луганський":"Луганский","Ровеньківський":"Ровеньковский","Сватівський":"Сватовский","Сіверськодонецький":"Северодонецкий","Старобільський":"Старобельский","Щастинський":"Счастьинский","Дрогобицький":"Дрогобычский","Золочівський":"Золочевский","Львівський":"Львовский","Самбірський":"Самборский","Стрийський":"Стрыйский","Шептицький":"Шептицкий","Яворівський":"Яворовский","Баштанський":"Баштанский","Вознесенський":"Вознесенский","Миколаївський":"Николаевский","Первомайський":"Первомайский","Березівський":"Березовский","Білгород-Дністровський":"Белгород-Днестровский","Болградський":"Болградский","Ізмаїльський":"Измаильский","Одеський":"Одесский","Подільський":"Подольский","Роздільнянський":"Раздельнянский","Кременчуцький":"Кременчугский","Лубенський":"Лубенский","Миргородський":"Миргородский","Полтавський":"Полтавский","Вараський":"Варашский","Дубенський":"Дубенский","Рівненський":"Ровенский","Сарненський":"Сарненский","Конотопський":"Конотопский","Охтирський":"Ахтырский","Роменський":"Роменский","Сумський":"Сумский","Шосткинський":"Шосткинский","Кременецький":"Кременецкий","Тернопільський":"Тернопольский","Чортківський":"Чортковский","Богодухівський":"Богодуховский","Ізюмський":"Изюмский","Берестинський":"Берестинский","Куп'янський":"Купянский","Лозівський":"Лозовский","Харківський":"Харьковский","Чугуївський":"Чугуевский","Бериславський":"Бериславский","Генічеський":"Генический","Каховський":"Каховский","Скадовський":"Скадовский","Херсонський":"Херсонский","Кам'янець-Подільський":"Каменец-Подольский","Хмельницький":"Хмельницкий","Шепетівський":"Шепетовский","Звенигородський":"Звенигородский","Золотоніський":"Золотоношский","Уманський":"Уманский","Черкаський":"Черкасский","Вижницький":"Вижницкий","Дністровський":"Днестровский","Чернівецький":"Черновицкий","Корюківський":"Корюковский","Ніжинський":"Нежинский","Новгород-Сіверський":"Новгород-Северский","Прилуцький":"Прилукский","Чернігівський":"Черниговский"};
const OBLAST_RU: Record<string, string> = {
  'Вінницька область': 'Винницкая область', 'Волинська область': 'Волынская область',
  'Дніпропетровська область': 'Днепропетровская область', 'Донецька область': 'Донецкая область',
  'Житомирська область': 'Житомирская область', 'Закарпатська область': 'Закарпатская область',
  'Запорізька область': 'Запорожская область', 'Івано-Франківська область': 'Ивано-Франковская область',
  'Київська область': 'Киевская область', 'Кіровоградська область': 'Кировоградская область',
  'Луганська область': 'Луганская область', 'Львівська область': 'Львовская область',
  'Миколаївська область': 'Николаевская область', 'Одеська область': 'Одесская область',
  'Полтавська область': 'Полтавская область', 'Рівненська область': 'Ровенская область',
  'Сумська область': 'Сумская область', 'Тернопільська область': 'Тернопольская область',
  'Харківська область': 'Харьковская область', 'Херсонська область': 'Херсонская область',
  'Хмельницька область': 'Хмельницкая область', 'Черкаська область': 'Черкасская область',
  'Чернівецька область': 'Черновицкая область', 'Чернігівська область': 'Черниговская область',
  'Автономна Республіка Крим': 'АР Крым', 'Чорнобильська зона відчуження': 'Чернобыльская зона отчуждения', 'м. Київ': 'Киев', 'м. Севастополь': 'Севастополь',
};

// Города и корни, которые правилами не перевести
const WORDS: Record<string, string> = {
  'Київ': 'Киев', 'Харків': 'Харьков', 'Запоріжжя': 'Запорожье', 'Дніпро': 'Днепр', 'Миколаїв': 'Николаев',
  'Чернігів': 'Чернигов', 'Львів': 'Львов', 'Рівне': 'Ровно', 'Одеса': 'Одесса', 'Суми': 'Сумы',
  'Черкаси': 'Черкассы', 'Вінниця': 'Винница', 'Чернівці': 'Черновцы', 'Кривий': 'Кривой', 'Ріг': 'Рог',
  'Біла': 'Белая', 'Церква': 'Церковь', 'Кременчук': 'Кременчуг', 'Охтирка': 'Ахтырка', 'Ромни': 'Ромны',
  'Лубни': 'Лубны', 'Бровари': 'Бровары', 'Енергодар': 'Энергодар', 'Ізмаїл': 'Измаил', 'Ніжин': 'Нежин',
  'Олександрія': 'Александрия', 'Лозова': 'Лозовая', 'Чугуїв': 'Чугуев', 'Балаклія': 'Балаклея',
  'Слов\'янськ': 'Славянск', 'Куп\'янськ': 'Купянск', 'Кам\'янське': 'Каменское', 'Ірпінь': 'Ирпень',
  'Знам\'янка': 'Знаменка', 'Подільськ': 'Подольск', 'Синельникове': 'Синельниково', 'Павлоград': 'Павлоград',
  'Нікополь': 'Никополь', 'Марганець': 'Марганец', 'Маріуполь': 'Мариуполь', 'Мелітополь': 'Мелитополь',
  'Покровськ': 'Покровск', 'Краматорськ': 'Краматорск', 'Бердянськ': 'Бердянск', 'Вовчанськ': 'Волчанск',
  'Ізюм': 'Изюм', 'Глухів': 'Глухов', 'Шостка': 'Шостка', 'Конотоп': 'Конотоп', 'Прилуки': 'Прилуки',
  'Херсон': 'Херсон', 'Очаків': 'Очаков', 'Хмельницький': 'Хмельницкий', 'Кропивницький': 'Кропивницкий',
  'Івано-Франківськ': 'Ивано-Франковск', 'Тернопіль': 'Тернополь', 'Луцьк': 'Луцк', 'Житомир': 'Житомир',
  'Умань': 'Умань', 'Полтава': 'Полтава', 'Ужгород': 'Ужгород', 'Мукачево': 'Мукачево',
};
// Прилагательные-исключения (громады и т.п.)
const ADJ: Record<string, string> = {
  'Київська': 'Киевская', 'Харківська': 'Харьковская', 'Запорізька': 'Запорожская', 'Дніпровська': 'Днепровская',
  'Миколаївська': 'Николаевская', 'Чернігівська': 'Черниговская', 'Львівська': 'Львовская', 'Одеська': 'Одесская',
  'Сумська': 'Сумская', 'Черкаська': 'Черкасская', 'Вінницька': 'Винницкая', 'Чернівецька': 'Черновицкая',
  'Криворізька': 'Криворожская', 'Кременчуцька': 'Кременчугская', 'Охтирська': 'Ахтырская', 'Роменська': 'Роменская',
  'Лубенська': 'Лубенская', 'Броварська': 'Броварская', 'Енергодарська': 'Энергодарская', 'Ізмаїльська': 'Измаильская',
  'Ніжинська': 'Нежинская', 'Олександрійська': 'Александрийская', 'Лозівська': 'Лозовская', 'Чугуївська': 'Чугуевская',
  'Балаклійська': 'Балаклеевская', 'Слов\'янська': 'Славянская', 'Куп\'янська': 'Купянская',
  'Кам\'янська': 'Каменская', 'Ірпінська': 'Ирпенская', 'Вовчанська': 'Волчанская', 'Білоцерківська': 'Белоцерковская',
  'Новгород-Сіверська': 'Новгород-Северская', 'Сіверськодонецька': 'Северодонецкая',
};

function word(w: string): string {
  if (WORDS[w]) return WORDS[w];
  if (ADJ[w]) return ADJ[w];
  let s = w.replace(/['’ʼ`]/g, '');
  s = s.replace(/^Олександр/, 'Александр').replace(/олександр/g, 'александр')
       .replace(/^Микол/, 'Никол').replace(/^Під/, 'Под').replace(/^Чорно/, 'Черно')
       .replace(/піль/g, 'поль')
       .replace(/ів(?=ськ|цьк|к|$)/g, 'ов')
       .replace(/ї/g, 'и').replace(/Ї/g, 'И')
       .replace(/і/g, 'и').replace(/І/g, 'И')
       .replace(/є/g, 'е').replace(/Є/g, 'Е')
       .replace(/ґ/g, 'г').replace(/Ґ/g, 'Г');
  s = s.replace(/цька$/, 'цкая').replace(/ська$/, 'ская').replace(/зька$/, 'зская')
       .replace(/цький$/, 'цкий').replace(/ський$/, 'ский')
       .replace(/цьке$/, 'цкое').replace(/ське$/, 'ское')
       .replace(/ька$/, 'кая').replace(/ний$/, 'ный').replace(/на$/, 'ная')
       .replace(/ьськ/g, 'ьск').replace(/ськ/g, 'ск').replace(/цьк/g, 'цк');
  return s;
}

const cache = new Map<string, string>();
function ruPlace(title: string): string {
  if (!title) return '';
  if (OBLAST_RU[title]) return OBLAST_RU[title];
  if (cache.has(title)) return cache.get(title)!;
  let t = title.replace(/['’ʼ`]/g, "'");
  let out: string;
  let m: RegExpMatchArray | null;
  if ((m = t.match(/^(.+) район$/))) {
    out = `${RAION_RU[m[1]] || m[1].split(/(?=[-\s])|(?<=[-\s])/).map(word).join('')} район`;
  } else if ((m = t.match(/^(.+) територіальна громада$/))) {
    out = `${m[1].split(/(-|\s)/).map((x) => (/^(-|\s)$/.test(x) ? x : word(x))).join('')} громада`;
  } else if ((m = t.match(/^м\. (.+)$/))) {
    out = `г. ${m[1].split(/(-|\s)/).map((x) => (/^(-|\s)$/.test(x) ? x : word(x))).join('')}`;
  } else {
    out = t.split(/(-|\s)/).map((x) => (/^(-|\s)$/.test(x) ? x : word(x))).join('');
  }
  cache.set(title, out);
  return out;
}

// ---------------------------------------------------------------- журнал тревог
// alert_history: отрезки «место — уровень — с/по». Новый отрезок при начале тревоги и при смене уровня.
// Храним 4 дня (для повтора карты за сутки и истории моих зон за 3 дня).
type Hist = { id: number; key: string; level: string; threats: string[] };
async function recordHistory(now: Map<string, Row>, ts: string) {
  const { data: open, error } = await sb.from('alert_history').select('id,key,level,threats').is('ended_at', null);
  if (error) throw error;
  const openByKey = new Map<string, Hist>((open ?? []).map((o) => [o.key, o as Hist]));
  const inserts: Record<string, unknown>[] = [];
  const close: number[] = [];
  const seen = new Set<string>();
  for (const r of now.values()) {
    seen.add(r.key);
    const o = openByKey.get(r.key);
    const row = { key: r.key, location_uid: r.location_uid, title: r.title, location_type: r.location_type,
      oblast_uid: r.oblast_uid, level: r.level, threats: r.threats };
    if (!o) inserts.push({ ...row, started_at: r.started_at || ts });
    else if (o.level !== r.level) { close.push(o.id); inserts.push({ ...row, started_at: ts }); }
    else if (r.threats.some((t) => !o.threats.includes(t))) {
      await sb.from('alert_history').update({ threats: [...new Set([...o.threats, ...r.threats])] }).eq('id', o.id);
    }
  }
  for (const o of open ?? []) if (!seen.has(o.key)) close.push(o.id);
  if (close.length) await sb.from('alert_history').update({ ended_at: ts }).in('id', close);
  if (inserts.length) await sb.from('alert_history').upsert(inserts, { onConflict: 'key,started_at', ignoreDuplicates: true });
}

// Подгрузка прошлых дней из alerts.in.ua (история за месяц, лимит 2 запроса/мин):
// по одной области раз в ~35 сек, пока не пройдём все. Берём завершённые тревоги за последние 4 дня.
async function backfillHistory() {
  const token = Deno.env.get('ALERTS_TOKEN');
  if (!token) return 'нет токена';
  const { data: cfg } = await sb.from('app_config').select('value').eq('key', 'history_backfill').maybeSingle();
  const st: { done: string[]; last: number } = cfg?.value ? JSON.parse(cfg.value) : { done: [], last: 0 };
  const uids = [...new Set(Object.values(OBLASTS))];
  const next = uids.find((u) => !st.done.includes(u));
  if (!next) return 'готово';
  if (Date.now() - st.last < 35_000) return `ждём (${st.done.length}/${uids.length})`;
  st.last = Date.now();
  await sb.from('app_config').upsert({ key: 'history_backfill', value: JSON.stringify(st) });
  const res = await fetch(`https://api.alerts.in.ua/v1/regions/${next}/alerts/month_ago.json`, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 429) return 'лимит, позже';
  if (!res.ok) { st.done.push(next); await sb.from('app_config').upsert({ key: 'history_backfill', value: JSON.stringify(st) }); return `HTTP ${res.status} для ${next}`; }
  const data = await res.json();
  const since = Date.now() - 4 * 86400e3;
  const rows = [];
  for (const a of data.alerts ?? []) {
    if (a.alert_type !== 'air_raid' || !a.finished_at || !a.started_at) continue;
    if (new Date(a.finished_at).getTime() < since) continue;
    const uid = String(a.location_uid);
    const isOblast = a.location_type === 'oblast' || OBLASTS[a.location_title] === uid;
    const oblastUid = isOblast ? null : (OBLASTS[a.location_oblast] ?? null);
    const type = isOblast ? 'oblast' : a.location_type;
    rows.push({ key: placeKey(a.location_title, type, oblastUid, uid), location_uid: uid, title: a.location_title,
      location_type: type, oblast_uid: oblastUid, level: a.alert_level === 'yellow' ? 'yellow' : 'red',
      threats: (a.threats ?? []).map((t: { threat_type: string }) => t.threat_type),
      started_at: new Date(a.started_at).toISOString(), ended_at: new Date(a.finished_at).toISOString() });
  }
  if (rows.length) {
    const { error } = await sb.from('alert_history').upsert(rows, { onConflict: 'key,started_at', ignoreDuplicates: true });
    if (error) throw error;
  }
  st.done.push(next);
  await sb.from('app_config').upsert({ key: 'history_backfill', value: JSON.stringify(st) });
  return `${next}: +${rows.length}`;
}

// ---------------------------------------------------------------- корзина
// Задачи и напоминания в корзине дольше 7 дней удаляются навсегда (раз в ~10 минут).
let lastPurge = 0;
async function purgeTrash() {
  if (Date.now() - lastPurge < 10 * 60e3) return 0;
  lastPurge = Date.now();
  const cutoff = new Date(Date.now() - 7 * 86400e3).toISOString();
  let n = 0;
  for (const t of ['tasks', 'reminders']) {
    const { data, error } = await sb.from(t).delete().lt('deleted_at', cutoff).select('id');
    if (error) throw error;
    n += data?.length ?? 0;
  }
  // журнал тревог: старше 4 дней
  await sb.from('alert_history').delete().lt('ended_at', new Date(Date.now() - 4 * 86400e3).toISOString());
  return n;
}

// ---------------------------------------------------------------- Siri: «статус тревоги»
// GET …/malm-tick?siri=ТОКЕН → обычный текст для «Команд» iPhone (действие «Произнести текст»).
// Токен личный (таблица siri_tokens), без входа в аккаунт; по нему видны только твои зоны.
const plural = (n: number, one: string, few: string, many: string) =>
  n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many;
function spokenDur(fromIso: string | null) {
  if (!fromIso) return '';
  const m = Math.max(0, Math.round((Date.now() - new Date(fromIso).getTime()) / 60000));
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  const parts = [
    d && `${d} ${plural(d, 'день', 'дня', 'дней')}`,
    h && `${h} ${plural(h, 'час', 'часа', 'часов')}`,
    (mm || !m) && `${mm} ${plural(mm, 'минуту', 'минуты', 'минут')}`,
  ].filter(Boolean);
  return parts.join(' ');
}
const noEmoji = (t: string) => t.replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '').replace(/\s{2,}/g, ' ').trim();

async function siriStatus(token: string): Promise<string> {
  const { data: tok } = await sb.from('siri_tokens').select('user_id').eq('token', token).maybeSingle();
  if (!tok) return 'Ссылка для Siri недействительна. Открой MALM, раздел Война, и скопируй новую.';
  const [{ data: subs }, { data: rows }] = await Promise.all([
    sb.from('alert_locations').select('*').eq('user_id', tok.user_id).order('created_at'),
    sb.from('alert_state').select('*').not('level', 'is', null),
  ]);
  if (!subs?.length) return 'У тебя не выбрано ни одного места для тревог. Добавь его в MALM, в разделе Война.';
  const m = new Map<string, Row>(); for (const r of rows ?? []) m.set(r.key, r as Row);
  const lines: string[] = [];
  let calm = 0;
  for (const s of subs) {
    const keys = [s.location_uid, ...(s.parents ?? [])];
    let level: string | null = null; const threats = new Set<string>(); let since: string | null = null;
    for (const k of keys) {
      const r = m.get(k);
      if (!r?.level) continue;
      if (!level || RANK[r.level] > RANK[level]) level = r.level;
      r.threats.forEach((t) => threats.add(t));
      const st = r.started_at || r.changed_at || null;
      if (st && (!since || st < since)) since = st;
    }
    const place = ruPlace(s.title);
    if (!level) {
      // Выбрана область целиком, а тревога только в части её районов — назовём их
      const part = (rows ?? []).filter((r) => r.oblast_uid === s.location_uid && r.location_type === 'raion');
      if (part.length) {
        const red = part.some((r) => r.level === 'red');
        lines.push(`${place}: тревога не по всей области, но ${red ? 'есть красная' : 'жёлтая'} в ${part.length} ${plural(part.length, 'районе', 'районах', 'районах')}: ${part.map((r) => ruPlace(r.title)).join(', ')}.`);
        continue;
      }
      calm++; lines.push(`${place}: тревоги нет.`); continue;
    }
    const danger = level === 'red' || [...threats].some((t) => DANGER.has(t));
    const tl = [...threats].filter((x) => THREAT_RU[x]).map((x) => noEmoji(THREAT_RU[x])).join(', ');
    const d = spokenDur(since);
    lines.push(`${place}: ${danger ? 'красная тревога, особо опасный уровень угрозы' : 'жёлтая тревога, обычный уровень угрозы'}${tl ? `, угроза: ${tl}` : ''}${d ? `, длится ${d}` : ''}.`);
  }
  if (calm === subs.length) return subs.length === 1 ? lines[0] : `Во всех твоих зонах тревоги нет: ${subs.map((s) => ruPlace(s.title)).join(', ')}.`;
  // Сначала зоны с тревогой
  return lines.sort((a, b) => Number(a.includes('тревоги нет')) - Number(b.includes('тревоги нет'))).join(' ');
}

// ---------------------------------------------------------------- вход
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const siri = new URL(req.url).searchParams.get('siri');
  if (req.method === 'GET' && siri) {
    let text: string;
    try { text = await siriStatus(siri.slice(0, 100)); } catch (e) { console.error(e); text = 'Не удалось получить статус тревоги. Попробуй ещё раз.'; }
    return new Response(text, { headers: { ...CORS, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
  }
  try {
    const secrets = await loadSecrets();
    await ensureVapid(secrets);

    // Запрос из приложения (тестовое уведомление)
    const auth = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
    const cron = req.headers.get('x-cron-secret');
    if (!cron && auth) {
      const { data: { user } } = await sb.auth.getUser(auth);
      if (!user) return json({ error: 'unauthorized' }, 401);
      const body = await req.json().catch(() => ({}));
      if (body.action === 'test') {
        const n = await pushToUsers([user.id], { title: 'MALM', body: 'Уведомления работают!', tag: 'test', url: './' });
        return json({ sent: n });
      }
      return json({ vapid_public: secrets.vapid_public });
    }

    if (!cron || cron !== secrets.cron_secret) return json({ error: 'forbidden' }, 403);
    const [alerts, reminders, digest, queued, trash, history] = await Promise.all([
      pollAlerts().catch((e) => `ошибка: ${e.message ?? e}`),
      tickReminders().catch((e) => `ошибка: ${e.message ?? e}`),
      cryptoDigest().catch((e) => `ошибка: ${e.message ?? e}`),
      pushQueue().catch((e) => `ошибка: ${e.message ?? e}`),
      purgeTrash().catch((e) => `ошибка: ${e.message ?? e}`),
      backfillHistory().catch((e) => `ошибка: ${e.message ?? e}`),
    ]);
    return json({ alerts, reminders, digest, queued, trash, history });
  } catch (e) {
    console.error(e);
    return json({ error: String((e as Error).message ?? e) }, 500);
  }
});
