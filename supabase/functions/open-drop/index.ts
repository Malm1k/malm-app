// MalmDrop Open — публичная комната по секретной ссылке (без регистрации).
// Вызывается со страницы open.html. JWT-проверка ВЫКЛЮЧЕНА: доступ даёт только токен комнаты.
// Действия (POST JSON { token, action, ... }):
//   list            → { items: [...с подписанными ссылками], used, limit }
//   text   {body}   → добавить текст
//   upload {name,size,mime} → { path, url } — подписанная ссылка для загрузки файла напрямую в Storage
//   commit {path,name,size,mime} → записать загруженный файл в список
//   delete {id}     → удалить элемент
// Хранение: 3 дня, до 50 МБ на файл, до 500 МБ на комнату, до 200 элементов.
import { createClient } from 'npm:@supabase/supabase-js@2';

const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});
const BUCKET = 'open-drops';
const KEEP_MS = 3 * 86400e3;
const MAX_FILE = 50 * 1024 * 1024;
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

type Item = { id: string; kind: string; file_path: string | null; file_size: number | null; created_at: string };

async function purge(roomId: string, items: Item[]) {
  const old = items.filter((i) => Date.now() - new Date(i.created_at).getTime() > KEEP_MS);
  if (!old.length) return items;
  const paths = old.filter((i) => i.file_path).map((i) => i.file_path!);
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
        const files = items.filter((i) => i.file_path);
        const urls: Record<string, string> = {};
        if (files.length) {
          const { data } = await sb.storage.from(BUCKET).createSignedUrls(files.map((i) => i.file_path!), 3600);
          (data || []).forEach((u, k) => { if (u.signedUrl) urls[files[k].id] = u.signedUrl; });
        }
        return json({
          items: items.map((i: any) => ({
            id: i.id, kind: i.kind, body: i.body, name: i.file_name, size: i.file_size, mime: i.mime,
            sender: i.sender, created_at: i.created_at, url: urls[i.id] || null,
          })),
          used, limit: ROOM_LIMIT, keep_days: KEEP_MS / 86400e3, max_file: MAX_FILE,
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
        const { data, error } = await sb.storage.from(BUCKET).createSignedUploadUrl(path);
        if (error) throw error;
        return json({ path, url: data.signedUrl });
      }
      case 'commit': {
        const path = String(body.path || '');
        if (!path.startsWith(room.id + '/')) return json({ error: 'Неверный путь' }, 400);
        const dir = path.slice(0, path.lastIndexOf('/'));
        const { data: found } = await sb.storage.from(BUCKET).list(dir);
        const obj = found?.find((o) => `${dir}/${o.name}` === path);
        if (!obj) return json({ error: 'Файл не загрузился' }, 400);
        const realSize = (obj.metadata as any)?.size ?? Number(body.size) ?? null;
        const { error } = await sb.from('open_items').insert({
          room_id: room.id, kind: 'file', file_path: path, file_name: String(body.name || 'file').slice(0, 200),
          file_size: realSize, mime: String(body.mime || '').slice(0, 100) || null, sender,
        });
        if (error) throw error;
        return json({ ok: true });
      }
      case 'delete': {
        const it = items.find((i) => i.id === body.id);
        if (!it) return json({ ok: true });
        if (it.file_path) await sb.storage.from(BUCKET).remove([it.file_path]);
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
