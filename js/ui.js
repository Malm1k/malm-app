// Мелкие общие помощники интерфейса.
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function deviceName() {
  const ua = navigator.userAgent;
  if (/iPad/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/Android/.test(ua)) return 'Android';
  if (/Macintosh/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows';
  return 'Устройство';
}

export function timeAgo(date) {
  const s = Math.round((Date.now() - new Date(date).getTime()) / 1000);
  if (s < 60) return 'только что';
  if (s < 3600) return `${Math.floor(s / 60)} мин назад`;
  if (s < 86400) return `${Math.floor(s / 3600)} ч назад`;
  return new Date(date).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
}

export function fmtSize(b) {
  if (b == null) return '';
  if (b < 1024) return `${b} Б`;
  if (b < 1048576) return `${(b / 1024).toFixed(0)} КБ`;
  return `${(b / 1048576).toFixed(1)} МБ`;
}

let toastTimer;
// action: { label, onClick } — кнопка в уведомлении (например «Отменить»)
export function toast(msg, ms = 2200, action = null) {
  let t = document.getElementById('toast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'toast';
    t.className = 'toast glass';
    document.body.appendChild(t);
  }
  t.textContent = msg;
  if (action) {
    ms = Math.max(ms, 4500);
    const b = document.createElement('button');
    b.className = 'toast-act';
    b.textContent = action.label;
    b.onclick = () => { t.classList.remove('show'); action.onClick(); };
    t.append(b);
  }
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

// Окно подтверждения опасного действия (вместо системного confirm)
export function confirmSheet({ title, text, ok = 'Подтвердить', cancel = 'Отмена', onOk }) {
  const wrap = document.createElement('div');
  wrap.className = 'sheet-backdrop';
  wrap.innerHTML = `
    <div class="sheet glass confirm" role="alertdialog" aria-label="${esc(title)}">
      <div class="sheet-grip"></div>
      <h2>${esc(title)}</h2>
      <p>${esc(text)}</p>
      <div class="btn-row" style="margin-top:16px">
        <button class="danger-fill" data-ok>${esc(ok)}</button>
        <button class="secondary" data-cancel>${esc(cancel)}</button>
      </div>
    </div>`;
  document.body.appendChild(wrap);
  requestAnimationFrame(() => wrap.classList.add('open'));
  const close = () => { wrap.classList.remove('open'); setTimeout(() => wrap.remove(), 250); };
  wrap.addEventListener('click', async (e) => {
    if (e.target === wrap || e.target.closest('[data-cancel]')) return close();
    const b = e.target.closest('[data-ok]');
    if (!b) return;
    b.disabled = true;
    b.textContent = 'Подожди…';
    try { await onOk?.(); } finally { close(); }
  });
}
