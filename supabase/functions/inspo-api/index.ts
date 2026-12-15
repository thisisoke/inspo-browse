// inspo-api: the only door into the inspo_* tables and the `inspo` storage bucket.
// Auth: every request must carry the owner key in `x-inspo-key`. The key is checked against a
// SHA-256 hash in inspo_settings (or, if set, the INSPO_KEY secret).
// The function runs with the service role, so RLS stays locked for everyone else.
import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});
const BUCKET = "inspo";
const SIGN_TTL = 60 * 60 * 6;

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type, x-inspo-key, authorization, apikey",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "content-type": "application/json" } });

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function sha256(v: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
let hashCache: { hash: string; at: number } | null = null;
async function ownerHash() {
  if (hashCache && Date.now() - hashCache.at < 30_000) return hashCache.hash;
  const { data } = await sb.from("inspo_settings").select("value").eq("key", "owner_key_sha256").maybeSingle();
  hashCache = { hash: data?.value ?? "", at: Date.now() };
  return hashCache.hash;
}
async function authorized(req: Request) {
  const key = req.headers.get("x-inspo-key") ?? "";
  if (!key) return false;
  const envKey = Deno.env.get("INSPO_KEY");
  if (envKey && safeEqual(key, envKey)) return true;
  const hash = await ownerHash();
  return !!hash && safeEqual(await sha256(key), hash);
}

// ---------- rule-based categorizer (same idea as the original themes.js) ----------
type Theme = { id: string; label: string; keywords: string[]; position: number };
const fold = (v: string) => v.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
const esc = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function hits(hay: string, kw: string) {
  const n = fold(kw);
  if (!n) return false;
  if (n.startsWith(".")) return hay.includes(n);
  return new RegExp(`(?:^|[^a-z0-9])${esc(n)}(?:[^a-z0-9]|$)`, "i").test(hay);
}
async function classify(it: { title?: string; body?: string; author_name?: string; author_handle?: string; url?: string }) {
  const { data } = await sb.from("inspo_themes").select("*").order("position");
  const themes = (data ?? []) as Theme[];
  const hay = fold([it.title, it.body, it.author_name, it.author_handle, it.url].filter(Boolean).join("\n"));
  let best: Theme | null = null, bestScore = 0;
  const matched: string[] = [];
  for (const t of themes) {
    if (t.id === "other") continue;
    let score = 0;
    for (const k of t.keywords ?? []) if (hits(hay, k)) { score++; matched.push(k.toLowerCase()); }
    if (score > bestScore) { best = t; bestScore = score; }
  }
  return { theme_id: best?.id ?? "other", tags: [...new Set(matched)].slice(0, 8) };
}
async function categorize(id: string, it: Parameters<typeof classify>[0]) {
  const c = await classify(it);
  await sb.rpc("inspo_set_category", { p_item: id, p_theme: c.theme_id, p_tags: c.tags, p_method: "rules", p_note: "auto on save" });
}

// ---------- helpers ----------
function platformOf(u: string): string {
  try {
    const h = new URL(u).hostname.replace(/^www\./, "");
    if (h.endsWith("pinterest.com") || h === "pin.it") return "pinterest";
    if (h.endsWith("instagram.com")) return "instagram";
    if (h.endsWith("threads.net") || h.endsWith("threads.com")) return "threads";
    if (h === "x.com" || h === "twitter.com") return "x";
  } catch { /* fall through */ }
  return "link";
}
function blockedHost(u: URL) {
  const h = u.hostname;
  return !/^https?:$/.test(u.protocol) || h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") ||
    /^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) || h.includes(":") || h === "metadata.google.internal";
}
function meta(html: string, ...names: string[]) {
  for (const n of names) {
    const re = new RegExp(`<meta[^>]+(?:property|name)=["']${n}["'][^>]*>`, "i");
    const tag = html.match(re)?.[0];
    const c = tag?.match(/content=["']([^"']*)["']/i)?.[1];
    if (c) return c.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
  }
  return "";
}
async function signMedia(rows: any[]) {
  const paths = [...new Set(rows.flatMap((m) => [m.storage_path, m.poster_path]).filter(Boolean))];
  const urls = new Map<string, string>();
  if (paths.length) {
    const { data } = await sb.storage.from(BUCKET).createSignedUrls(paths, SIGN_TTL);
    for (const r of data ?? []) if (r.signedUrl && r.path) urls.set(r.path, r.signedUrl);
  }
  return (m: any) => ({
    ...m,
    url: m.storage_path ? urls.get(m.storage_path) ?? null : m.remote_url,
    poster_url: m.poster_path ? urls.get(m.poster_path) ?? null : m.poster_url ?? null,
  });
}
async function shapeItems(rows: any[]) {
  const sign = await signMedia(rows.flatMap((r) => r.inspo_media ?? []));
  return rows.map((r) => {
    const { inspo_media, inspo_audio, ...item } = r;
    return {
      ...item,
      media: (inspo_media ?? []).sort((a: any, b: any) => a.position - b.position).map(sign),
      audio: Array.isArray(inspo_audio) ? inspo_audio[0] ?? null : inspo_audio ?? null,
    };
  });
}
const SELECT = "*, inspo_media(*), inspo_audio(*)";

