// Вкладка «Война»: карта тревог (области → районы → громады; Киев отдельно), сводка активных тревог
// (свёрнута, раскрывается по областям), выбор мест для push с уровнями (🟡/🔴), ссылки на карты дронов.
// Данные пишет серверная функция malm-tick в alert_state (key, level, threats). Клиент не ходит в alerts.in.ua.
import { icon, dot } from '../icons.js';
import { getDb } from '../db.js';
import { getUser, renderLogin } from '../auth.js';
import { esc, toast } from '../ui.js';
import { fetchTargets, drawTargets, project, KM_PER_UNIT, TYPE_RU, dirRu, ago, placeRu, labelRu } from '../targets.js';

const projectPt = (t) => project(t.lon, t.lat);
// «3 БпЛА, 1 ракета»
function summarize(list) {
  const by = {};
  for (const t of list) by[TYPE_RU[t.type] || 'цель'] = (by[TYPE_RU[t.type] || 'цель'] || 0) + (t.count > 1 ? t.count : 1);
  return Object.entries(by).map(([k, n]) => `${n} ${k}`).join(', ');
}
import { VIEWBOX, OBLASTS, RAIONS } from '../data/ukraine-map.js';
import { ruPlace, OBLAST_RU } from '../i18n-ua.js';
import { renderPushCard } from '../push.js';
import { renderSiriCard } from '../siri.js';
import { local, fromLocal } from '../schedule.js';

let channel = null;
let hromadaData = null;   // ленивый слой громад (js/data/hromadas.json)

const OBL_BY_UID = Object.fromEntries(OBLASTS.map((o) => [String(o.uid), o]));
const RAION_BY_KEY = Object.fromEntries(RAIONS.map((r) => [r.k, r]));
// В картах OCHA Чернобыльская зона — отдельный контур, а для тревог она часть Вышгородского района
// (так на официальной карте): закрашиваем её вместе с районом, нажатие показывает статус района.
const PART_OF = { '14|Чорнобильська зона відчуження': '14|Вишгородський район' };
const PARTS = {};
for (const [k, parent] of Object.entries(PART_OF)) (PARTS[parent] ||= []).push(k);
const THREAT_RU = {
  ballistic_missiles: 'баллистика', mig31k_departure: 'МиГ-31К', cruise_missiles: 'крылатые ракеты',
  unspecified_missiles: 'ракеты', strategic_aircraft_activity: 'стратег. авиация', tactic_aircraft_activity: 'такт. авиация',
  guided_aerial_bombs: 'КАБы', drones: 'дроны', air_defense: 'ПВО',
};
const DANGER = new Set(['ballistic_missiles', 'mig31k_departure', 'cruise_missiles', 'unspecified_missiles']);
const RANK = { yellow: 1, red: 2 };

