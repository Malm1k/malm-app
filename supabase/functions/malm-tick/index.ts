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

async function pushToUsers(userIds: string[], payload: Payload) {
  if (!userIds.length) return 0;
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

type Row = { location_uid: string; title: string; location_type: string; oblast_uid: string | null; level: string | null };

async function pollAlerts() {
  const token = Deno.env.get('ALERTS_TOKEN');
  if (!token) return 'нет ALERTS_TOKEN';

  const res = await fetch('https://api.alerts.in.ua/v1/alerts/active.json', {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return `alerts.in.ua: HTTP ${res.status}`;
  const data = await res.json();

  // Текущее состояние: только воздушные тревоги, по каждому месту — максимальный уровень
  const now = new Map<string, Row>();
  for (const a of data.alerts ?? []) {
    if (a.alert_type !== 'air_raid') continue;
    const uid = String(a.location_uid);
    const level = a.alert_level === 'yellow' ? 'yellow' : 'red';
    const isOblast = a.location_type === 'oblast' || OBLASTS[a.location_title] === uid;
    const row: Row = {
      location_uid: uid,
      title: a.location_title,
      location_type: isOblast ? 'oblast' : a.location_type,
      oblast_uid: isOblast ? null : (OBLASTS[a.location_oblast] ?? null),
      level,
    };
    const prev = now.get(uid);
    if (!prev || RANK[level] > RANK[prev.level!]) now.set(uid, row);
  }

  const { data: prevRows } = await sb.from('alert_state').select('*');
  const before = new Map((prevRows ?? []).map((r) => [r.location_uid, r]));
  const bootstrap = before.size === 0; // первый запуск — заполняем без уведомлений

  const changes: { uid: string; title: string; from: string | null; to: string | null }[] = [];
  const upserts: Record<string, unknown>[] = [];
  const deletes: string[] = [];
  const ts = new Date().toISOString();

  for (const [uid, r] of now) {
    const old = before.get(uid);
    if (!old || old.level !== r.level) {
      upserts.push({ ...r, changed_at: ts });
      changes.push({ uid, title: r.title, from: old?.level ?? null, to: r.level });
    }
  }
  for (const [uid, old] of before) {
    if (now.has(uid) || !old.level) continue;
    changes.push({ uid, title: old.title, from: old.level, to: null });
    // Области и города оставляем с level = null (отбой), мелкие места удаляем
    if (old.location_type === 'oblast' || OBLASTS[old.title]) upserts.push({ location_uid: uid, title: old.title, location_type: old.location_type, oblast_uid: old.oblast_uid, level: null, changed_at: ts });
    else deletes.push(uid);
  }
  // Гарантируем строку для каждой области (для карты «нет тревоги»)
  for (const [title, uid] of Object.entries(OBLASTS)) {
    if (!now.has(uid) && !before.has(uid)) upserts.push({ location_uid: uid, title, location_type: 'oblast', oblast_uid: null, level: null, changed_at: ts });
  }

  if (upserts.length) await sb.from('alert_state').upsert(upserts);
  if (deletes.length) await sb.from('alert_state').delete().in('location_uid', deletes);

  // Уведомления
  let pushed = 0;
  if (!bootstrap && changes.length) {
    const uids = changes.map((c) => c.uid);
    const { data: subs } = await sb.from('alert_locations').select('*').in('location_uid', uids);
    for (const c of changes) {
      const who = (subs ?? []).filter((s) => {
        if (s.location_uid !== c.uid) return false;
        const lvl = c.to ?? c.from;                     // для отбоя — уровень, который закончился
        return lvl === 'red' ? s.notify_red : s.notify_yellow;
      }).map((s) => s.user_id);
      if (!who.length) continue;
      pushed += await pushToUsers(who, alertText(c));
    }
  }
  return { active: now.size, changes: changes.length, pushed, bootstrap };
}

function alertText(c: { title: string; from: string | null; to: string | null }): Payload {
  const tag = `alert-${c.title}`;
  const url = './#/war';
  if (c.to === 'red' && c.from === 'yellow')
    return { title: `🔴 Уровень повышен: ${c.title}`, body: 'Красная тревога — угроза ракетного или комбинированного удара. В укрытие!', tag, url };
  if (c.to === 'red')
    return { title: `🔴 Тревога: ${c.title}`, body: 'Красный уровень — угроза ракетного или комбинированного удара. В укрытие!', tag, url };
  if (c.to === 'yellow' && c.from === 'red')
    return { title: `🟡 Уровень снижен: ${c.title}`, body: 'Жёлтый уровень — угроза дронов.', tag, url };
  if (c.to === 'yellow')
    return { title: `🟡 Тревога: ${c.title}`, body: 'Жёлтый уровень — угроза ударных дронов.', tag, url };
  return { title: `🟢 Отбой: ${c.title}`, body: 'Тревога закончилась.', tag, url };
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
    .eq('done', false).not('next_fire_at', 'is', null).lte('next_fire_at', new Date(nowTs).toISOString()).limit(200);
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
    pushed += await pushToUsers([r.user_id], { title: `⏰ ${r.title}`, body, tag: `rem-${r.id}`, url: './#/reminders' });
    const next = computeNext(r, nowTs);
    await sb.from('reminders').update({ last_fired_at: new Date(nowTs).toISOString(), ...next }).eq('id', r.id);
  }
  return { fired: (due ?? []).length, pushed };
}

// ---------------------------------------------------------------- вход
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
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
        const n = await pushToUsers([user.id], { title: '✅ MALM', body: 'Уведомления работают!', tag: 'test', url: './' });
        return json({ sent: n });
      }
      return json({ vapid_public: secrets.vapid_public });
    }

    if (!cron || cron !== secrets.cron_secret) return json({ error: 'forbidden' }, 403);
    const [alerts, reminders] = await Promise.all([
      pollAlerts().catch((e) => `ошибка: ${e.message ?? e}`),
      tickReminders().catch((e) => `ошибка: ${e.message ?? e}`),
    ]);
    return json({ alerts, reminders });
  } catch (e) {
    console.error(e);
    return json({ error: String((e as Error).message ?? e) }, 500);
  }
});
