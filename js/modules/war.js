// Вкладка «Война»: карта тревог по областям (жёлтый/красный уровень), список активных тревог,
// выбор мест для push-уведомлений, ссылки на карты дронов.
// Данные о тревогах пишет серверная функция Supabase (опрашивает alerts.in.ua) в таблицу alert_state.
// Клиент НИКОГДА не обращается к alerts.in.ua напрямую — токен хранится только на сервере.
import { getDb } from '../db.js';
import { getUser, renderLogin } from '../auth.js';
import { esc, timeAgo, toast } from '../ui.js';
import { VIEWBOX, REGIONS, CITIES } from '../data/ukraine-map.js';
import { renderPushCard } from '../push.js';

let channel = null;

export default {
  id: 'war',
  title: 'Война',
  icon: '🛡︎',
  async render(el) {
    const user = await getUser();
    if (!user) return renderLogin(el, () => this.render(el), 'Войди, чтобы видеть карту тревог');
    const db = await getDb();

    el.innerHTML = `
      <div class="card map-card">
        <div class="map-head">
          <h2>Карта тревог</h2>
          <span class="badge" id="upd">—</span>
        </div>
        <svg class="ua-map" viewBox="${VIEWBOX}" role="img" aria-label="Карта тревог Украины">
          ${REGIONS.map((r) => `<path data-uid="${r.uid}" d="${r.d}"><title>${esc(r.name)}</title></path>`).join('')}
          ${CITIES.map((c) => `<circle data-uid="${c.uid}" cx="${c.cx}" cy="${c.cy}" r="9"><title>${esc(c.name)}</title></circle>`).join('')}
        </svg>
        <div class="legend">
          <span><i class="lg red"></i>Красная</span>
          <span><i class="lg yellow"></i>Жёлтая (дроны)</span>
          <span><i class="lg partial"></i>Часть громад</span>
          <span><i class="lg none"></i>Нет тревоги</span>
        </div>
      </div>

      <div class="card">
        <h2>Сейчас</h2>
        <div id="active"><p>Загрузка…</p></div>
      </div>

      <div class="card">
        <h2>Карты дронов и ракет</h2>
        <p>Приблизительный рух целей — внешние сервисы. Это не официальное оповещение: в укрытие — по сирене.</p>
        <div class="btn-row" style="margin-top:14px">
          <a class="btn" href="https://map.war-monitor.org" target="_blank" rel="noopener">Карта monitor</a>
          <a class="btn secondary" href="https://alerts.in.ua" target="_blank" rel="noopener">alerts.in.ua</a>
        </div>
      </div>

      <div class="card">
        <h2>Уведомления</h2>
        <p>Выбери области — придёт push при начале тревоги (🟡/🔴) и при отбое 🟢.</p>
        <div id="locs" class="loc-list"></div>
        <div id="push" style="margin-top:14px"></div>
      </div>`;

    const svg = el.querySelector('.ua-map');
    const activeEl = el.querySelector('#active');
    const upd = el.querySelector('#upd');
    const names = Object.fromEntries([...REGIONS, ...CITIES].map((r) => [String(r.uid), r.name]));

    async function loadState() {
      const { data, error } = await db.from('alert_state').select('*');
      if (error) { activeEl.innerHTML = `<p>${esc(error.message)}</p>`; return; }

      // Уровень для каждой области: явная тревога по области, иначе «частичная», если есть тревоги внутри
      const oblast = {};
      for (const s of data) {
        if (!s.level) continue;
        if (s.location_type === 'oblast' || (s.location_type === 'city' && !s.oblast_uid)) {
          oblast[s.location_uid] = s.level;
        } else if (s.oblast_uid && !oblast[s.oblast_uid]) {
          oblast[s.oblast_uid] = 'partial';
        }
      }
      svg.querySelectorAll('[data-uid]').forEach((n) => {
        n.setAttribute('class', oblast[n.dataset.uid] || 'none');
      });

      const rank = { red: 0, yellow: 1 };
      const active = data.filter((s) => s.level).sort((a, b) => rank[a.level] - rank[b.level]);
      if (!data.length) {
        activeEl.innerHTML = `<p>Данных пока нет — серверная часть тревог включится после получения токена alerts.in.ua.</p>`;
        upd.textContent = 'нет данных';
        return;
      }
      const last = data.reduce((m, s) => (s.changed_at > m ? s.changed_at : m), data[0].changed_at);
      upd.textContent = `обновлено ${timeAgo(last)}`;
      activeEl.innerHTML = active.length
        ? active.map((s) => `<div class="row"><span>${esc(s.title || names[s.location_uid] || s.location_uid)}</span>
            <span class="badge lvl-${s.level}">${s.level === 'red' ? '🔴 Красная' : '🟡 Жёлтая'} · ${timeAgo(s.changed_at)}</span></div>`).join('')
        : `<p>🟢 Активных тревог нет</p>`;
    }

    async function loadLocs() {
      const { data } = await db.from('alert_locations').select('*');
      const chosen = Object.fromEntries((data || []).map((l) => [l.location_uid, l]));
      const all = [...CITIES.filter((c) => c.uid === 31), ...REGIONS].sort((a, b) =>
        a.uid === 31 ? -1 : b.uid === 31 ? 1 : a.name.localeCompare(b.name, 'uk'));
      el.querySelector('#locs').innerHTML = all.map((r) => {
        const c = chosen[String(r.uid)];
        return `<label class="loc ${c ? 'on' : ''}">
          <input type="checkbox" data-uid="${r.uid}" data-title="${esc(r.name)}" ${c ? 'checked' : ''}>
          <span>${esc(r.name)}</span></label>`;
      }).join('');
    }

    el.querySelector('#locs').addEventListener('change', async (e) => {
      const cb = e.target;
      if (!cb.matches('input[type=checkbox]')) return;
      cb.closest('.loc').classList.toggle('on', cb.checked);
      const res = cb.checked
        ? await db.from('alert_locations').upsert({ location_uid: cb.dataset.uid, title: cb.dataset.title }, { onConflict: 'user_id,location_uid' })
        : await db.from('alert_locations').delete().eq('location_uid', cb.dataset.uid);
      if (res.error) toast(res.error.message);
      else toast(cb.checked ? `Уведомления: ${cb.dataset.title}` : 'Убрано');
    });

    renderPushCard(el.querySelector('#push'));
    await Promise.all([loadState(), loadLocs()]);

    if (channel) db.removeChannel(channel);
    channel = db
      .channel('alerts-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'alert_state' }, () => {
        if (document.body.contains(svg)) loadState();
      })
      .subscribe();
  },
};
