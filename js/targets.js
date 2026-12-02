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

// Рисует цели в <g class="l-targets">. px — сколько единиц карты в одном пикселе экрана
export function drawTargets(g, list, px) {
  const r = 8 * px;
  g.innerHTML = list.filter((t) => !t.areaOnly && t.lat && t.lon).slice().reverse().map((t) => {
    const [x, y] = project(t.lon, t.lat);
    const trail = (t.trail || []).map((p) => project(p.lon, p.lat).map((v) => v.toFixed(1)).join(',')).join(' ');
    const unc = t.uncertaintyKm ? kmToUnits(Math.min(t.uncertaintyKm, 60)) : 0;
    const arrow = t.heading != null
      ? `<path class="t-arrow" transform="rotate(${t.heading.toFixed(0)})" style="stroke-width:${(1.4 * px).toFixed(2)}" d="M0,${(-r * 2.5).toFixed(1)} L${(r * 0.85).toFixed(1)},${(-r * 1.05).toFixed(1)} L${(-r * 0.85).toFixed(1)},${(-r * 1.05).toFixed(1)}Z"/>` : '';
    return `<g class="t ${kindOf(t)} ${t.status === 'stale' ? 'stale' : ''}" data-t="${esc(t.id)}">
      ${trail && (t.trail || []).length > 1 ? `<polyline class="t-trail-bg" points="${trail}" style="stroke-width:${(4.2 * px).toFixed(2)}"/>
        <polyline class="t-trail" points="${trail}" style="stroke-width:${(2 * px).toFixed(2)}"/>` : ''}
      <g transform="translate(${x.toFixed(1)},${y.toFixed(1)})">
        ${unc > r * 2 ? `<circle class="t-unc" r="${unc.toFixed(1)}"/>` : ''}
        <circle class="t-pulse" r="${r.toFixed(1)}"/>
        ${arrow}
        <circle class="t-halo" r="${(r + 2.2 * px).toFixed(1)}"/>
        <circle class="t-dot" r="${r.toFixed(1)}" style="stroke-width:${(1.6 * px).toFixed(2)}"/>
        ${t.count > 1 ? `<text class="t-n" y="${(r * 0.36).toFixed(1)}" style="font-size:${(r * 1.15).toFixed(1)}px">${t.count > 9 ? '9+' : t.count}</text>` : ''}
        <circle class="t-hit" r="${(r * 2.2).toFixed(1)}"/>
      </g></g>`;
  }).join('');
}