async function createItem(input: any) {
  const row = {
    source: input.source, external_id: input.external_id ?? null, url: input.url ?? null, title: input.title ?? null,
    body: input.body ?? "", author_name: input.author_name ?? null, author_handle: input.author_handle ?? null,
    lang: input.lang ?? null, links: input.links ?? [], quoted: input.quoted ?? null,
    posted_at: input.posted_at ?? null, saved_at: input.saved_at ?? new Date().toISOString(),
  };
  const q = row.external_id
    ? sb.from("inspo_items").upsert(row, { onConflict: "source,external_id", ignoreDuplicates: false }).select("id").single()
    : sb.from("inspo_items").insert(row).select("id").single();
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  const id = data.id as string;
  if (input.media?.length) {
    await sb.from("inspo_media").delete().eq("item_id", id);
    const { error: e2 } = await sb.from("inspo_media").insert(input.media.map((m: any, i: number) => ({ ...m, item_id: id, position: i })));
    if (e2) throw new Error(e2.message);
  }
  await categorize(id, row);
  return id;
}

// ---------- routes ----------
async function listItems(url: URL) {
  const p = url.searchParams;
  const limit = Math.min(Number(p.get("limit")) || 300, 1000);
  let q = sb.from("inspo_items").select(SELECT).order("saved_at", { ascending: false }).limit(limit);
  if (p.get("theme")) q = q.eq("theme_id", p.get("theme")!);
  if (p.get("source")) q = q.in("source", p.get("source")!.split(","));
  if (p.get("before")) q = q.lt("saved_at", p.get("before")!);
  const term = (p.get("q") ?? "").trim().replace(/[%_,()*\\]/g, " ").trim();
  if (term) {
    const l = `%${term}%`;
    q = q.or(["title", "body", "summary", "author_name", "author_handle"].map((c) => `${c}.ilike.${l}`).join(",") + `,tags.cs.{${term.toLowerCase()}}`);
  }
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  const [{ data: themes }] = await Promise.all([sb.from("inspo_themes").select("*").order("position")]);
  return { items: await shapeItems(data ?? []), themes: themes ?? [] };
}

async function importItems(body: any) {
  const out: string[] = [];
  for (const raw of body.items ?? []) {
    const source = raw.source ?? "x";
    const media = (raw.media ?? []).map((m: any) => ({
      type: m.type === "animated_gif" ? "gif" : m.type ?? "photo",
      storage_path: m.storage_path ?? null,
      remote_url: m.remote_url ?? ((m.type === "video" || m.type === "animated_gif" || m.type === "gif") && /^https?:/.test(m.video_url ?? "") ? m.video_url : /^https?:/.test(m.url ?? "") ? m.url : null),
      poster_path: m.poster_path ?? null, poster_url: m.poster_url ?? (/^https?:/.test(m.poster ?? "") ? m.poster : null), width: m.width || null, height: m.height || null, alt: m.alt || null,
    })).filter((m: any) => m.storage_path || m.remote_url);
    out.push(await createItem({
      source, external_id: raw.id ? String(raw.id) : raw.url, url: raw.url, title: raw.title,
      body: raw.text ?? "", author_name: raw.author?.name, author_handle: raw.author?.handle?.replace(/^@/, ""),
      lang: raw.lang, links: raw.links ?? [], quoted: raw.quoted ?? null,
      posted_at: raw.created_at ?? null, saved_at: raw.added_at ?? raw.created_at ?? undefined, media,
    }));
  }
  return { imported: out.length };
}

