// Push-уведомления (Web Push). Работают на iPhone/iPad только в приложении, установленном
// через «На экран Домой» (iOS 16.4+). Ключ VAPID берётся из таблицы app_config,
// подписка устройства сохраняется в push_subscriptions. Отправляет push серверная функция malm-tick.
import { getDb } from './db.js';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { deviceName } from './ui.js';

export function pushSupported() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

export function needsInstall() {
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  return isIOS && !standalone;
}

export async function pushStatus() {
  if (needsInstall()) return 'install';
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  return sub && Notification.permission === 'granted' ? 'on' : 'off';
}

function b64ToBytes(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

// Вызывать только по нажатию кнопки (требование iOS)
export async function enablePush() {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Уведомления не разрешены');
  const db = await getDb();
  const { data: cfg } = await db.from('app_config').select('value').eq('key', 'vapid_public').single();
  if (!cfg) throw new Error('Сервер уведомлений ещё не готов');
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(cfg.value) });
  const j = sub.toJSON();
  const { error } = await db.from('push_subscriptions').upsert(
    { endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, device: deviceName() },
    { onConflict: 'endpoint' },
  );
  if (error) throw error;
}

export async function disablePush() {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (!sub) return;
  const db = await getDb();
  await db.from('push_subscriptions').delete().eq('endpoint', sub.endpoint);
  await sub.unsubscribe();
}

export async function testPush() {
  const db = await getDb();
  const { data } = await db.auth.getSession();
  const res = await fetch(`${SUPABASE_URL}/functions/v1/malm-tick`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session?.access_token}`, apikey: SUPABASE_ANON_KEY },
    body: JSON.stringify({ action: 'test' }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(j.error || res.status);
  return j.sent;
}

// Готовая карточка «Уведомления» для любого экрана
export async function renderPushCard(box) {
  const st = await pushStatus();
  const text = {
    install: 'На iPhone/iPad уведомления работают только в установленном приложении: Safari → «Поделиться» → «На экран Домой», затем открой MALM с иконки.',
    unsupported: 'Этот браузер не поддерживает push-уведомления.',
    denied: 'Уведомления запрещены в настройках. iPhone: Настройки → Уведомления → MALM → Разрешить.',
    off: 'Включи, чтобы получать тревоги и напоминания даже при закрытом приложении.',
    on: 'Уведомления на этом устройстве включены ✓',
  }[st];
  box.innerHTML = `
    <p>${text}</p>
    <div class="btn-row" style="margin-top:12px">
      ${st === 'off' ? '<button data-p="on">Включить уведомления</button>' : ''}
      ${st === 'on' ? '<button class="secondary sm" data-p="test">Проверить</button><button class="secondary sm" data-p="watch">⌚ Проверить на часах</button><button class="secondary sm" data-p="off">Выключить</button>' : ''}
    </div>`;
  box.onclick = async (e) => {
    const b = e.target.closest('button[data-p]');
    if (!b) return;
    b.disabled = true;
    const { toast } = await import('./ui.js');
    try {
      if (b.dataset.p === 'on') { await enablePush(); toast('Уведомления включены'); }
      if (b.dataset.p === 'off') { await disablePush(); toast('Выключено'); }
      if (b.dataset.p === 'test') { const n = await testPush(); toast(n ? 'Отправлено — сейчас придёт' : 'Нет активных подписок'); }
      if (b.dataset.p === 'watch') {
        const db = await getDb();
        const { error } = await db.from('push_queue').insert({
          send_at: new Date(Date.now() + 15_000).toISOString(),
          payload: { title: '⌚ MALM — тест часов', body: 'Если это видно на Apple Watch — всё работает.', tag: 'test-watch', url: './' },
        });
        if (error) throw error;
        toast('Заблокируй iPhone и опусти руку — уведомление придёт через 15–35 сек');
      }
    } catch (err) {
      toast(err.message || String(err));
    }
    renderPushCard(box);
  };
}
