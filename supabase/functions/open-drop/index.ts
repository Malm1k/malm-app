// MalmDrop Open — публичная комната по секретной ссылке (без регистрации).
// Вызывается со страницы open.html. JWT-проверка ВЫКЛЮЧЕНА: доступ даёт только токен комнаты.
// Действия (POST JSON { token, action, ... }):
//   list            → { items: [...с подписанными ссылками], used, limit }
//   text   {body}   → добавить текст
//   upload {name,size,mime} → { path, urls[] } — подписанные ссылки загрузки (по одной на часть)
//   commit {path,name,size,mime} → записать загруженный файл в список
//   delete {id}     → удалить элемент
// Хранение: 3 дня, до 200 МБ на файл, до 500 МБ на комнату, до 200 элементов.
// Бесплатный Supabase не принимает объекты > 50 МБ, поэтому большие файлы идут частями по 45 МБ
// (<path>.part0, .part1 …), а браузер склеивает их при скачивании.
import { createClient } from 'npm:@supabase/supabase-js@2';

const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});
const BUCKET = 'open-drops';
const KEEP_MS = 3 * 86400e3;
const MAX_FILE = 200 * 1024 * 1024;
const CHUNK = 45 * 1024 * 1024;
const ROOM_LIMIT = 500 * 1024 * 1024;
const MAX_ITEMS = 200;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, 'content-type': 'application/json' } });

const safeName = (n: string) =>
  (n.normalize('NFKD').replace(/[^\w.\-]+/g, '_').replace(/_+/g, '_').slice(-80) || 'file');

type Item = { id: string; kind: string; file_path: string | null; file_size: number | null; chunks: number; created_at: string };
const partPaths = (base: string, n: number) => (n > 1 ? Array.from({ length: n }, (_, i) => `${base}.part${i}`) : [base]);
const itemPaths = (i: Item) => (i.file_path ? partPaths(i.file_path, i.chunks || 1) : []);

async function purge(roomId: string, items: Item[]) {
  const old = items.filter((i) => Date.now() - new Date(i.created_at).getTime() > KEEP_MS);
  if (!old.length) return items;
  const paths = old.flatMap(itemPaths);
  if (paths.length) await sb.storage.from(BUCKET).remove(paths);
  await sb.from('open_items').delete().in('id', old.map((i) => i.id)).eq('room_id', roomId);
  return items.filter((i) => !old.includes(i));
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  try {
    const body = await req.json().catch(() => ({}));
    const token = String(body.token || '');
    if (token.length < 16) return json({ error: 'Неверная ссылка' }, 404);
    const { data: room } = await sb.from('open_rooms').select('id').eq('token', token).maybeSingle();
    if (!room) return json({ error: 'Комната не найдена — возможно, ссылку заменили' }, 404);

    const { data: rows, error } = await sb.from('open_items').select('*').eq('room_id', room.id).order('created_at', { ascending: false });
    if (error) throw error;
    let items = await purge(room.id, rows as Item[]);
    const used = items.reduce((s, i) => s + (i.file_size || 0), 0);
    const sender = String(body.sender || '').slice(0, 40) || null;

    switch (body.action) {
      case 'list': {
        const all = items.flatMap((i) => itemPaths(i).map((p) => [i.id, p]));
        const urls: Record<string, string[]> = {};
        if (all.length) {
          const { data } = await sb.storage.from(BUCKET).createSignedUrls(all.map((x) => x[1]), 3600);
          (data || []).forEach((u, k) => { (urls[all[k][0]] ||= []).push(u.signedUrl || ''); });
        }
        return json({
          items: items.map((i: any) => ({
            id: i.id, kind: i.kind, body: i.body, name: i.file_name, size: i.file_size, mime: i.mime,
            sender: i.sender, created_at: i.created_at, chunks: i.chunks || 1,
            url: urls[i.id]?.[0] || null, urls: urls[i.id] || [],
          })),
          used, limit: ROOM_LIMIT, keep_days: KEEP_MS / 86400e3, max_file: MAX_FILE, chunk: CHUNK,
        });
      }
      case 'text': {
        const text = String(body.body || '').trim().slice(0, 20000);
        if (!text) return json({ error: 'Пустой текст' }, 400);
        if (items.length >= MAX_ITEMS) return json({ error: 'Комната переполнена' }, 400);
        const { error } = await sb.from('open_items').insert({ room_id: room.id, kind: 'text', body: text, sender });
        if (error) throw error;
        return json({ ok: true });
      }
      case 'upload': {
        const size = Number(body.size) || 0;
        if (size > MAX_FILE) return json({ error: `Файл больше ${MAX_FILE / 1048576} МБ` }, 400);
        if (used + size > ROOM_LIMIT) return json({ error: 'В комнате закончилось место' }, 400);
        if (items.length >= MAX_ITEMS) return json({ error: 'Комната переполнена' }, 400);
        const path = `${room.id}/${crypto.randomUUID()}/${safeName(String(body.name || 'file'))}`;
        const n = Math.max(1, Math.ceil(size / CHUNK));
        const urls: string[] = [];
        for (const p of partPaths(path, n)) {
          const { data, error } = await sb.storage.from(BUCKET).createSignedUploadUrl(p);
          if (error) throw error;
          urls.push(data.signedUrl);
        }
        return json({ path, urls, chunk: CHUNK });
      }
      case 'commit': {
        const path = String(body.path || '');
        if (!path.startsWith(room.id + '/')) return json({ error: 'Неверный путь' }, 400);
        const dir = path.slice(0, path.lastIndexOf('/'));
        const n = Math.max(1, Math.ceil((Number(body.size) || 0) / CHUNK));
        const { data: found } = await sb.storage.from(BUCKET).list(dir, { limit: 100 });
        const want = partPaths(path, n);
        const objs = want.map((p) => found?.find((o) => `${dir}/${o.name}` === p));
        if (objs.some((o) => !o)) {
          await sb.storage.from(BUCKET).remove(want);
          return json({ error: 'Файл загрузился не полностью' }, 400);
        }
        const realSize = objs.reduce((s, o) => s + ((o!.metadata as any)?.size ?? 0), 0) || Number(body.size) || null;
        const { error } = await sb.from('open_items').insert({
          room_id: room.id, kind: 'file', file_path: path, file_name: String(body.name || 'file').slice(0, 200),
          file_size: realSize, mime: String(body.mime || '').slice(0, 100) || null, sender, chunks: n,
        });
        if (error) throw error;
        return json({ ok: true });
      }
      case 'delete': {
        const it = items.find((i) => i.id === body.id);
        if (!it) return json({ ok: true });
        if (it.file_path) await sb.storage.from(BUCKET).remove(itemPaths(it));
        await sb.from('open_items').delete().eq('id', it.id);
        return json({ ok: true });
      }
      default:
        return json({ error: 'unknown action' }, 400);
    }
  } catch (e) {
    console.error(e);
    return json({ error: String((e as Error).message ?? e) }, 500);
  }
});