async function saveLink(body: any) {
  const target = new URL(String(body.url));
  if (blockedHost(target)) throw new Error("That address can't be fetched");
  const source = platformOf(target.href);
  const res = await fetch(target, { headers: { "user-agent": "Mozilla/5.0 (compatible; InspoBot/1.0)", accept: "text/html" }, redirect: "follow" });
  const html = (await res.text()).slice(0, 400_000);
  const title = meta(html, "og:title", "twitter:title") || html.match(/<title[^>]*>([^<]*)/i)?.[1]?.trim() || target.hostname;
  const desc = meta(html, "og:description", "twitter:description", "description");
  const img = meta(html, "og:image", "twitter:image");
  const media: any[] = [];
  if (img) {
    try {
      const imgUrl = new URL(img, target);
      if (!blockedHost(imgUrl)) {
        const r = await fetch(imgUrl, { headers: { "user-agent": "Mozilla/5.0 (compatible; InspoBot/1.0)" } });
        const type = r.headers.get("content-type") ?? "";
        if (r.ok && type.startsWith("image/")) {
          const buf = new Uint8Array(await r.arrayBuffer());
          if (buf.byteLength < 10_000_000) {
            const ext = type.split("/")[1].split(";")[0].replace("jpeg", "jpg");
            const path = `links/${crypto.randomUUID()}.${ext}`;
            const up = await sb.storage.from(BUCKET).upload(path, buf, { contentType: type });
            if (!up.error) media.push({ type: "photo", storage_path: path, mime: type, bytes: buf.byteLength });
            else media.push({ type: "photo", remote_url: imgUrl.href });
          }
        }
      }
    } catch { /* image is optional */ }
  }
  const id = await createItem({
    source, external_id: target.href, url: target.href, title: title.slice(0, 300), body: desc.slice(0, 2000),
    author_name: meta(html, "og:site_name") || target.hostname.replace(/^www\./, ""), media,
  });
  const { data } = await sb.from("inspo_items").select(SELECT).eq("id", id).single();
  return { item: (await shapeItems([data]))[0], note: res.ok ? undefined : `The site answered ${res.status}, so only the link was saved.` };
}

async function signUpload(body: any) {
  const name = String(body.filename ?? "file").replace(/[^\w.\-]+/g, "_").slice(-80);
  const folder = String(body.kind) === "audio" ? "audio" : "uploads";
  const path = `${folder}/${crypto.randomUUID()}-${name}`;
  const { data, error } = await sb.storage.from(BUCKET).createSignedUploadUrl(path);
  if (error) throw new Error(error.message);
  return { path, signedUrl: data.signedUrl, token: data.token };
}

async function commitUpload(body: any) {
  const mime = String(body.mime ?? "");
  const isAudio = mime.startsWith("audio/") || body.kind === "audio";
  const type = isAudio ? "audio" : mime.startsWith("video/") ? "video" : mime === "image/gif" ? "gif" : "photo";
  const title = (body.title ?? "").trim() || String(body.filename ?? "").replace(/\.[^.]+$/, "") || null;
  const id = await createItem({
    source: isAudio ? "audio" : "upload", title, body: body.text ?? "",
    media: [{ type, storage_path: body.path, mime, bytes: body.bytes ?? null, width: body.width ?? null, height: body.height ?? null, duration_s: body.duration_s ?? null }],
  });
  if (isAudio) {
    await sb.from("inspo_audio").upsert({ item_id: id, status: "uploaded", duration_s: body.duration_s ?? null, peaks: body.peaks ?? null });
  }
  const { data } = await sb.from("inspo_items").select(SELECT).eq("id", id).single();
  return { item: (await shapeItems([data]))[0] };
}

