// Команда Siri «Статус тревоги»: приложение «Команды» на iPhone открывает личную ссылку
// (malm-tick?siri=ТОКЕН), сервер отвечает готовой фразой, Siri её произносит.
import { SUPABASE_URL } from './config.js';
import { esc, toast, confirmSheet } from './ui.js';
import { icon } from './icons.js';

const newToken = () => {
  const b = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
export const siriUrl = (token) => `${SUPABASE_URL}/functions/v1/malm-tick?siri=${token}`;

export async function renderSiriCard(box, db) {
  let tok = null;
  const draw = () => {
    const open = box.dataset.open === '1';
    box.innerHTML = `
      <button class="siri-head" data-toggle aria-expanded="${open}">
        <span>${icon('loud')} <b>Siri: «Статус тревоги»</b></span>
        <span class="chev ${open ? 'open' : ''}">${icon('chevron')}</span></button>
      ${open ? `
      <p class="small muted">Скажи «Привет, Siri, статус тревоги» — она ответит, есть ли тревога в твоих зонах,
        какой уровень угрозы и сколько длится. Работает в AirPods и прямо с циферблата Apple Watch.</p>
      ${tok ? `
      <ol class="siri-steps small">
        <li>Нажми <b>«Скопировать ссылку»</b> ниже.</li>
        <li>Открой приложение <b>«Команды»</b> → <b>+</b> (новая команда).</li>
        <li>Добавь действие <b>«Получить содержимое URL»</b> и вставь ссылку вместо «URL».</li>
        <li>Добавь действие <b>«Показать результат»</b>. Siri прочитает его вслух, а на часах он покажется текстом.</li>
        <li>Назови команду <b>«Статус тревоги»</b> (нажми на название сверху) → «Готово».</li>
      </ol>
      <p class="small"><b>На циферблат Apple Watch:</b></p>
      <ol class="siri-steps small">
        <li>В «Командах» открой «Статус тревоги» → значок ⓘ → включи <b>«Показывать на Apple Watch»</b>.</li>
        <li>На часах зажми циферблат → <b>«Изменить»</b> → вкладка с расширениями → выбери место →
          <b>«Быстрые команды»</b> → «Статус тревоги».</li>
        <li>Теперь одно касание по циферблату — и часы покажут, есть ли тревога, уровень и сколько длится.</li>
      </ol>
      <div class="btn-row">
        <button class="sm" data-copy>${icon('copy')} Скопировать ссылку</button>
        <button class="secondary sm" data-test>${icon('loud')} Проверить</button>
      </div>
      <p class="small muted siri-out" hidden></p>
      <button class="link-btn sm" data-regen style="margin-top:10px">${icon('repeat')} Новая ссылка (старая перестанет работать)</button>
      <p class="small muted">Ссылка личная: по ней видно только состояние твоих зон. Никому её не отправляй.</p>`
      : `<button class="sm" data-make>${icon('plus')} Создать ссылку для Siri</button>`}` : ''}`;
  };
  const load = async () => {
    const { data } = await db.from('siri_tokens').select('token').maybeSingle();
    tok = data?.token || null;
  };
  try { await load(); } catch { /* таблицы ещё нет / офлайн */ }
  draw();

  box.addEventListener('click', async (e) => {
    if (e.target.closest('[data-toggle]')) { box.dataset.open = box.dataset.open === '1' ? '' : '1'; return draw(); }
    if (e.target.closest('[data-make]')) {
      const { data, error } = await db.from('siri_tokens').upsert({ token: newToken() }).select().single();
      if (error) return toast(error.message);
      tok = data.token; draw();
    } else if (e.target.closest('[data-copy]')) {
      try { await navigator.clipboard.writeText(siriUrl(tok)); toast('Ссылка скопирована — вставь её в «Команды»'); }
      catch { toast('Не удалось скопировать'); }
    } else if (e.target.closest('[data-test]')) {
      const out = box.querySelector('.siri-out');
      out.hidden = false; out.textContent = 'Проверяю…';
      try {
        const text = await fetch(siriUrl(tok), { cache: 'no-store' }).then((r) => r.text());
        out.innerHTML = `Siri скажет: «${esc(text)}»`;
        if ('speechSynthesis' in window) {
          const u = new SpeechSynthesisUtterance(text); u.lang = 'ru-RU'; speechSynthesis.cancel(); speechSynthesis.speak(u);
        }
      } catch (err) { out.textContent = 'Ошибка: ' + (err.message || err); }
    } else if (e.target.closest('[data-regen]')) {
      confirmSheet({
        title: 'Новая ссылка для Siri?', text: 'Старая перестанет работать — в «Командах» нужно будет вставить новую.', ok: 'Сделать новую',
        onOk: async () => {
          const { data, error } = await db.from('siri_tokens').upsert({ token: newToken() }).select().single();
          if (error) return toast(error.message);
          tok = data.token; draw(); toast('Готово — обнови ссылку в «Командах»');
        },
      });
    }
  });
}
