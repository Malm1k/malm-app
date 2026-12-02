// MalmDrop Open — владельческая часть: своя «комната» с секретной ссылкой.
// Друг открывает ссылку (open.html#ТОКЕН) без регистрации, кладёт файлы/текст или забирает твои.
// Сама страница комнаты — open.html + js/open.js, сервер — Edge Function open-drop.
import { esc, toast, confirmSheet } from './ui.js';
import { icon } from './icons.js';

const newToken = () => {
  const b = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
export const roomUrl = (token) => new URL(`open.html#${token}`, location.href.split('#')[0]).href;

async function getRoom(db) {
  const { data, error } = await db.from('open_rooms').select('*').maybeSingle();
  if (error) throw error;
  if (data) return data;
  const { data: made, error: e2 } = await db.from('open_rooms').insert({ token: newToken() }).select().single();
  if (e2) throw e2;
  return made;
}

export async function openRoomSheet(db) {
  const wrap = document.createElement('div');
  wrap.className = 'sheet-backdrop';
  wrap.innerHTML = `<div class="sheet glass" role="dialog" aria-label="MalmDrop Open"><div class="sheet-grip"></div><p class="muted">Загрузка…</p></div>`;
  document.body.appendChild(wrap);
  requestAnimationFrame(() => wrap.classList.add('open'));
  const close = () => { wrap.classList.remove('open'); setTimeout(() => wrap.remove(), 250); };

  let room;
  const draw = () => {
    const url = roomUrl(room.token);
    wrap.innerHTML = `
      <div class="sheet glass" role="dialog" aria-label="MalmDrop Open">
        <div class="sheet-grip"></div>
        <div class="sheet-head"><h2>MalmDrop Open</h2>
          <button class="icon-btn" data-close aria-label="Закрыть">${icon('x')}</button></div>
        <p class="muted small">Отдельная страница без регистрации. Дай ссылку другу: он кладёт туда файлы или текст,
          ты забираешь — или наоборот. Файлы хранятся 3 дня, до 200 МБ каждый.</p>
        <div class="open-link"><span>${esc(url)}</span></div>
        <div class="btn-row">
          <button data-copy>${icon('copy')} Копировать ссылку</button>
          ${navigator.share ? `<button class="secondary" data-share>${icon('share')} Поделиться</button>` : ''}
          <a class="btn secondary" href="${esc(url)}" target="_blank" rel="noopener">${icon('open')} Открыть</a>
        </div>
        <button class="link-btn sm" data-regen style="margin-top:14px">${icon('repeat')} Новая ссылка (старая перестанет работать)</button>
      </div>`;
  };
  try {
    room = await getRoom(db);
    draw();
  } catch (e) {
    wrap.querySelector('.sheet').innerHTML = `<div class="sheet-grip"></div><p>Не удалось открыть комнату: ${esc(e.message || e)}</p>`;
  }

  wrap.addEventListener('click', async (e) => {
    if (e.target === wrap || e.target.closest('[data-close]')) return close();
    if (!room) return;
    const url = roomUrl(room.token);
    if (e.target.closest('[data-copy]')) {
      try { await navigator.clipboard.writeText(url); toast('Ссылка скопирована'); } catch { toast('Не удалось скопировать'); }
    } else if (e.target.closest('[data-share]')) {
      navigator.share({ title: 'MalmDrop Open', text: 'Закинь файлы сюда:', url }).catch(() => {});
    } else if (e.target.closest('[data-regen]')) {
      confirmSheet({
        title: 'Сделать новую ссылку?', text: 'Старая ссылка перестанет работать. Файлы в комнате сохранятся.', ok: 'Сделать новую',
        onOk: async () => {
          const { data, error } = await db.from('open_rooms').update({ token: newToken() }).eq('id', room.id).select().single();
          if (error) return toast(error.message);
          room = data;
          draw();
          toast('Новая ссылка готова');
        },
      });
    }
  });
}
