// Работа без интернета (для задач и напоминаний).
//  • Чтение: последний успешный ответ кэшируется в localStorage; без сети показываем кэш.
//  • Запись: изменения сразу применяются на экране; если сети нет — кладутся в очередь (outbox)
//    и отправляются по порядку, когда интернет вернётся (событие online / запуск приложения).
//  • Новые записи получают id на устройстве (crypto.randomUUID) и пишутся через upsert —
//    повторная отправка не создаст дубликат.
import { getDb } from './db.js';
import { toast } from './ui.js';

const OUTBOX = 'malm.outbox';
const PREFIX = 'malm.cache.';

export const isNetErr = (err) =>
  !navigator.onLine || /fetch|network|load failed|timed? ?out|offline/i.test(String(err?.message || err || ''));

function read(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch { return fallback; }
}
function write(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch { /* переполнен или приватный режим */ }
}

export const cacheGet = (k) => read(PREFIX + k, null);
export const cacheSet = (k, v) => write(PREFIX + k, v);
export const pending = () => read(OUTBOX, []).length;

// Загрузка с кэшем. build(q) достраивает запрос (order и т.п.).
export async function cachedSelect(table, build = (q) => q, key = table) {
  const db = await getDb();
  try {
    const { data, error } = await build(db.from(table).select('*'));
    if (error) throw error;
    // Пока очередь не отправлена, сервер ещё не знает о локальных изменениях — показываем кэш
    if (pending()) return { data: cacheGet(key) ?? data, offline: false, stale: true };
    cacheSet(key, data);
    return { data, offline: false };
  } catch (e) {
    if (isNetErr(e)) return { data: cacheGet(key) ?? [], offline: true };
    return { data: cacheGet(key) ?? [], error: e };
  }
}

async function run(db, it) {
  let res;
  if (it.op === 'upsert') res = await db.from(it.table).upsert(it.row);
  else if (it.op === 'update') res = await db.from(it.table).update(it.patch).eq('id', it.id);
  else if (it.op === 'delete') res = await db.from(it.table).delete().eq('id', it.id);
  if (res?.error) throw res.error;
}

// Изменение: { table, op: 'upsert'|'update'|'delete', row? , id?, patch? }
export async function mutate(it) {
  const db = await getDb();
  const queue = read(OUTBOX, []);
  if (queue.length || !navigator.onLine) {
    queue.push(it);
    write(OUTBOX, queue);
    flush();
    return { queued: true };
  }
  try {
    await run(db, it);
    return { ok: true };
  } catch (e) {
    if (!isNetErr(e)) return { error: e };
    queue.push(it);
    write(OUTBOX, queue);
    return { queued: true };
  }
}

let flushing = null;
export function flush() {
  if (flushing || !navigator.onLine) return flushing;
  flushing = (async () => {
    const db = await getDb();
    let sent = 0;
    for (;;) {
      const queue = read(OUTBOX, []);
      if (!queue.length) break;
      try {
        await run(db, queue[0]);
        sent++;
      } catch (e) {
        if (isNetErr(e)) break;                       // снова нет сети — попробуем позже
        console.warn('outbox: пропускаю изменение с ошибкой', e, queue[0]);
      }
      write(OUTBOX, read(OUTBOX, []).slice(1));
    }
    if (sent) {
      toast(`Синхронизировано: ${sent}`);
      window.dispatchEvent(new Event('malm:synced'));
    }
  })().finally(() => { flushing = null; });
  return flushing;
}

// Плашка «нет сети» и автоматическая отправка очереди
export function initOffline() {
  const bar = document.createElement('div');
  bar.className = 'offline-bar glass';
  bar.hidden = navigator.onLine;
  bar.textContent = 'Нет сети — изменения сохранятся и отправятся позже';
  document.body.appendChild(bar);
  window.addEventListener('offline', () => { bar.hidden = false; });
  window.addEventListener('online', () => { bar.hidden = true; flush(); });
  if (navigator.onLine && pending()) flush();
}
