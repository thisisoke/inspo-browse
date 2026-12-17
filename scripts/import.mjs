// Push saved posts (the original Pinfield JSON shape) into Supabase through inspo-api.
//   INSPO_KEY=... node scripts/import.mjs [--sample] [file.json ...]
// With no files it reads data/{bookmarks,threads,likes}.json. --sample reads data/sample/ instead.
// Local media (media/...) is uploaded to private storage first.
import { readFile, stat } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const API = process.env.INSPO_API || "https://imdlamvwhbmsrvmacdxt.supabase.co/functions/v1/inspo-api"
const KEY = process.env.INSPO_KEY
if (!KEY) throw new Error("Set INSPO_KEY")

const args = process.argv.slice(2)
const sample = args.includes("--sample")
const given = args.filter((a) => !a.startsWith("--"))
const jobs = given.length
  ? given.map((file) => ({ file, source: null }))
  : [["bookmarks", "x"], ["threads", "threads"], ["likes", "like"]].map(([name, source]) => ({
      file: path.join(root, "data", sample ? "sample" : "", `${name}.json`),
      source,
    }))

const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", mp4: "video/mp4", mov: "video/quicktime" }

async function call(route, body) {
  const res = await fetch(`${API}/${route}`, { method: "POST", headers: { "x-inspo-key": KEY, "content-type": "application/json" }, body: JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(`${route}: ${data.error || res.status}`)
  return data
}

async function uploadLocal(rel) {
  const file = path.join(root, rel)
  if (!rel.startsWith("media/") || rel.includes("..")) return null
  try { await stat(file) } catch { return null }
  const ext = rel.split(".").pop().toLowerCase()
  const slot = await call("upload/sign", { filename: path.basename(rel), kind: "media" })
  const form = new FormData()
  form.append("cacheControl", "31536000")
  form.append("", new Blob([await readFile(file)], { type: MIME[ext] || "application/octet-stream" }))
  const put = await fetch(slot.signedUrl, { method: "PUT", body: form })
  if (!put.ok) throw new Error(`upload ${rel}: ${put.status}`)
  return slot.path
}

const isLocal = (v) => typeof v === "string" && v && !/^https?:/i.test(v)

for (const { file, source } of jobs) {
  let data
  try { data = JSON.parse(await readFile(file, "utf8")) } catch { console.log(`skip ${file} (not found)`); continue }
  const rows = Array.isArray(data) ? data : data.items || []
  const items = []
  for (const raw of rows) {
    const item = {
      ...raw,
      source: raw.source || source || "x",
      author: raw.author || { name: raw.author_name || "", handle: raw.author_handle || "" },
      created_at: raw.created_at || raw.date,
    }
    item.media = []
    for (const m of raw.media || []) {
      const next = { ...m }
      // X puts the still frame of a video in `url` and the mp4 in `video_url`.
      if ((m.type === "video" || m.type === "gif" || m.type === "animated_gif") && !m.poster && /^https?:/i.test(m.url || "")) next.poster = m.url
      const localRef = [m.src, m.url].find(isLocal)
      if (localRef) {
        const stored = await uploadLocal(localRef.replace(/^\//, ""))
        if (!stored) continue
        next.storage_path = stored
      }
      if (isLocal(m.video_url)) {
        const stored = await uploadLocal(m.video_url.replace(/^\//, ""))
        if (stored) next.storage_path = stored
        if (next.type === "photo") next.type = "video"
      }
      item.media.push(next)
    }
    items.push(item)
  }
  const result = await call("import", { items })
  console.log(`${path.relative(root, file)}: imported ${result.imported}`)
}
