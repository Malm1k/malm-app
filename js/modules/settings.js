// Экран «Система»: версия, установка на экран Домой, статус сети и базы данных.
import { icon, dot } from '../icons.js';
import { APP_VERSION } from '../config.js';
import { dbStatus } from '../db.js';
import { getUser, signOut } from '../auth.js';
import { esc } from '../ui.js';
import { renderPushCard } from '../push.js';
import { isStandalone, installHint, canPromptInstall, promptInstall } from '../install.js';

export default {
  id: 'settings',
  title: 'Система',
  icon: icon('settings'),
  inTabbar: false,   // открывается шестерёнкой в шапке
  async render(el) {
    const standalone = isStandalone();

    el.innerHTML = `
      <div class="card">
        <div class="row"><span>Версия</span><span class="badge">${APP_VERSION}</span></div>
        <div class="row"><span>Режим</span>
          <span class="badge ${standalone ? 'ok' : 'warn'}">${standalone ? 'Приложение' : 'Браузер'}</span></div>
        <div class="row"><span>Сеть</span>
          <span class="badge ${navigator.onLine ? 'ok' : 'warn'}">${navigator.onLine ? 'Онлайн' : 'Офлайн'}</span></div>
        <div class="row"><span>База данных</span><span class="badge" id="db-badge">проверка…</span></div>
        <div class="row"><span>Аккаунт</span><span class="badge" id="acc">…</span></div>
      </div>
      <div class="card"><h2>Уведомления</h2><div id="push"></div></div>
      <button class="secondary" id="logout" style="display:none;margin-bottom:12px">Выйти из аккаунта</button>
      ${standalone ? '' : `
      <div class="card">
        <h2>Установить как приложение</h2>
        <p>${installHint()}</p>
        <button id="install" style="margin-top:14px;${canPromptInstall() ? '' : 'display:none'}">Установить MALM</button>
      </div>`}
      <button class="secondary" id="reload">Обновить приложение</button>
    `;

    el.querySelector('#reload').addEventListener('click', async () => {
      const regs = (await navigator.serviceWorker?.getRegistrations?.()) || [];
      await Promise.all(regs.map((r) => r.update()));
      location.reload();
    });

    const installBtn = el.querySelector('#install');
    if (installBtn) {
      window.addEventListener('malm:installable', () => (installBtn.style.display = ''), { once: true });
      installBtn.addEventListener('click', async () => {
        if (await promptInstall()) installBtn.textContent = 'Установлено ✓';
      });
    }

    const user = await getUser();
    if (user) renderPushCard(el.querySelector('#push'));
    else el.querySelector('#push').innerHTML = '<p>Войди в аккаунт, чтобы включить уведомления.</p>';
    el.querySelector('#acc').textContent = user ? user.email : 'не выполнен вход';
    if (user) {
      const lo = el.querySelector('#logout');
      lo.style.display = '';
      lo.addEventListener('click', async () => { await signOut(); this.render(el); });
    }

    const s = await dbStatus();
    const badge = el.querySelector('#db-badge');
    if (badge) {
      badge.textContent = s.label;
      badge.className = `badge ${s.ok ? 'ok' : 'warn'}`;
    }
  },
};
