// Корзина для задач и напоминаний.
// Удаление = пометка deleted_at (можно восстановить). Через 7 дней сервер (malm-tick) удаляет навсегда.
import { mutate, cacheSet } from './offline.js';
import { esc, toast, timeAgo, confirmSheet } from './ui.js';
import { icon } from './icons.js';

export const TRASH_DAYS = 7;
export const alive = (rows) => rows.filter((r) => !r.deleted_at);
export const trashed = (rows) => rows.filter((r) => r.deleted_at).sort((a, b) => b.deleted_at.localeCompare(a.deleted_at));

// Мягкое удаление с кнопкой «Отменить» в уведомлении.
// rows — общий массив модуля (меняется на месте), after() — перерисовать.
export async function softDelete({ table, rows, row, after }) {
  row.deleted_at = new Date().toISOString();
  cacheSet(table, rows);
  after();
  toast('Перемещено в корзину', 4500, { label: 'Отменить', onClick: () => restore({ table, rows, row, after }) });
  const res = await mutate({ table, op: 'update', id: row.id, patch: { deleted_at: row.deleted_at } });
  if (res.error) toast(res.error.message);
}

export async function restore({ table, rows, row, after }) {
  row.deleted_at = null;
  cacheSet(table, rows);
  after();
  const res = await mutate({ table, op: 'update', id: row.id, patch: { deleted_at: null } });
  if (res.error) toast(res.error.message);
}

async function destroy({ table, rows, row }) {
  const i = rows.indexOf(row);
  if (i >= 0) rows.splice(i, 1);
  cacheSet(table, rows);
  const res = await mutate({ table, op: 'delete', id: row.id });
  if (res.error) toast(res.error.message);
}

// Кнопка «Корзина (N)» внизу списка
// Кнопка «Корзина» в заголовке списка — видна всегда, с числом удалённых
export const trashButton = (rows) => {
  const n = trashed(rows).length;
  return `<button class="trash-link" data-trash aria-label="Корзина">${icon('trash')} Корзина${n ? ` <b>${n}</b>` : ''}</button>`;
};

// Панель корзины. label(row) — заголовок записи.
export function openTrash({ table, rows, label, after }) {
  const wrap = document.createElement('div');
  wrap.className = 'sheet-backdrop';
  document.body.appendChild(wrap);
  const draw = () => {
    const list = trashed(rows);
    wrap.innerHTML = `
      <div class="sheet glass" role="dialog" aria-label="Корзина">
        <div class="sheet-grip"></div>
        <div class="sheet-head"><h2>Корзина</h2>
          <button class="icon-btn" data-close aria-label="Закрыть">${icon('x')}</button></div>
        <p class="muted small">Удалённое хранится ${TRASH_DAYS} дней, потом стирается навсегда.</p>
        <div class="trash-list">
          ${list.length ? list.map((r) => `
            <div class="trash-row" data-id="${r.id}">
              <div class="trash-body"><div>${esc(label(r))}</div>
                <div class="muted small">удалено ${timeAgo(r.deleted_at)}</div></div>
              <button class="secondary sm" data-restore>${icon('undo')} Вернуть</button>
              <button class="icon-btn" data-kill aria-label="Удалить навсегда">${icon('x')}</button>
            </div>`).join('') : '<p class="muted">Корзина пуста</p>'}
        </div>
        ${list.length ? `<button class="secondary danger" data-empty style="margin-top:12px">Очистить корзину</button>` : ''}
      </div>`;
  };
  draw();
  requestAnimationFrame(() => wrap.classList.add('open'));
  const close = () => { wrap.classList.remove('open'); setTimeout(() => wrap.remove(), 250); };
  wrap.addEventListener('click', async (e) => {
    if (e.target === wrap || e.target.closest('[data-close]')) return close();
    const row = rows.find((r) => r.id === e.target.closest('.trash-row')?.dataset.id);
    if (e.target.closest('[data-restore]') && row) {
      await restore({ table, rows, row, after });
      draw();
    } else if (e.target.closest('[data-kill]') && row) {
      await destroy({ table, rows, row });
      after(); draw();
    } else if (e.target.closest('[data-empty]')) {
      confirmSheet({
        title: 'Очистить корзину?', text: 'Записи будут удалены навсегда на всех устройствах.', ok: 'Удалить навсегда',
        onOk: async () => { for (const r of trashed(rows)) await destroy({ table, rows, row: r }); after(); draw(); },
      });
    }
  });
}
