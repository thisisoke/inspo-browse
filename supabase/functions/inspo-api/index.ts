// inspo-api: the only door into the inspo_* tables and the `inspo` storage bucket.
// Auth: every data request carries `x-inspo-key`, which is either a session token (issued after a
// passkey sign-in) or the long owner key (break-glass). Both are checked by hash, never stored plain.
// The function runs with the service role, so RLS stays locked for everyone else.
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse,
} from "npm:@simplewebauthn/server@13";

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
  const keyHash = await sha256(key);
  const hash = await ownerHash();
  if (hash && safeEqual(keyHash, hash)) return true;
  if (key.startsWith("s_")) {
    const { data } = await sb.from("inspo_sessions").select("expires_at").eq("token_hash", keyHash).gt("expires_at", new Date().toISOString()).maybeSingle();
    return !!data;
  }
  return false;
}

// ---------- passkeys ----------
const b64u = {
  enc: (u: Uint8Array) => btoa(String.fromCharCode(...u)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
  dec: (v: string) => Uint8Array.from(atob(v.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (v.length % 4)) % 4)), (c) => c.charCodeAt(0)),
};
const DEFAULT_ORIGINS = ["https://inspo-browse.netlify.app"];
async function passkeyOrigin(req: Request) {
  const { data } = await sb.from("inspo_settings").select("value").eq("key", "webauthn_origins").maybeSingle();
  const allowed = data?.value ? data.value.split(",").map((o: string) => o.trim()) : DEFAULT_ORIGINS;
  const origin = req.headers.get("origin") ?? "";
  if (!allowed.includes(origin)) throw new Error("This address isn't allowed to use passkeys");
  return { origin, rpID: new URL(origin).hostname };
}
async function saveChallenge(challenge: string, purpose: "register" | "auth") {
  await sb.from("inspo_challenges").delete().lt("expires_at", new Date().toISOString());
  const { data, error } = await sb.from("inspo_challenges")
    .insert({ challenge, purpose, expires_at: new Date(Date.now() + 5 * 60_000).toISOString() }).select("id").single();
  if (error) throw new Error(error.message);
  return data.id as string;
}
async function takeChallenge(id: string, purpose: string) {
  const { data } = await sb.from("inspo_challenges").delete().eq("id", id).eq("purpose", purpose)
    .gt("expires_at", new Date().toISOString()).select("challenge").maybeSingle();
  if (!data) throw new Error("That attempt expired. Try again.");
  return data.challenge as string;
}
async function newSession(via: string) {
  const token = "s_" + b64u.enc(crypto.getRandomValues(new Uint8Array(32)));
  await sb.from("inspo_sessions").delete().lt("expires_at", new Date().toISOString());
  await sb.from("inspo_sessions").insert({ token_hash: await sha256(token), via, expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString() });
  return token;
}
async function authOptions(req: Request) {
  const { rpID } = await passkeyOrigin(req);
  const { data: creds } = await sb.from("inspo_passkeys").select("id,transports");
  if (!creds?.length) return { registered: false };
  const options = await generateAuthenticationOptions({
    rpID, userVerification: "required",
    allowCredentials: creds.map((c) => ({ id: c.id, transports: c.transports ?? undefined })),
  });
  return { registered: true, options, challengeId: await saveChallenge(options.challenge, "auth") };
}
async function authVerify(req: Request, body: any) {
  const { origin, rpID } = await passkeyOrigin(req);
  const expectedChallenge = await takeChallenge(String(body.challengeId), "auth");
  const { data: cred } = await sb.from("inspo_passkeys").select("*").eq("id", String(body.response?.id)).maybeSingle();
  if (!cred) throw new Error("That passkey isn't registered here");
  const v = await verifyAuthenticationResponse({
    response: body.response, expectedChallenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
    credential: { id: cred.id, publicKey: b64u.dec(cred.public_key), counter: Number(cred.counter), transports: cred.transports ?? undefined },
  });
  if (!v.verified) throw new Error("Passkey check failed");
  await sb.from("inspo_passkeys").update({ counter: v.authenticationInfo.newCounter, last_used_at: new Date().toISOString() }).eq("id", cred.id);
  return { token: await newSession("passkey") };
}
async function registerOptions(req: Request) {
  const { rpID } = await passkeyOrigin(req);
  const { data: creds } = await sb.from("inspo_passkeys").select("id,transports");
  const options = await generateRegistrationOptions({
    rpName: "Inspo", rpID, userName: "owner", userID: new TextEncoder().encode("inspo-owner"), attestationType: "none",
    excludeCredentials: (creds ?? []).map((c) => ({ id: c.id, transports: c.transports ?? undefined })),
    authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
  });
  return { options, challengeId: await saveChallenge(options.challenge, "register") };
}
async function registerVerify(req: Request, body: any) {
  const { origin, rpID } = await passkeyOrigin(req);
  const expectedChallenge = await takeChallenge(String(body.challengeId), "register");
  const v = await verifyRegistrationResponse({
    response: body.response, expectedChallenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
  });
  if (!v.verified || !v.registrationInfo) throw new Error("Passkey registration failed");
  const c = v.registrationInfo.credential;
  const { error } = await sb.from("inspo_passkeys").insert({
    id: c.id, public_key: b64u.enc(c.publicKey), counter: c.counter,
    transports: c.transports ?? body.response?.response?.transports ?? null, label: String(body.label ?? "").slice(0, 80) || null,
  });
  if (error) throw new Error(error.message);
  return { ok: true, token: await newSession("passkey") };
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

// Transcription runs in the browser (Whisper); the server only stores the result.
async function saveTranscript(id: string, body: any) {
  const segments = (Array.isArray(body.segments) ? body.segments : []).slice(0, 5000)
    .map((s: any) => ({ start: Number(s.start) || 0, end: Number(s.end) || 0, text: String(s.text ?? "").trim() }))
    .filter((s: any) => s.text);
  const text = String(body.text ?? segments.map((s: any) => s.text).join(" ")).trim().slice(0, 200_000);
  const { error } = await sb.from("inspo_audio").upsert({
    item_id: id, status: "done", transcript: text, segments, language: body.language ?? null,
    duration_s: body.duration_s ?? null, provider: String(body.provider ?? "browser/whisper").slice(0, 80),
    error: null, updated_at: new Date().toISOString(),
  });
  if (error) throw new Error(error.message);
  const { data: item } = await sb.from("inspo_items").update({ body: text }).eq("id", id).select("title,body").single();
  if (item) await categorize(id, item);
  return { status: "done" };
}

// ---------- views: the history of AI organize / find runs ----------
async function listViews() {
  const { data, error } = await sb.from("inspo_views")
    .select("id,mode,instruction,dimension,labels,item_count,parent_id,recall,model,created_at")
    .order("created_at", { ascending: false }).limit(200);
  if (error) throw new Error(error.message);
  return { views: data ?? [] };
}
async function getView(id: string) {
  const { data, error } = await sb.from("inspo_views").select("*").eq("id", id).single();
  if (error) throw new Error("No such view");
  return { view: data };
}
async function saveView(body: any) {
  const mode = body.mode === "find" ? "find" : "organize";
  const instruction = String(body.instruction ?? "").trim().slice(0, 500);
  if (!instruction) throw new Error("A view needs the instruction that made it");
  const assignments: Record<string, string> = {};
  for (const [id, label] of Object.entries(body.assignments ?? {}).slice(0, 3000)) {
    const l = String(label).trim().slice(0, 40);
    if (l) assignments[id] = l;
  }
  const labels: Record<string, number> = {};
  for (const l of Object.values(assignments)) labels[l] = (labels[l] ?? 0) + 1;
  const matches = (Array.isArray(body.matches) ? body.matches : []).slice(0, 3000)
    .map((m: any) => ({ id: String(m.id), reason: String(m.reason ?? "").slice(0, 160) }));
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const dimension = /^[a-z0-9][a-z0-9 _-]{0,39}$/i.test(String(body.dimension ?? "")) ? String(body.dimension) : null;
  const r = body.recall && typeof body.recall === "object" ? body.recall : null;
  const { data, error } = await sb.from("inspo_views").insert({
    mode, instruction, dimension, labels, assignments, matches,
    item_count: mode === "organize" ? Object.keys(assignments).length : matches.length,
    parent_id: typeof body.parent_id === "string" && uuid.test(body.parent_id) ? body.parent_id : null,
    recall: r ? { view_id: String(r.view_id ?? "").slice(0, 40), relation: String(r.relation ?? "").slice(0, 20), reason: String(r.reason ?? "").slice(0, 200) } : null,
    model: body.model ? String(body.model).slice(0, 60) : null,
  }).select("id,mode,instruction,dimension,labels,item_count,parent_id,recall,model,created_at").single();
  if (error) throw new Error(error.message);
  return { view: data };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  const url = new URL(req.url);
  const parts = url.pathname.replace(/^\/(functions\/v1\/)?inspo-api\/?/, "").split("/").filter(Boolean);
  const [a, b, c] = parts;
  try {
    // Sign-in endpoints are the only ones that don't need to be signed in already.
    if (req.method === "POST" && a === "auth" && (b === "options" || b === "verify")) {
      const body = await req.json().catch(() => ({}));
      return json(b === "options" ? await authOptions(req) : await authVerify(req, body));
    }
    if (!(await authorized(req))) return json({ error: "unauthorized" }, 401);
    if (req.method === "POST" && a === "auth" && b === "register") {
      const body = await req.json().catch(() => ({}));
      return json(c === "options" ? await registerOptions(req) : await registerVerify(req, body));
    }
    if (req.method === "GET" && a === "items" && !b) return json(await listItems(url));
    if (req.method === "GET" && a === "ping") return json({ ok: true });
    if (req.method === "GET" && a === "views") return json(b ? await getView(b) : await listViews());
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
      if (a === "views" && !b) return json(await saveView(body));
      if (a === "facets" && !b) {
        const dimension = String(body.dimension ?? "").trim();
        if (!/^[a-z0-9][a-z0-9 _-]{0,39}$/i.test(dimension)) throw new Error("Dimension names are 1-40 letters, numbers, spaces or dashes");
        const assignments = (Array.isArray(body.assignments) ? body.assignments : []).slice(0, 500)
          .map((x: any) => ({ id: String(x.id), label: String(x.label ?? "").trim().slice(0, 40) })).filter((x: any) => x.label);
        const { data, error } = await sb.rpc("inspo_set_facets", { p_dimension: dimension, p_assignments: assignments });
        if (error) throw new Error(error.message);
        return json({ updated: data });
      }
      if (a === "audio" && b && c === "transcript") return json(await saveTranscript(b, body));
      if (a === "audio" && b && c === "notes") {
        const { error } = await sb.from("inspo_audio").update({ notes: body.notes ?? [] }).eq("item_id", b);
        if (error) throw new Error(error.message);
        return json({ ok: true });
      }
    }
    if (req.method === "DELETE" && a === "views" && b) {
      const { error } = await sb.from("inspo_views").delete().eq("id", b);
      if (error) throw new Error(error.message);
      return json({ ok: true });
    }
    if (req.method === "DELETE" && a === "facets" && b) {
      const { data, error } = await sb.rpc("inspo_drop_facet", { p_dimension: decodeURIComponent(b) });
      if (error) throw new Error(error.message);
      return json({ removed: data });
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