async function transcribe(id: string) {
  const key = Deno.env.get("OPENAI_API_KEY");
  const { data: media } = await sb.from("inspo_media").select("*").eq("item_id", id).eq("type", "audio").limit(1).single();
  if (!media?.storage_path) throw new Error("No audio file on that item");
  if (!key) {
    await sb.from("inspo_audio").update({ status: "needs_key", error: "Set OPENAI_API_KEY to enable transcription", updated_at: new Date().toISOString() }).eq("item_id", id);
    return { status: "needs_key" };
  }
  await sb.from("inspo_audio").update({ status: "transcribing", error: null }).eq("item_id", id);
  try {
    const { data: blob, error } = await sb.storage.from(BUCKET).download(media.storage_path);
    if (error || !blob) throw new Error(error?.message ?? "Could not read the audio");
    if (blob.size > 25 * 1024 * 1024) throw new Error("Audio is over 25 MB, the transcription limit");
    const form = new FormData();
    form.append("file", blob, media.storage_path.split("/").pop() ?? "clip.m4a");
    form.append("model", "whisper-1");
    form.append("response_format", "verbose_json");
    const r = await fetch("https://api.openai.com/v1/audio/transcriptions", { method: "POST", headers: { authorization: `Bearer ${key}` }, body: form });
    if (!r.ok) throw new Error(`Transcription failed (${r.status}): ${(await r.text()).slice(0, 200)}`);
    const t = await r.json();
    const segments = (t.segments ?? []).map((s: any) => ({ start: s.start, end: s.end, text: String(s.text).trim() }));
    await sb.from("inspo_audio").update({
      status: "done", transcript: t.text, segments, language: t.language, duration_s: t.duration ?? null,
      provider: "openai/whisper-1", error: null, updated_at: new Date().toISOString(),
    }).eq("item_id", id);
    const { data: item } = await sb.from("inspo_items").update({ body: t.text }).eq("id", id).select("title,body").single();
    if (item) await categorize(id, item);
    return { status: "done" };
  } catch (e) {
    await sb.from("inspo_audio").update({ status: "error", error: String((e as Error).message), updated_at: new Date().toISOString() }).eq("item_id", id);
    throw e;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (!(await authorized(req))) return json({ error: "unauthorized" }, 401);
  const url = new URL(req.url);
  const parts = url.pathname.replace(/^\/(functions\/v1\/)?inspo-api\/?/, "").split("/").filter(Boolean);
  const [a, b, c] = parts;
  try {
    if (req.method === "GET" && a === "items" && !b) return json(await listItems(url));
    if (req.method === "GET" && a === "ping") return json({ ok: true });
    if (req.method === "POST") {
      const body = await req.json().catch(() => ({}));
      if (a === "import") return json(await importItems(body));
      if (a === "link") return json(await saveLink(body));
      if (a === "upload" && b === "sign") return json(await signUpload(body));
      if (a === "upload" && b === "commit") return json(await commitUpload(body));
      if (a === "items" && b && c === "category") {
        const { error } = await sb.rpc("inspo_set_category", { p_item: b, p_theme: body.theme_id, p_tags: body.tags ?? null, p_summary: body.summary ?? null, p_method: "manual", p_note: body.note ?? null });
        if (error) throw new Error(error.message);
        return json({ ok: true });
      }
      if (a === "audio" && b && c === "transcribe") return json(await transcribe(b));
      if (a === "audio" && b && c === "notes") {
        const { error } = await sb.from("inspo_audio").update({ notes: body.notes ?? [] }).eq("item_id", b);
        if (error) throw new Error(error.message);
        return json({ ok: true });
      }
    }
    if (req.method === "DELETE" && a === "items" && b) {
      const { data: media } = await sb.from("inspo_media").select("storage_path,poster_path").eq("item_id", b);
      const paths = (media ?? []).flatMap((m) => [m.storage_path, m.poster_path]).filter(Boolean) as string[];
      if (paths.length) await sb.storage.from(BUCKET).remove(paths);
      const { error } = await sb.from("inspo_items").delete().eq("id", b);
      if (error) throw new Error(error.message);
      return json({ ok: true });
    }
    return json({ error: "not found" }, 404);
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
});