const oblName = (uid) => OBL_BY_UID[String(uid)]?.ru || String(uid);
const maxLevel = (arr) => arr.filter(Boolean).reduce((m, s) => (!m || RANK[s.level] > RANK[m] ? s.level : m), null);
// Начало тревоги: started_at от alerts.in.ua (если сервер ещё не записал — время смены уровня)
const startOf = (s) => s?.started_at || s?.changed_at;
// Длительность: «2 д 3 ч 15 мин»
function dur(fromIso) {
  const m = Math.max(0, Math.floor((Date.now() - new Date(fromIso)) / 60000));
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  if (!m) return 'меньше минуты';
  return [d && `${d} д`, h && `${h} ч`, mm && `${mm} мин`].filter(Boolean).join(' ');
}
const hhmm = (iso) => {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  return d.toLocaleString('ru-RU', sameDay ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};
const plural = (n, a, b, c) => (n % 10 === 1 && n % 100 !== 11 ? a : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? b : c);
const ui = (() => { try { return JSON.parse(localStorage.getItem('malm.war') || '{}'); } catch { return {}; } })();
const saveUi = () => { try { localStorage.setItem('malm.war', JSON.stringify(ui)); } catch { /* приватный режим */ } };

function loadHromadas() {
  if (!hromadaData) {
    hromadaData = fetch('./js/data/hromadas.json').then((r) => r.json()).then((list) => {
      const byKey = {};
      for (const h of list) byKey[h.k] = h;
      return { list, byKey };
    });
  }
  return hromadaData;
}

export default {
  id: 'war',
  title: 'Война',
  icon: icon('shield'),
  async render(el) {
    const user = await getUser();
    if (!user) return renderLogin(el, () => this.render(el), 'Войди, чтобы видеть карту тревог');
    const db = await getDb();

    el.innerHTML = `
      <div id="my-status"></div>
      <div class="war-layout"><div class="col">
      <div class="card map-card">
        <div class="map-head">
          <h2>Карта тревог</h2>
          <span class="map-tools">
            <button class="chip" id="replay-btn" title="Повтор карты за последние 24 часа">${icon('repeat')} 24 ч</button>
            <button class="chip t-toggle ${ui.targets === false ? '' : 'on'}" id="t-toggle" title="Дроны, ракеты, КАБы на карте">Цели <b id="t-count"></b></button>
            <span class="badge" id="upd">—</span>
          </span>
        </div>
        <div class="map-wrap">
        <div class="map-zoom">
          <button class="icon-btn" data-z="in" aria-label="Приблизить">${icon('plus')}</button>
          <button class="icon-btn" data-z="out" aria-label="Отдалить">${icon('minus')}</button>
          <button class="icon-btn" data-z="reset" aria-label="Вся карта" hidden>${icon('undo')}</button>
        </div>
        <svg class="ua-map" viewBox="${VIEWBOX}" role="img" aria-label="Карта тревог Украины">
          <g class="l-base">${RAIONS.map((r) => `<path data-k="${esc(r.k)}" d="${r.d}"/>`).join('')}</g>
          <g class="l-obl"></g>
          <g class="l-raion"></g>
          <g class="l-hrom"></g>
          <g class="l-lines">${RAIONS.filter((r) => r.k.includes('|') && !PART_OF[r.k] && !PARTS[r.k]).map((r) => `<path d="${r.d}"/>`).join('')}</g>
          <g class="l-border">${OBLASTS.map((o) => `<path data-u="${o.uid}" d="${o.d}"/>`).join('')}</g>
          <g class="l-targets" ${ui.targets === false ? 'display="none"' : ''}></g>
        </svg>
        </div>
        <div class="replay" id="replay" hidden>
          <div class="replay-row">
            <button class="icon-btn" id="rp-play" aria-label="Воспроизвести">${icon('play')}</button>
            <input type="range" id="rp-range" min="0" max="288" step="1" value="288" aria-label="Время">
            <button class="secondary sm" id="rp-exit">Сейчас</button>
          </div>
          <div class="replay-info small"><b id="rp-time">—</b> <span class="muted" id="rp-sum"></span></div>
        </div>
        <div class="map-info small" id="map-info"><span class="muted">Нажми на район — покажу статус</span></div>
        <div class="legend">
          <span><i class="lg red"></i>Красная (ракеты, авиация)</span>
          <span><i class="lg yellow"></i>Жёлтая (дроны)</span>
          <span><i class="lg none"></i>Нет тревоги</span>
          <span><i class="lg tg drone"></i>Дроны</span>
          <span><i class="lg tg missile"></i>Ракеты</span>
          <span><i class="lg tg kab"></i>КАБы</span>
        </div>
        <div id="targets-box"></div>
      </div>
      </div><div class="col">

      <div class="card" id="now-card"></div>

      <div class="card">
        <h2>Мои уведомления</h2>
        <p class="small muted">Push при начале тревоги, смене уровня, особо опасной угрозе (баллистика, ракеты, МиГ-31К) и отбое.
          ${dot('yellow')} жёлтая тревога, ${dot('red')} красная и особо опасные угрозы.</p>
        <div id="my-locs" class="my-locs"></div>
        <button class="secondary sm" id="add-loc" style="margin-top:10px">${icon('plus')} Добавить место</button>
        <div id="loc-search" hidden style="margin-top:12px">
          <input type="search" id="loc-q" placeholder="Область, район, громада…" autocomplete="off">
          <div id="loc-results" class="loc-results"></div>
          <p class="small muted">Для области — тревога по всей области. Для района/громады — ещё и тревога всей области.</p>
        </div>
        <div id="push" style="margin-top:14px"></div>
        <div id="siri" class="siri-card"></div>
      </div>

      <div class="card" id="hist-card"></div>

      <div class="card">
        <h2>Карты дронов и ракет</h2>
        <p>Приблизительное движение целей — внешние сервисы. Это не официальное оповещение: в укрытие — по сирене.</p>
        <div class="btn-row" style="margin-top:14px">
          <a class="btn" href="https://map.war-monitor.org" target="_blank" rel="noopener">Карта monitor</a>
          <a class="btn secondary" href="https://alerts.in.ua" target="_blank" rel="noopener">alerts.in.ua</a>
        </div>
      </div>
      </div></div>`;

    const svg = el.querySelector('.ua-map');
    const nowCard = el.querySelector('#now-card');
    let state = [];          // строки alert_state с активной тревогой
    let byKey = {};          // key → строка

    // ---------------- карта ----------------
    async function drawMap(src = state) {
      const pick = (t) => src.filter((s) => s.location_type === t);
      svg.querySelector('.l-obl').innerHTML = pick('oblast').map((s) => {
        const o = OBL_BY_UID[s.location_uid];
        return o ? `<path class="${s.level}" data-k="${esc(s.key || s.location_uid)}" d="${o.d}"/>` : '';
      }).join('');
      svg.querySelector('.l-raion').innerHTML = pick('raion').map((s) => {
        const r = RAION_BY_KEY[s.key];
        const extra = (PARTS[s.key] || []).map((k) => `<path class="${s.level}" data-k="${esc(s.key)}" d="${RAION_BY_KEY[k].d}"/>`).join('');
        return r ? `<path class="${s.level}" data-k="${esc(s.key)}" d="${r.d}"/>${extra}` : '';
      }).join('');
      const hro = pick('hromada');
      if (hro.length) {
        const H = await loadHromadas();
        svg.querySelector('.l-hrom').innerHTML = hro.map((s) => {
          const h = H.byKey[s.key];
          return h ? `<path class="${s.level}" data-k="${esc(s.key)}" d="${h.d}"/>` : '';
        }).join('');
      } else {
        svg.querySelector('.l-hrom').innerHTML = '';
      }
    }

    // Нажатие на карту — что здесь сейчас
    svg.addEventListener('click', async (e) => {
      if (dragged) return;
      const tg = e.target.closest('[data-c]');
      if (tg) return clickGroup(groups[+tg.dataset.c]);
      const p = e.target.closest('path[data-k]');
      if (!p) return;
      const info = el.querySelector('#map-info');
      const k = PART_OF[p.dataset.k] || p.dataset.k;
      const isH = k.endsWith('громада');
      const H = isH ? await loadHromadas() : null;
      const raionKey = isH ? H.byKey[k]?.r : RAION_BY_KEY[k] ? k : null;
      const oblUid = k.includes('|') ? k.split('|')[0] : k;
      let name;
      if (isH) name = ruPlace(k.split('|')[1]);
      else if (RAION_BY_KEY[k]?.ru && k.includes('|')) name = RAION_BY_KEY[k].ru;
      else name = oblName(oblUid);
      const lvl = maxLevel([byKey[k], raionKey && byKey[raionKey], byKey[oblUid]]);
      let inside = 0;
      if (!lvl && raionKey && !isH) {
        const Hh = await loadHromadas();
        inside = state.filter((s) => s.location_type === 'hromada' && Hh.byKey[s.key]?.r === raionKey).length;
      }
      const where = k.includes('|') ? ` · <span class="muted">${esc(oblName(oblUid))}</span>` : '';
      info.innerHTML = `<b>${esc(name)}</b>${where} — ${
        lvl ? `<span class="lvl-${lvl}">${dot(lvl)}${lvl === 'red' ? 'красная тревога' : 'жёлтая тревога'}</span>` : `${dot('ok')}нет тревоги`}${
        inside ? ` · тревога в ${inside} ${plural(inside, 'громаде', 'громадах', 'громадах')}` : ''}`;
    });

    // ---------------- приближение карты ----------------
    // Щипок двумя пальцами, перетаскивание, Ctrl/⌘ + колесо (или щипок на тачпаде), кнопки +/−.
    const W0 = 1000, H0 = 667, MINW = W0 / 10;
    const vb = { x: 0, y: 0, w: W0 };
    const mapPx = () => vb.w / (svg.clientWidth || 600);
    let raf = 0;
    function applyVb() {
      vb.w = Math.min(W0, Math.max(MINW, vb.w));
      const h = (vb.w * H0) / W0;
      vb.x = Math.min(W0 - vb.w, Math.max(0, vb.x));
      vb.y = Math.min(H0 - h, Math.max(0, vb.y));
      svg.setAttribute('viewBox', `${vb.x.toFixed(2)} ${vb.y.toFixed(2)} ${vb.w.toFixed(2)} ${h.toFixed(2)}`);
      const zoomed = vb.w < W0 - 0.5;
      svg.classList.toggle('zoomed', zoomed);
      el.querySelector('[data-z="reset"]').hidden = !zoomed;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(redrawTargets);
    }
    function zoomAt(ux, uy, factor) {
      const nw = Math.min(W0, Math.max(MINW, vb.w / factor));
      vb.x = ux - ((ux - vb.x) * nw) / vb.w;
      vb.y = uy - ((uy - vb.y) * nw) / vb.w;
      vb.w = nw;
      applyVb();
    }
    const toUnits = (cx, cy) => {
      const r = svg.getBoundingClientRect();
      return [vb.x + ((cx - r.left) / r.width) * vb.w, vb.y + ((cy - r.top) / r.height) * ((vb.w * H0) / W0)];
    };
    el.querySelector('.map-zoom').addEventListener('click', (e) => {
      const b = e.target.closest('[data-z]');
      if (!b) return;
      const cx = vb.x + vb.w / 2, cy = vb.y + (vb.w * H0) / W0 / 2;
      if (b.dataset.z === 'in') zoomAt(cx, cy, 2);
      else if (b.dataset.z === 'out') zoomAt(cx, cy, 0.5);
      else { vb.x = 0; vb.y = 0; vb.w = W0; applyVb(); }
    });
    svg.addEventListener('wheel', (e) => {
      if (!e.ctrlKey && !e.metaKey) return;          // обычная прокрутка — листает страницу
      e.preventDefault();
      const [ux, uy] = toUnits(e.clientX, e.clientY);
      zoomAt(ux, uy, Math.exp(-e.deltaY * 0.01));
    }, { passive: false });
    // Перетаскивание мышью (когда карта приближена)
    let dragged = false, mdown = null;
    svg.addEventListener('mousedown', (e) => { if (vb.w < W0) mdown = { x: e.clientX, y: e.clientY, vx: vb.x, vy: vb.y }; dragged = false; });
    window.addEventListener('mousemove', (e) => {
      if (!mdown || !alive()) return;
      const dx = e.clientX - mdown.x, dy = e.clientY - mdown.y;
      if (!dragged && Math.hypot(dx, dy) < 4) return;
      dragged = true;
      const k = vb.w / svg.getBoundingClientRect().width;
      vb.x = mdown.vx - dx * k; vb.y = mdown.vy - dy * k;
      applyVb();
    });
    window.addEventListener('mouseup', () => { mdown = null; setTimeout(() => { dragged = false; }, 0); });
    // Пальцы: два — щипок, один — сдвиг (только если приближено, иначе листаем страницу)
    let touch = null;
    const tinfo = (ts) => {
      const [a, b] = [ts[0], ts[1]];
      return b ? { cx: (a.clientX + b.clientX) / 2, cy: (a.clientY + b.clientY) / 2, d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) }
        : { cx: a.clientX, cy: a.clientY, d: 0 };
    };
    svg.addEventListener('touchstart', (e) => {
      const i = tinfo(e.touches);
      touch = { ...i, n: e.touches.length, vx: vb.x, vy: vb.y, vw: vb.w, moved: false };
      if (e.touches.length === 2) e.preventDefault();
    }, { passive: false });
    svg.addEventListener('touchmove', (e) => {
      if (!touch) return;
      const i = tinfo(e.touches);
      if (e.touches.length === 2 && touch.n === 2 && touch.d) {
        e.preventDefault();
        touch.moved = true;
        const r = svg.getBoundingClientRect();
        const nw = Math.min(W0, Math.max(MINW, (touch.vw * touch.d) / i.d));
        // точка между пальцами остаётся под пальцами
        const ux0 = touch.vx + ((touch.cx - r.left) / r.width) * touch.vw;
        const uy0 = touch.vy + ((touch.cy - r.top) / r.width) * touch.vw;
        vb.w = nw;
        vb.x = ux0 - ((i.cx - r.left) / r.width) * nw;
        vb.y = uy0 - ((i.cy - r.top) / r.width) * nw;
        applyVb();
      } else if (e.touches.length === 1 && touch.n === 1 && touch.vw < W0) {
        e.preventDefault();
        const dx = i.cx - touch.cx, dy = i.cy - touch.cy;
        if (!touch.moved && Math.hypot(dx, dy) < 6) return;
        touch.moved = true;
        const k = vb.w / svg.getBoundingClientRect().width;
        vb.x = touch.vx - dx * k; vb.y = touch.vy - dy * k;
        applyVb();
      }
    }, { passive: false });
    svg.addEventListener('touchend', (e) => {
      if (touch?.moved) { dragged = true; setTimeout(() => { dragged = false; }, 350); }
      if (!e.touches.length) touch = null;
      else touch = { ...tinfo(e.touches), n: e.touches.length, vx: vb.x, vy: vb.y, vw: vb.w, moved: true };
    });

    // ---------------- цели (NEPTUN) ----------------
    let targets = [];
    let targetsErr = null;
    const tLayer = svg.querySelector('.l-targets');
    let groups = [];
    let selId = null;
    const redrawTargets = () => { groups = drawTargets(tLayer, ui.targets === false ? [] : targets, mapPx(), selId); };
    function clickGroup(g) {
      if (!g) return;
      if (g.items.length === 1) return showTarget(g.items[0].id);
      // Группа: приближаем, чтобы цели разошлись, и пишем, что в ней
      selId = null;
      const by = {};
      for (const t of g.items) by[TYPE_RU[t.type] || 'цель'] = (by[TYPE_RU[t.type] || 'цель'] || 0) + (t.count > 1 ? t.count : 1);
      el.querySelector('#map-info').innerHTML = `<b>Группа целей: ${g.n}</b> · <span class="muted">${esc(Object.entries(by).map(([k, n]) => `${n} ${k}`).join(', '))}</span>
        <div class="muted small">${esc([...new Set(g.items.map(placeRu).filter(Boolean))].slice(0, 3).join('; '))}</div>`;
      // Приближаем так, чтобы ближайшие цели группы разошлись (метки сливаются, если ближе 14 px)
      const pts = g.items.filter((t) => t.lat).map((t) => project(t.lon, t.lat));
      let minD = Infinity;
      for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
        const d = Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]);
        if (d > 0.01) minD = Math.min(minD, d);
      }
      const needW = minD === Infinity ? vb.w / 3 : (minD / 16) * (svg.clientWidth || 600);
      const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length, cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
      zoomAt(cx, cy, Math.max(2, vb.w / needW));
    }
    function showTarget(id) {
      const t = targets.find((x) => x.id === id);
      if (!t) return;
      selId = id;
      redrawTargets();
      el.querySelector('#map-info').innerHTML = `<b>${esc(labelRu(t))}</b>${t.heading != null ? ` · ${dirRu(t.heading)}` : ''} · <span class="muted">${esc(placeRu(t))}</span>
        <div class="muted small">${esc(t.explanationShort || '')} · ${ago(t.updatedAt || t.confirmedAt)}${t.uncertaintyKm ? ` · точность ±${t.uncertaintyKm} км` : ''}</div>`;
    }
    // Насколько цель близко к моим зонам: 0 — внутри зоны, иначе км до границы (по прямоугольнику контура).
    // Цели без точки (известна только область) — 0, если это область моей зоны, иначе в конец списка.
    function zoneShapes() {
      return mine.map((l) => {
        const path = svg.querySelector(`.l-border path[data-u="${CSS.escape(l.location_uid)}"]`)
          || svg.querySelector(`.l-base path[data-k="${CSS.escape(l.location_uid)}"]`);
        if (!path) return null;
        const oblUid = OBL_BY_UID[l.location_uid] ? l.location_uid : l.parents?.[l.parents.length - 1];
        return { l, path, box: path.getBBox(), oblTitle: OBL_BY_UID[oblUid]?.title };
      }).filter(Boolean);
    }
    function nearOf(t, shapes) {
      let best = { km: Infinity, l: null };
      for (const z of shapes) {
        let km;
        if (t.areaOnly || !t.lat) km = t.region && t.region === z.oblTitle ? 0 : Infinity;
        else {
          const [x, y] = project(t.lon, t.lat);
          let inside = false;
          try { inside = z.path.isPointInFill(new DOMPoint(x, y)); } catch { /* старый браузер */ }
          const b = z.box;
          const dx = Math.max(b.x - x, 0, x - (b.x + b.width)), dy = Math.max(b.y - y, 0, y - (b.y + b.height));
          km = inside ? 0 : Math.max(1, Math.round(Math.hypot(dx, dy) * KM_PER_UNIT));
        }
        if (km < best.km) best = { km, l: z.l };
      }
      return best;
    }
    const nearTxt = (n) => (!n.l || n.km === Infinity ? '' : n.km === 0 ? `в твоей зоне: ${placeLabel(n.l)}` : `≈${n.km} км от: ${placeLabel(n.l)}`);

    function drawTargetList() {
      const box = el.querySelector('#targets-box');
      el.querySelector('#t-count').textContent = targets.length ? targets.length : '';
      if (ui.targets === false) { box.innerHTML = ''; return; }
      const shapes = zoneShapes();
      const rows = targets.map((t) => ({ t, n: nearOf(t, shapes) }));
      // Сначала ближайшие к моим зонам, при равенстве — опаснее
      if (shapes.length) rows.sort((a, b) => a.n.km - b.n.km);
      const open = ui.tOpen === true;   // по умолчанию свёрнуто
      const top = rows[0];
      const summary = !targets.length ? 'не видно' : `${targets.length}${top && top.n.km !== Infinity && shapes.length ? ` · ближайшая ${top.n.km === 0 ? 'в твоей зоне' : `≈${top.n.km} км`}` : ''}`;
      const head = `<button class="t-head-btn" id="t-open" aria-expanded="${open}">
          <span><b>В воздухе</b> <span class="muted">· ${summary}</span></span>
          <span class="chev ${open ? 'open' : ''}">${icon('chevron')}</span></button>`;
      const credit = `<a class="t-credit muted" href="https://neptun.in.ua/" target="_blank" rel="noopener">Дані: Карта повітряних тривог — NEPTUN</a>`;
      if (targetsErr && !targets.length) { box.innerHTML = `${head}${credit}<p class="small muted">Цели недоступны: ${esc(targetsErr)}</p>`; return; }
      if (!open) { box.innerHTML = head + credit; return; }
      box.innerHTML = head + credit + (rows.length ? `<div class="t-list">${rows.slice(0, ui.tAll ? 99 : 6).map(({ t, n }) => `
          <button class="t-row" data-tid="${esc(t.id)}">
            <i class="lg tg ${({ uav: 'drone', fpv: 'drone', recon: 'drone', kab: 'kab' })[t.type] || (/missile|ballistic|mig31k/.test(t.type) ? 'missile' : 'other')}"></i>
            <span class="t-txt"><span><b>${esc(labelRu(t))}</b>${t.heading != null ? ` <span class="muted">${dirRu(t.heading)}</span>` : ''}</span>
              ${nearTxt(n) ? `<span class="small t-near ${n.km === 0 ? 'in' : ''}">${esc(nearTxt(n))}</span>` : ''}
              <span class="muted small">${esc(placeRu(t)) || '—'}${t.areaOnly ? ' (только область)' : ''} · ${ago(t.updatedAt || t.confirmedAt)}</span></span>
          </button>`).join('')}</div>
          ${rows.length > 6 ? `<button class="link-btn sm" id="t-more">${ui.tAll ? 'Свернуть' : `Показать все (${rows.length})`}</button>` : ''}`
        : '<p class="small muted">Сейчас целей не видно.</p>')
        + '<p class="small muted t-note">Неофициальные данные мониторинговых каналов, возможна задержка и неточность. В укрытие — по сирене.</p>';
    }
    el.querySelector('#targets-box').addEventListener('click', (e) => {
      if (e.target.closest('#t-more')) { ui.tAll = !ui.tAll; saveUi(); return drawTargetList(); }
      if (e.target.closest('#t-open')) { ui.tOpen = !(ui.tOpen === true); saveUi(); return drawTargetList(); }
      const row = e.target.closest('[data-tid]');
      if (row) {
        const t = targets.find((x) => x.id === row.dataset.tid);
        showTarget(row.dataset.tid);
        if (t && !t.areaOnly && t.lat) { const [x, y] = project(t.lon, t.lat); zoomAt(x, y, Math.max(1, vb.w / (W0 / 4))); }
        el.querySelector('.map-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
    el.querySelector('#t-toggle').addEventListener('click', (e) => {
      ui.targets = ui.targets === false;
      saveUi();
      e.currentTarget.classList.toggle('on', ui.targets !== false);
      tLayer.style.display = ui.targets === false ? 'none' : '';
      tLayer.removeAttribute('display');
      drawTargetList();
      if (ui.targets !== false) loadTargets();
    });
    async function loadTargets() {
      if (ui.targets === false) return;
      try { targets = await fetchTargets(); targetsErr = null; } catch (e) { targetsErr = e.message || String(e); }
      if (selId && !targets.some((t) => t.id === selId)) selId = null;
      redrawTargets();
      drawTargetList();
      drawStatus();
    }
    // Цели внутри моего места: проверка «точка в фигуре» по контуру района/области на карте
    function targetsIn(l) {
      if (!targets.length) return [];
      const path = svg.querySelector(`.l-border path[data-u="${CSS.escape(l.location_uid)}"]`)
        || svg.querySelector(`.l-base path[data-k="${CSS.escape(l.location_uid)}"]`);
      if (!path?.isPointInFill) return [];
      return targets.filter((t) => {
        if (t.areaOnly || !t.lat) return false;
        const [x, y] = projectPt(t);
        try { return path.isPointInFill(new DOMPoint(x, y)); } catch { return false; }
      });
    }

    // ---------------- «Сейчас»: свёрнутая сводка по областям ----------------
    function drawNow() {
      const groups = {};
      for (const s of state) {
        const o = s.location_type === 'oblast' ? s.location_uid : s.oblast_uid;
        if (!o) continue;
        groups[o] ||= { uid: o, whole: null, parts: [] };
        if (s.location_type === 'oblast') groups[o].whole = s;
        else if (s.location_type !== 'city') groups[o].parts.push(s);   // города дублируют свои громады
      }
      const list = Object.values(groups).map((g) => {
        const all = [g.whole, ...g.parts].filter(Boolean);
        return { ...g, level: maxLevel(all), threats: new Set(all.flatMap((s) => s.threats || [])),
          since: all.reduce((m, s) => (!m || startOf(s) < m ? startOf(s) : m), null) };
      }).filter((g) => g.level)
        .sort((a, b) => RANK[b.level] - RANK[a.level] || Number(!!b.whole) - Number(!!a.whole) || oblName(a.uid).localeCompare(oblName(b.uid), 'ru'));

      const reds = list.filter((g) => g.level === 'red').length;
      const yellows = list.length - reds;
      const danger = [...new Set(list.flatMap((g) => [...g.threats]))].filter((t) => DANGER.has(t));
      const open = !!ui.nowOpen;
      const summary = list.length
        ? [reds && `${dot('red')}${reds} ${plural(reds, 'область', 'области', 'областей')}`, yellows && `${dot('yellow')}${yellows} ${plural(yellows, 'область', 'области', 'областей')}`].filter(Boolean).join(' · ')
        : `${dot('ok')}Тревог нет`;

      nowCard.innerHTML = `
        <button class="fold-head" id="now-toggle" aria-expanded="${open}">
          <span><b class="fold-title">Сейчас</b>
            <span class="small muted">${summary}</span>
            ${danger.length ? `<span class="small down danger-line">${icon('alert')}<b>${danger.map((t) => THREAT_RU[t]).join(', ')}</b></span>` : ''}</span>
          <span class="chev ${open ? 'open' : ''}">${icon('chevron')}</span>
        </button>
        ${open ? `<div class="now-list">${list.length ? list.map((g) => {
          const o = !!ui['o' + g.uid];
          return `<div class="now-obl">
            <button class="now-row" data-toggle="${g.uid}" aria-expanded="${o}">
              <span class="now-name">${esc(oblName(g.uid))}
                <span class="muted small">${g.whole ? 'вся область' : `${g.parts.length} ${plural(g.parts.length, 'район/громада', 'района/громады', 'районов/громад')}`} · ${dur(g.since)}</span></span>
              <span class="badge lvl-${g.level}">${dot(g.level)}${g.level === 'red' ? 'красная' : 'жёлтая'}</span>
              ${g.parts.length || g.threats.size ? `<span class="chev sm ${o ? 'open' : ''}">${icon('chevron')}</span>` : '<span></span>'}
            </button>
            ${o && (g.parts.length || g.threats.size) ? `<div class="now-sub">
              ${g.threats.size ? `<div class="small" style="margin:2px 0 6px">${[...g.threats].map((t) => THREAT_RU[t]).filter(Boolean).join(' · ')}</div>` : ''}
              ${g.parts.sort((a, b) => RANK[b.level] - RANK[a.level] || ruPlace(a.title).localeCompare(ruPlace(b.title), 'ru'))
                .map((s) => `<div class="row small"><span>${esc(ruPlace(s.title))}</span><span>${dot(s.level)}</span></div>`).join('')}
            </div>` : ''}
          </div>`;
        }).join('') : `<p>${dot('ok')}Активных тревог нет</p>`}</div>` : ''}`;
    }

    nowCard.addEventListener('click', (e) => {
      if (e.target.closest('#now-toggle')) { ui.nowOpen = !ui.nowOpen; saveUi(); return drawNow(); }
      const t = e.target.closest('[data-toggle]');
      if (t) { ui['o' + t.dataset.toggle] = !ui['o' + t.dataset.toggle]; saveUi(); drawNow(); }
    });

    async function loadState() {
      const { data, error } = await db.from('alert_state').select('*');
      if (error) { nowCard.innerHTML = `<p>${esc(error.message)}</p>`; return; }
      state = data.filter((s) => s.level);
      byKey = Object.fromEntries(state.map((s) => [s.key || s.location_uid, s]));
      loadedAt = Date.now();
      const { data: cfg } = await db.from('app_config').select('value').eq('key', 'alerts_polled_at').maybeSingle();
      polledAt = cfg?.value || null;
      drawUpd();
      drawNow();
      if (!replay) drawMap();
      drawStatus();
    }

    // ---------------- повтор карты за сутки ----------------
    // Из журнала alert_history: какие места были в тревоге в момент T (шаг 5 мин, 288 шагов = 24 ч).
    let replay = null;
    const STEP = 5 * 60e3, STEPS = 288;
    const rpBox = el.querySelector('#replay');
    async function startReplay() {
      const now = Date.now();
      const from = new Date(now - STEPS * STEP).toISOString();
      el.querySelector('#replay-btn').classList.add('on');
      rpBox.hidden = false;
      el.querySelector('#rp-time').textContent = 'Загрузка…';
      const { data, error } = await db.from('alert_history').select('key,location_uid,location_type,oblast_uid,level,started_at,ended_at')
        .lt('started_at', new Date(now).toISOString()).or(`ended_at.is.null,ended_at.gt.${from}`).limit(10000);
      if (error) { el.querySelector('#rp-time').textContent = 'Ошибка: ' + error.message; return; }
      const rows = data.map((r) => ({ ...r, s: +new Date(r.started_at), e: r.ended_at ? +new Date(r.ended_at) : Infinity }));
      const first = rows.reduce((m, r) => Math.min(m, r.s), Infinity);
      replay = { rows, t0: now - STEPS * STEP, now, v: STEPS, timer: null, first };
      tLayer.style.display = 'none';
      replayFrame(STEPS);
    }
    function replayFrame(v) {
      if (!replay) return;
      replay.v = v;
      el.querySelector('#rp-range').value = v;
      const T = replay.t0 + v * STEP;
      const at = new Map();
      for (const r of replay.rows) {
        if (r.s <= T && r.e > T) {
          const o = at.get(r.key);
          if (!o || RANK[r.level] > RANK[o.level]) at.set(r.key, r);
        }
      }
      const list = [...at.values()];
      drawMap(list);
      const d = new Date(T);
      const day = d.toDateString() === new Date().toDateString() ? 'сегодня' : 'вчера';
      el.querySelector('#rp-time').textContent = v >= STEPS ? 'Сейчас' : `${day}, ${d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
      const obl = new Set(list.map((r) => r.oblast_uid || r.location_uid)).size;
      el.querySelector('#rp-sum').textContent = (list.length ? `· тревога в ${obl} ${plural(obl, 'области', 'областях', 'областях')}` : '· тревог нет')
        + (replay.first > replay.t0 + 30 * 60e3 && T < replay.first ? ' · журнал ещё собирается — данных за это время пока нет' : '');
    }
    function stopPlay() {
      if (replay?.timer) { clearInterval(replay.timer); replay.timer = null; }
      el.querySelector('#rp-play').innerHTML = icon('play');
    }
    function exitReplay() {
      stopPlay();
      replay = null;
      rpBox.hidden = true;
      el.querySelector('#replay-btn').classList.remove('on');
      tLayer.style.display = ui.targets === false ? 'none' : '';
      drawMap();
    }
    el.querySelector('#replay-btn').addEventListener('click', () => (replay ? exitReplay() : startReplay()));
    el.querySelector('#rp-exit').addEventListener('click', exitReplay);
    el.querySelector('#rp-range').addEventListener('input', (e) => { stopPlay(); replayFrame(+e.target.value); });
    el.querySelector('#rp-play').addEventListener('click', () => {
      if (!replay) return;
      if (replay.timer) return stopPlay();
      if (replay.v >= STEPS) replayFrame(0);
      el.querySelector('#rp-play').innerHTML = icon('pause');
      replay.timer = setInterval(() => {
        if (!replay || !alive()) return stopPlay();
        if (replay.v >= STEPS) return stopPlay();
        replayFrame(Math.min(STEPS, replay.v + 2));
      }, 90);
    });

    // ---------------- история моих зон за 3 дня ----------------
    const DAY = 86400e3;
    const histCard = el.querySelector('#hist-card');
    const kyivMidnight = (ts, shift = 0) => { const L = local(ts); return fromLocal(L.y, L.m, L.d + shift, 0, 0); };
    const fmtDur = (ms) => {
      const m = Math.round(ms / 60000), h = Math.floor(m / 60);
      return h ? (m % 60 ? `${h} ч ${m % 60} мин` : `${h} ч`) : `${m} мин`;
    };
    const tm = (ts) => new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    const dayName = (ts) => new Date(ts).toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'short' });
    async function drawHistory() {
      if (!histCard) return;
      if (!mine.length) { histCard.innerHTML = '<h2>История тревог · 3 дня</h2><p class="muted small">Добавь свои места в «Мои уведомления» — здесь будет их история.</p>'; return; }
      const now = Date.now();
      const start = kyivMidnight(now, -2);
      const keys = [...new Set(mine.flatMap((l) => [l.location_uid, ...(l.parents || [])]))];
      const { data, error } = await db.from('alert_history').select('key,level,started_at,ended_at')
        .in('key', keys).lt('started_at', new Date(now).toISOString()).or(`ended_at.is.null,ended_at.gt.${new Date(start).toISOString()}`)
        .order('started_at').limit(5000);
      if (error) { histCard.innerHTML = `<h2>История тревог · 3 дня</h2><p class="small">${esc(error.message)}</p>`; return; }
      const { data: anyRow } = await db.from('alert_history').select('started_at').order('started_at').limit(1);
      const since = anyRow?.[0] ? +new Date(anyRow[0].started_at) : now;
      const days = [kyivMidnight(now, -2), kyivMidnight(now, -1), kyivMidnight(now, 0)];
      const zones = mine.map((l) => {
        const ks = new Set([l.location_uid, ...(l.parents || [])]);
        const segs = data.filter((r) => ks.has(r.key)).map((r) => ({ level: r.level, s: Math.max(start, +new Date(r.started_at)), e: Math.min(now, r.ended_at ? +new Date(r.ended_at) : now) }))
          .filter((x) => x.e > x.s);
        // Слитые тревоги (пересечения разных уровней/родителей — одна тревога)
        const merged = [];
        for (const x of [...segs].sort((a, b) => a.s - b.s)) {
          const last = merged[merged.length - 1];
          if (last && x.s <= last.e + 60e3) { last.e = Math.max(last.e, x.e); if (RANK[x.level] > RANK[last.level]) last.level = x.level; }
          else merged.push({ ...x });
        }
        return { l, segs, merged };
      });
      const open = (ui.histOpen ||= {});
      histCard.innerHTML = `<h2>История тревог · 3 дня</h2>
        ${since > start + 3600e3 ? `<p class="small muted">Журнал собирается с ${dayName(since)}, ${tm(since)} — более ранних данных пока нет.</p>` : ''}
        ${zones.map(({ l, segs, merged }) => {
          const total = merged.reduce((s, x) => s + x.e - x.s, 0);
          const longest = merged.reduce((m, x) => Math.max(m, x.e - x.s), 0);
          const strips = days.map((d0, i) => {
            const d1 = d0 + DAY;
            const bars = segs.filter((x) => x.e > d0 && x.s < d1).sort((a, b) => RANK[a.level] - RANK[b.level]).map((x) => {
              const a = Math.max(x.s, d0), b = Math.min(x.e, d1);
              return `<i class="hb ${x.level}" style="left:${(((a - d0) / DAY) * 100).toFixed(2)}%;width:${Math.max(0.4, ((b - a) / DAY) * 100).toFixed(2)}%" title="${tm(a)}–${tm(b)}"></i>`;
            }).join('');
            const nowMark = i === 2 ? `<i class="hnow" style="left:${(((now - d0) / DAY) * 100).toFixed(2)}%"></i>` : '';
            return `<div class="hday"><span class="hlabel">${i === 2 ? 'Сегодня' : i === 1 ? 'Вчера' : dayName(d0)}</span><div class="hstrip">${bars}${nowMark}</div></div>`;
          }).join('');
          const isOpen = open[l.id];
          return `<div class="hzone">
            <div class="hzone-head"><b>${esc(placeLabel(l))}</b>${oblOf(l) ? ` <span class="muted small">${esc(oblOf(l))}</span>` : ''}</div>
            <div class="small muted">${merged.length ? `${merged.length} ${plural(merged.length, 'тревога', 'тревоги', 'тревог')} · всего ${fmtDur(total)} · самая долгая ${fmtDur(longest)}` : 'Тревог не было'}</div>
            ${strips}
            <div class="haxis"><span>0</span><span>6</span><span>12</span><span>18</span><span>24</span></div>
            ${merged.length ? `<button class="link-btn sm" data-hopen="${l.id}">${isOpen ? 'Скрыть список' : 'Показать список'}</button>
              ${isOpen ? `<div class="hlist">${[...merged].reverse().map((x) => `<div class="hrow">${dot(x.level)}<span>${dayName(x.s)}, ${tm(x.s)}–${x.e >= now - 60e3 ? 'сейчас' : tm(x.e)}</span><span class="muted">${fmtDur(x.e - x.s)}</span></div>`).join('')}</div>` : ''}` : ''}
          </div>`;
        }).join('')}`;
    }
    histCard.addEventListener('click', (e) => {
      const b = e.target.closest('[data-hopen]');
      if (!b) return;
      ui.histOpen = ui.histOpen || {};
      ui.histOpen[b.dataset.hopen] = !ui.histOpen[b.dataset.hopen];
      saveUi();
      drawHistory();
    });
    let loadedAt = 0, polledAt = null;
    // Свежесть данных: когда сервер последний раз опрашивал alerts.in.ua (он делает это каждые ~20 сек)
    function drawUpd() {
      const b = el.querySelector('#upd');
      if (!b) return;
      const age = polledAt ? (Date.now() - new Date(polledAt)) / 1000 : null;
      b.classList.toggle('stale', age != null && age > 180);
      b.textContent = age == null ? hhmm(new Date(loadedAt).toISOString())
        : age < 60 ? 'в прямом эфире' : age > 180 ? `данные от ${hhmm(polledAt)} — сервер не отвечает` : `обновлено ${Math.round(age / 60)} мин назад`;
    }

    // Активные тревоги в моих местах — сверху страницы, с точной длительностью
    function myActive(l) {
      const rows = [byKey[l.location_uid], ...(l.parents || []).map((p) => byKey[p])].filter((s) => s?.level);
      if (!rows.length) return null;
      return { level: maxLevel(rows), since: rows.reduce((m, s) => (!m || startOf(s) < m ? startOf(s) : m), null),
        threats: [...new Set(rows.flatMap((s) => s.threats || []))] };
    }
    function drawStatus() {
      const box = el.querySelector('#my-status');
      if (!box || !mine.length) { if (box) box.innerHTML = ''; return; }
      const act = mine.map((l) => ({ l, a: myActive(l), near: targetsIn(l) })).filter((x) => x.a)
        .sort((x, y) => RANK[y.a.level] - RANK[x.a.level]);
      const nearTxt = (near) => near.length ? `<span class="small ms-near">рядом: ${esc(summarize(near))}</span>` : '';
      box.innerHTML = act.length ? `<div class="card my-status ${act.some((x) => x.a.level === 'red') ? 'red' : 'yellow'}">
          ${act.map(({ l, a, near }) => `<div class="ms-row">
            <span class="ms-name">${dot(a.level)}<b>${esc(placeLabel(l))}</b>
              ${oblOf(l) ? `<span class="muted small ms-obl">${esc(oblOf(l))}</span>` : ''}
              <span class="muted small">${a.level === 'red' ? 'красная' : 'жёлтая'} тревога с ${hhmm(a.since)}${a.threats.length ? ' · ' + a.threats.map((t) => THREAT_RU[t]).filter(Boolean).join(', ') : ''}</span>
              ${nearTxt(near)}</span>
            <span class="ms-dur">${dur(a.since)}</span></div>`).join('')}
        </div>`
        : `<div class="card my-status ok"><div class="ms-row"><span class="ms-name">${dot('ok')}<b>В твоих зонах тревоги нет</b>
            <span class="muted small">${mine.map(placeLabel).join(', ')}</span></span></div></div>`;
    }

    // ---------------- мои места ----------------
    let mine = [];
    async function loadMine() {
      const { data } = await db.from('alert_locations').select('*').order('created_at');
      mine = data || [];
      drawMine();
      drawStatus();
      drawHistory();
      if (el.querySelector('#targets-box')) drawTargetList();
    }
    // Область для района/громады (для самой области и Киева — пусто)
    const oblOf = (l) => (l.parents?.length && !OBL_BY_UID[l.location_uid] ? oblName(l.parents[l.parents.length - 1]) : '');
    function placeLabel(l) {
      if (OBL_BY_UID[l.location_uid]) return oblName(l.location_uid);
      const r = RAION_BY_KEY[l.location_uid];
      if (r?.ru) return r.ru;
      return ruPlace(l.title);
    }
    function drawMine() {
      const box = el.querySelector('#my-locs');
      box.innerHTML = mine.length ? mine.map((l) => {
        const act = myActive(l);
        const lvl = act?.level;
        const obl = l.parents?.length ? oblName(l.parents[l.parents.length - 1]) : '';
        const isObl = OBL_BY_UID[l.location_uid] && !['30', '31'].includes(l.location_uid);
        return `<div class="my-loc" data-id="${l.id}">
          <span class="my-name"><span>${lvl ? dot(lvl) : ''}${esc(placeLabel(l))}</span>${obl ? `<span class="muted small">${esc(obl)}</span>` : ''}
            ${act ? `<span class="small lvl-${lvl}">тревога ${dur(act.since)}</span>` : ''}
            ${isObl ? `<button class="link-btn sm" data-pick="${l.location_uid}">${ui.pick === l.location_uid ? 'Отмена' : 'Только мой район →'}</button>` : ''}</span>
          <span class="btn-row nowrap">
            <button class="chip lv ${l.notify_yellow ? 'on' : ''}" data-lv="notify_yellow" aria-label="Жёлтая тревога" title="Жёлтая тревога">${dot('yellow')}</button>
            <button class="chip lv ${l.notify_red ? 'on' : ''}" data-lv="notify_red" aria-label="Красная тревога" title="Красная тревога">${dot('red')}</button>
            <button class="icon-btn" data-del aria-label="Убрать">${icon('x')}</button>
          </span>
          ${isObl && ui.pick === l.location_uid ? `<div class="raion-pick">
            <p class="small muted">Отметь свой район (можно несколько) — уведомления будут только по нему, плюс тревоги на всю область.</p>
            ${RAIONS.filter((r) => String(r.o) === l.location_uid && r.k.includes('|') && !PART_OF[r.k]).sort((a, b) => (a.ru || '').localeCompare(b.ru || '', 'ru'))
              .map((r) => `<label class="loc"><input type="checkbox" value="${esc(r.k)}"><span>${esc(r.ru || r.k.split('|')[1])}</span></label>`).join('')}
            <button class="sm" data-apply="${l.id}" style="margin-top:8px">Заменить область на выбранные районы</button>
          </div>` : ''}
        </div>`;
      }).join('') : '<p class="small muted">Пока ничего не выбрано.</p>';
    }
    el.querySelector('#my-locs').addEventListener('click', async (e) => {
      const row = e.target.closest('.my-loc');
      if (!row) return;
      const l = mine.find((x) => x.id === row.dataset.id);
      const pick = e.target.closest('[data-pick]');
      if (pick) { ui.pick = ui.pick === pick.dataset.pick ? null : pick.dataset.pick; return drawMine(); }
      if (e.target.closest('.raion-pick') && !e.target.closest('[data-apply]')) return;   // клики по галочкам
      if (e.target.closest('[data-apply]')) {
        const keys = [...row.querySelectorAll('.raion-pick input:checked')].map((i) => i.value);
        if (!keys.length) return toast('Отметь хотя бы один район');
        const rows = keys.map((k) => ({ location_uid: k, title: k.split('|')[1], parents: [l.location_uid],
          notify_yellow: l.notify_yellow, notify_red: l.notify_red }));
        const ins = await db.from('alert_locations').upsert(rows, { onConflict: 'user_id,location_uid' });
        if (ins.error) return toast(ins.error.message);
        await db.from('alert_locations').delete().eq('id', l.id);
        ui.pick = null;
        toast(`Теперь уведомления только по ${keys.length === 1 ? 'району' : 'выбранным районам'}`);
        return loadMine();
      }
      if (e.target.closest('[data-del]')) {
        await db.from('alert_locations').delete().eq('id', l.id);
        toast('Убрано');
        return loadMine();
      }
      const lv = e.target.closest('[data-lv]')?.dataset.lv;
      if (lv) {
        l[lv] = !l[lv];
        drawMine();
        const { error } = await db.from('alert_locations').update({ [lv]: l[lv] }).eq('id', l.id);
        if (error) toast(error.message);
        else toast(`${lv === 'notify_red' ? 'Красные' : 'Жёлтые'}: ${l[lv] ? 'включены' : 'выключены'}`);
      }
    });

    // Поиск мест: области, Киев, районы, громады
    let index = null;
    async function buildIndex() {
      if (index) return index;
      const H = await loadHromadas();
      const ukOf = Object.fromEntries(Object.entries(OBLAST_RU).map(([uk, ru]) => [ru, uk]));
      const items = [];
      for (const o of OBLASTS) {
        items.push({ key: String(o.uid), title: ukOf[o.ru] || (o.uid === 31 ? 'м. Київ' : o.uid === 30 ? 'м. Севастополь' : o.ru),
          ru: o.ru, kind: o.uid === 31 || o.uid === 30 ? 'город' : 'область', parents: [], rank: 0 });
      }
      for (const r of RAIONS) {
        if (!r.k.includes('|') || PART_OF[r.k]) continue;
        const t = r.k.split('|')[1];
        items.push({ key: r.k, title: t, ru: r.ru || ruPlace(t), kind: 'район', parents: [String(r.o)], sub: oblName(r.o), rank: 1 });
      }
      for (const h of H.list) {
        const [o, t] = h.k.split('|');
        items.push({ key: h.k, title: t, ru: ruPlace(t), kind: 'громада', parents: [h.r, o].filter(Boolean),
          sub: [RAION_BY_KEY[h.r]?.ru, oblName(o)].filter(Boolean).join(', '), rank: 2 });
      }
      for (const it of items) it.q = `${it.ru} ${it.title}`.toLowerCase().replace(/['’ʼ]/g, '');
      return (index = items);
    }
    async function search(q) {
      const res = el.querySelector('#loc-results');
      res.innerHTML = '<p class="small muted">Загрузка…</p>';
      const items = await buildIndex();
      q = q.trim().toLowerCase().replace(/['’ʼ]/g, '');
      const found = (q
        ? items.filter((it) => it.q.split(/[\s-]+/).some((w) => w.startsWith(q)))
        : items.filter((it) => it.rank === 0))
        .sort((a, b) => a.rank - b.rank || a.ru.localeCompare(b.ru, 'ru')).slice(0, 40);
      res.innerHTML = found.map((it) => `<button class="loc-res" data-key="${esc(it.key)}">
          <span class="my-name">${esc(it.ru)}${it.sub ? `<span class="muted small">${esc(it.sub)}</span>` : ''}</span>
          <span class="badge">${it.kind}</span></button>`).join('') || '<p class="small muted">Ничего не найдено</p>';
    }
    el.querySelector('#add-loc').addEventListener('click', () => {
      const box = el.querySelector('#loc-search');
      box.hidden = !box.hidden;
      if (!box.hidden) { el.querySelector('#loc-q').focus(); search(''); }
    });
    let qTimer;
    el.querySelector('#loc-q').addEventListener('input', (e) => {
      clearTimeout(qTimer);
      qTimer = setTimeout(() => search(e.target.value), 200);
    });
    el.querySelector('#loc-results').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-key]');
      if (!b) return;
      const it = index.find((x) => x.key === b.dataset.key);
      if (mine.some((m) => m.location_uid === it.key)) return toast('Уже добавлено');
      const { error } = await db.from('alert_locations').insert({ location_uid: it.key, title: it.title, parents: it.parents });
      if (error) return toast(error.message);
      toast(`Добавлено: ${it.ru}`);
      el.querySelector('#loc-search').hidden = true;
      el.querySelector('#loc-q').value = '';
      loadMine();
    });

    renderPushCard(el.querySelector('#push'));
    renderSiriCard(el.querySelector('#siri'), db);
    await loadState();
    await loadMine();

    if (channel) db.removeChannel(channel);
    let t;
    channel = db
      .channel('alerts-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'alert_state' }, () => {
        clearTimeout(t);
        t = setTimeout(() => { if (document.body.contains(svg)) { loadState().then(drawMine); } }, 800);
      })
      .subscribe();

    // Realtime на телефоне засыпает в фоне — поэтому ещё и опрос каждые 20 сек, и сразу при возврате в приложение.
    // Длительности пересчитываются каждые 15 сек без запросов к серверу.
    const alive = () => document.body.contains(svg);
    const refresh = () => { if (alive() && !document.hidden) { loadState().then(drawMine); loadTargets(); } };
    loadTargets();
    const tpoll = setInterval(() => (alive() ? (!document.hidden && loadTargets()) : clearInterval(tpoll)), 10000);
    // Размер значков целей зависит от ширины карты на экране
    let rz;
    window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => alive() && redrawTargets(), 200); });
    const poll = setInterval(() => (alive() ? refresh() : clearInterval(poll)), 20000);
    const tick = setInterval(() => {
      if (!alive()) return clearInterval(tick);
      drawUpd(); drawStatus();
      if (ui.nowOpen) drawNow();
    }, 15000);
    const onVis = () => (alive() ? refresh() : document.removeEventListener('visibilitychange', onVis));
    document.addEventListener('visibilitychange', onVis);
  },
};
