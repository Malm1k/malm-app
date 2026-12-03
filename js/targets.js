// Цели на карте тревог: дроны, ракеты, КАБы — из открытого API NEPTUN (neptun.in.ua/developers).
// NEPTUN собирает сообщения мониторинговых Telegram-каналов и Воздушных сил; это НЕ официальное оповещение.
// Условия API: ссылка на NEPTUN рядом с картой; записи areaOnly (известна только область) не рисуем точкой.
// Проекция совпадает со скриптом сборки карты (OCHA COD-AB, равнопромежуточная с поправкой cos 48.5°).
import { esc } from './ui.js';
import { ruPlace } from './i18n-ua.js';

const API = 'https://neptun.in.ua/api/v1/threats';
const POLL_MS = 10000;   // API просит не чаще раза в 5 сек

const K = Math.cos((48.5 * Math.PI) / 180);
const MINX = 22.137, MAXX = 40.228, MAXY = 52.379;
const S = 1000 / ((MAXX - MINX) * K);
export const project = (lon, lat) => [(lon - MINX) * K * S, (MAXY - lat) * S];
const kmToUnits = (km) => (km / 111.2) * S;

export const TYPE_RU = {
  uav: 'БпЛА', fpv: 'FPV-дрон', recon: 'разведдрон', missile: 'ракета', ballistic: 'баллистика',
  kab: 'КАБ', mig31k: 'МиГ-31К', unknown: 'цель',
};
const KIND = { uav: 'drone', fpv: 'drone', recon: 'drone', missile: 'missile', ballistic: 'missile', mig31k: 'missile', kab: 'kab' };
const kindOf = (t) => KIND[t.type] || 'other';
// Опаснее — выше в списке и поверх на карте
const RANKT = { ballistic: 6, mig31k: 5, missile: 4, kab: 3, uav: 2, fpv: 1, recon: 1 };

const DIRS = ['север', 'северо-восток', 'восток', 'юго-восток', 'юг', 'юго-запад', 'запад', 'северо-запад'];
export const dirRu = (deg) => (deg == null ? '' : `на ${DIRS[Math.round(((deg % 360) + 360) % 360 / 45) % 8]}`);

export function ago(iso) {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso)) / 60000));
  return m < 1 ? 'только что' : m < 60 ? `${m} мин назад` : `${Math.floor(m / 60)} ч ${m % 60} мин назад`;
}
export const placeRu = (t) => [t.locality && ruPlace(t.locality), t.region && ruPlace(t.region)].filter(Boolean).join(', ');
export const labelRu = (t) => `${TYPE_RU[t.type] || t.title || 'цель'}${t.count > 1 ? ` ×${t.count}` : ''}`;

let cache = { at: 0, data: [] };
export async function fetchTargets() {
  if (Date.now() - cache.at < 5000) return cache.data;
  const r = await fetch(API, { cache: 'no-store' });
  if (!r.ok) throw new Error(`NEPTUN: ${r.status}`);
  const j = await r.json();
  const list = (j.threats || []).filter((t) => t.status !== 'resolved')
    .sort((a, b) => (RANKT[b.type] || 0) - (RANKT[a.type] || 0));
  cache = { at: Date.now(), data: list };
  return list;
}

// Группировка: цели ближе ~14 px на экране сливаются в одну метку с общим числом.
// При приближении карты px уменьшается — группы распадаются на отдельные цели.
export function cluster(list, px) {
  const pts = list.filter((t) => !t.areaOnly && t.lat && t.lon).map((t) => {
    const [x, y] = project(t.lon, t.lat);
    return { t, x, y };
  });
  const out = [];
  const near = 14 * px;
  for (const p of pts) {   // list уже отсортирован по опасности — первая цель задаёт цвет группы
    const c = out.find((c) => Math.hypot(c.x - p.x, c.y - p.y) < near);
    if (c) { c.items.push(p.t); c.n += p.t.count > 1 ? p.t.count : 1; }
    else out.push({ x: p.x, y: p.y, items: [p.t], n: p.t.count > 1 ? p.t.count : 1 });
  }
  return out;
}

// Рисует цели в <g class="l-targets">. px — сколько единиц карты в одном пикселе экрана,
// поэтому значки одного размера на экране при любом приближении. sel — id выбранной цели.
export function drawTargets(g, list, px, sel = null) {
  const groups = cluster(list, px);
  const f = (v) => v.toFixed(2);
  const trails = list.filter((t) => !t.areaOnly && (t.trail || []).length > 1).map((t) => {
    const pts = t.trail.map((p) => project(p.lon, p.lat).map(f).join(',')).join(' ');
    return `<polyline class="t-trail-bg" points="${pts}" style="stroke-width:${f(3 * px)}"/>
      <polyline class="t-trail ${kindOf(t)} ${t.id === sel ? 'sel' : ''}" points="${pts}" style="stroke-width:${f((t.id === sel ? 2 : 1.3) * px)}"/>`;
  }).join('');
  const marks = groups.slice().reverse().map((c, i) => {
    const t = c.items[0];
    const single = c.items.length === 1;
    const r = (c.n > 1 ? 7 : 5) * px;
    const isSel = single && t.id === sel;
    const unc = isSel && t.uncertaintyKm ? kmToUnits(Math.min(t.uncertaintyKm, 60)) : 0;
    const arrow = single && t.heading != null
      ? `<path class="t-arrow" transform="rotate(${t.heading.toFixed(0)})" style="stroke-width:${f(1 * px)}" d="M0,${f(-r - 6.5 * px)} L${f(3.2 * px)},${f(-r - 1.2 * px)} L${f(-3.2 * px)},${f(-r - 1.2 * px)}Z"/>` : '';
    return `<g class="t ${kindOf(t)} ${single && t.status === 'stale' ? 'stale' : ''} ${isSel ? 'sel' : ''}" data-c="${groups.length - 1 - i}"
        transform="translate(${f(c.x)},${f(c.y)})">
        ${unc ? `<circle class="t-unc" r="${f(unc)}" style="stroke-width:${f(px)}"/>` : ''}
        ${t.type === 'ballistic' || t.type === 'missile' ? `<circle class="t-pulse" r="${f(r)}"/>` : ''}
        ${arrow}
        <circle class="t-halo" r="${f(r + 1.5 * px)}"/>
        <circle class="t-dot" r="${f(r)}" style="stroke-width:${f(1.2 * px)}"/>
        ${c.n > 1 ? `<text class="t-n" y="${f(3.4 * px)}" style="font-size:${f(9.5 * px)}px">${c.n > 99 ? '99+' : c.n}</text>` : ''}
        <circle class="t-hit" r="${f(r + 9 * px)}"/>
      </g>`;
  }).join('');
  g.innerHTML = trails + marks;
  return groups;
}
