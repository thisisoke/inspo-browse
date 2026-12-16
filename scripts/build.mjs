import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { mergeItems, normalizeItem, unwrapFile, withLikes } from "../src/js/normalize.js"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const dist = path.join(root, "dist")

async function exists(file) {
  try {
    await stat(file)
    return true
  } catch {
    return false
  }
}

async function readJson(file) {
  return JSON.parse(await readFile(file, "utf8"))
}

async function loadSource(name) {
  const cache = path.join(root, "data", "cache", `${name}.json`)
  const committed = path.join(root, "data", `${name}.json`)
  const sample = path.join(root, "data", "sample", `${name}.json`)
  if (await exists(cache)) return unwrapFile(await readJson(cache))
  if (await exists(committed)) return unwrapFile(await readJson(committed))
  if (await exists(sample)) return unwrapFile(await readJson(sample))
  return { generated_at: null, items: [] }
}

function localMediaPath(value) {
  if (typeof value !== "string") return ""
  if (!value.startsWith("media/") || value.includes("..") || value.includes("\\")) return ""
  return value
}

function mediaFiles(items) {
  const files = new Set()
  for (const item of items) {
    const groups = [item.media, item.local_media]
    for (const group of groups) {
      if (!Array.isArray(group)) continue
      for (const entry of group) {
        if (typeof entry === "string") {
          const local = localMediaPath(entry)
          if (local) files.add(local)
          continue
        }
        if (!entry || typeof entry !== "object") continue
        for (const key of ["src", "url", "poster", "video_url", "local_path"]) {
          const local = localMediaPath(entry[key])
          if (local) files.add(local)
        }
      }
    }
  }
  return files
}

async function copyTree(from, to) {
  await mkdir(to, { recursive: true })
  const entries = await readdir(from, { withFileTypes: true })
  for (const entry of entries) {
    const source = path.join(from, entry.name)
    const target = path.join(to, entry.name)
    if (entry.isDirectory()) await copyTree(source, target)
    else if (entry.isFile()) await cp(source, target)
  }
}

const config = await readJson(path.join(root, "pinfield.config.json"))
const bookmarkLimit = Number.isFinite(config.bookmarkLimit) ? config.bookmarkLimit : 30
const likeLimit = Number.isFinite(config.likeLimit) ? config.likeLimit : 20
const threadsOn = config.threads !== false

const books = await loadSource("bookmarks")
const threads = threadsOn ? await loadSource("threads") : { generated_at: null, items: [] }
const likes = likeLimit > 0 ? await loadSource("likes") : { generated_at: null, items: [] }

const bookmarkItems = mergeItems(
  books.items.map((item, index) => normalizeItem(item, "x", index)),
  threads.items.map((item, index) => normalizeItem(item, "threads", index)),
  bookmarkLimit,
)
const visible = withLikes(
  bookmarkItems,
  likes.items.map((item, index) => normalizeItem(item, "like", index)),
  likeLimit,
)
const bookmarkIds = new Set(bookmarkItems.map((item) => item.id))
const likeCandidateIds = new Set(likes.items.map((item, index) => normalizeItem(item, "like", index).id))
const likeIds = new Set(
  visible
    .filter((item) => likeCandidateIds.has(item.id) && !bookmarkIds.has(item.id))
    .map((item) => item.id),
)

function keep(items, source, ids) {
  return items.filter((item, index) => ids.has(normalizeItem(item, source, index).id))
}

const publicBookmarks = keep(books.items, "x", bookmarkIds)
const publicThreads = keep(threads.items, "threads", bookmarkIds)
const publicLikes = keep(likes.items, "like", likeIds)
const shown = [...publicBookmarks, ...publicThreads, ...publicLikes]

if (shown.length > bookmarkLimit + Math.max(0, likeLimit)) {
  throw new Error("Refusing to publish more posts than the board displays")
}

const board = {
  title: config.title || "Pinfield",
  label: config.label || config.title || "Pinfield",
  generated_at: new Date().toISOString(),
  bookmarkLimit,
  likeLimit,
  threads: threadsOn,
  bookmarks: { generated_at: books.generated_at, items: publicBookmarks },
  threads: { generated_at: threads.generated_at, items: publicThreads },
  likes: { generated_at: likes.generated_at, items: publicLikes },
}

const ui = {
  title: config.title || "Pinfield",
  label: config.label || "Pinfield",
  mark: config.mark === "text" ? "text" : "logo",
  description: config.description || "",
  labels: config.labels || {},
}

await rm(dist, { recursive: true, force: true })
await mkdir(path.join(dist, "data"), { recursive: true })
await writeFile(path.join(dist, "data", "board.json"), `${JSON.stringify(board)}\n`)
const themesFile = path.join(root, config.themes || "data/themes.json")
await cp(themesFile, path.join(dist, "data", "themes.json"))
await writeFile(path.join(dist, "data", "ui.json"), `${JSON.stringify(ui, null, 2)}\n`)
await copyTree(path.join(root, "src"), dist)

// Netlify sets INSPO_KEY at build time. It is written only into dist/, never into the repo.
if (process.env.INSPO_KEY) {
  const configFile = path.join(dist, "js", "config.js")
  const current = await readFile(configFile, "utf8")
  await writeFile(configFile, current.replace('BAKED_KEY = ""', `BAKED_KEY = ${JSON.stringify(process.env.INSPO_KEY)}`))
  console.log("Owner key baked into dist/js/config.js")
}

for (const relative of mediaFiles(shown)) {
  const source = path.join(root, relative)
  if (!(await exists(source))) continue
  const target = path.join(dist, relative)
  await mkdir(path.dirname(target), { recursive: true })
  await cp(source, target)
}

console.log(`Built ${shown.length} posts into dist/ (${publicBookmarks.length} bookmarks, ${publicThreads.length} threads, ${publicLikes.length} likes).`)
