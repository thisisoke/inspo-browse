import {
  cleanThreadText,
  decodeEntities,
  formatIssueDate,
  formatPieceDate,
  hostnameOf,
  monthKey,
  monthLabel,
  paragraphLines,
  safeHttpUrl,
  slug,
  softenUrls,
  wordCount,
} from "./text.js"

export const SOURCES = ["x", "threads", "like", "instagram", "pinterest", "link", "upload", "audio"]

function cleanHandle(value) {
  return String(value || "").replace(/^@/, "").trim()
}

function pbs(url, name) {
  try {
    const parsed = new URL(url)
    if (parsed.hostname !== "pbs.twimg.com") return ""
    parsed.searchParams.set("name", name)
    return parsed.href
  } catch {
    return ""
  }
}

function localSrc(value) {
  if (!value || typeof value !== "string") return ""
  if (value.includes("..") || value.includes("\\") || value.startsWith("//")) return ""
  const path = value.replace(/^\//, "")
  if (path.startsWith("media/threads/")) return path
  if (path.startsWith("media/sample/")) return path
  if (path.startsWith("threads_media/")) {
    const file = path.split("/").pop()
    return file ? `media/threads/${file}` : ""
  }
  if (!path.includes("/")) return `media/threads/${path}`
  return ""
}

function motionOf(type) {
  if (type === "video") return "video"
  if (type === "gif" || type === "animated_gif") return "gif"
  return ""
}

function videoUrlOf(entry) {
  if (entry.trusted) return safeHttpUrl(String(entry.video_url || ""))
  const rawVideo = String(entry.video_url || "")
  if (!rawVideo.includes("..") && !rawVideo.includes("\\")) {
    const local = rawVideo.replace(/^\//, "")
    if (local.startsWith("media/sample/") || local.startsWith("media/threads/")) return local
  }
  const safe = safeHttpUrl(rawVideo)
  if (!safe) return ""
  try {
    if (new URL(safe).hostname === "video.twimg.com") return safe
  } catch {
    return ""
  }
  return ""
}

function mediaFromRaw(raw, source) {
  const remote = Array.isArray(raw.media) ? raw.media : []
  const local = Array.isArray(raw.local_media) ? raw.local_media : []
  const count = Math.max(remote.length, local.length)
  const items = []
  for (let index = 0; index < count; index += 1) {
    const entry = remote[index]
    const localPath = typeof local[index] === "string" ? local[index] : ""
    if (entry && typeof entry === "object") {
      const posterField = typeof entry.poster === "string" ? entry.poster : ""
      const urlField = typeof entry.url === "string" ? entry.url : ""
      const preferred = (entry.trusted ? safeHttpUrl(String(entry.src || "")) : "") || localSrc(entry.src || localPath || "") || localSrc(urlField) || localSrc(posterField)
      const remoteStill = [urlField, posterField].find((value) => /^https?:/i.test(value)) || ""
      const remoteUrl = source === "x" || source === "like" ? pbs(remoteStill, "large") : (entry.hotlink ? safeHttpUrl(remoteStill) : "")
      const motion = motionOf(entry.type || "")
      const src = preferred || remoteUrl
      const videoUrl = motion ? videoUrlOf(entry) : ""
      if (!src && !videoUrl) continue
      items.push({
        type: entry.type || "photo",
        motion,
        src,
        srcset: remoteUrl ? pbsSrcset(remoteStill) : "",
        videoUrl,
        width: Number(entry.width) || 0,
        height: Number(entry.height) || 0,
        alt: entry.alt ? decodeEntities(entry.alt) : "",
      })
      continue
    }
    if (typeof entry === "string" && !/^https?:/i.test(entry)) {
      const src = localSrc(entry)
      if (src) items.push({ type: "photo", motion: "", src, srcset: "", videoUrl: "", width: 0, height: 0, alt: "" })
      continue
    }
    const src = localSrc(localPath)
    if (src) items.push({ type: "photo", motion: "", src, srcset: "", videoUrl: "", width: 0, height: 0, alt: "" })
  }
  return items
}

function pbsSrcset(url) {
  const small = pbs(url, "small")
  const medium = pbs(url, "medium")
  const large = pbs(url, "large")
  if (!small || !medium || !large) return ""
  return `${small} 680w, ${medium} 1200w, ${large} 2048w`
}

function quotedFrom(raw) {
  const quoted = raw.quoted
  if (!quoted || typeof quoted !== "object" || quoted.unavailable) return null
  const text = softenUrls(decodeEntities(quoted.text || quoted.full_text || "")).trim()
  if (!text) return null
  const author = quoted.author || {}
  return {
    text,
    name: decodeEntities(author.name || ""),
    handle: cleanHandle(author.handle || author.screen_name || ""),
  }
}

function assignRole(item) {
  const kind = item.kind
  const mediaCount = item.media.length
  const chars = item.text.length
  const words = item.words
  const captionWorthy = words >= 14 || chars >= 120

  if (kind === "link") item.role = "brief"
  else if (kind === "quote") item.role = "quote"
  else if (kind === "longform" || item.title) item.role = "essay"
  else if (mediaCount >= 2) item.role = "mosaic"
  else if (mediaCount === 1) item.role = captionWorthy ? "figure" : "still"
  else if (item.links.length && chars < 220) item.role = "brief"
  else if (chars > 280) item.role = "essay"
  else item.role = "quote"

  item.pure = item.role === "still" || (item.role === "mosaic" && !captionWorthy)
  if (item.quoted && item.role === "still") {
    item.role = "figure"
    item.pure = false
  }
}

export function normalizeItem(raw, fallbackSource, sourceIndex = 0) {
  const source = SOURCES.includes(raw.source) ? raw.source : fallbackSource
  const handle = cleanHandle(raw.author?.handle || raw.author_handle || "")
  const name = decodeEntities(raw.author?.name || raw.author_name || "").trim()
  const rawText = source === "threads"
    ? cleanThreadText(raw.text || "", handle, name)
    : decodeEntities(raw.text || "")
  const text = softenUrls(rawText).trim()
  const links = (Array.isArray(raw.links) ? raw.links : [])
    .map((link) => (typeof link === "string" ? safeHttpUrl(link) : ""))
    .filter(Boolean)
  const posted = raw.created_at || raw.date || ""
  const addedAt = raw.added_at || posted
  const date = posted || addedAt
  const item = {
    id: String(raw.id || raw.url || `${source}-${handle}-${date}`),
    source,
    url: safeHttpUrl(raw.url || ""),
    title: raw.title ? decodeEntities(raw.title).trim() : "",
    text,
    paragraphs: paragraphLines(text),
    words: wordCount(text),
    kind: raw.kind || "",
    lang: raw.lang || "",
    date,
    addedAt,
    sourceIndex,
    dateLabel: formatPieceDate(date),
    monthKey: monthKey(addedAt || date),
    monthLabel: monthLabel(addedAt || date),
    author: { name, handle },
    links,
    media: mediaFromRaw(raw, source),
    quoted: quotedFrom(raw),
    role: "quote",
    pure: false,
    video: false,
    motion: "",
  }
  item.motion = item.media.find((media) => media.motion)?.motion || ""
  item.video = item.motion === "video" || item.motion === "gif"
  if (!item.text && item.quoted) {
    item.text = item.quoted.text
    item.paragraphs = paragraphLines(item.quoted.text)
    item.words = wordCount(item.text)
    item.quoted = null
  }
  assignRole(item)
  if ((item.role === "mosaic" && item.text.length > 700) || (item.role === "figure" && item.text.length > 900)) {
    item.role = "essay"
    item.pure = false
  }
  return item
}

export function unwrapFile(data) {
  if (Array.isArray(data)) return { generated_at: null, items: data }
  if (data && Array.isArray(data.items)) {
    return { generated_at: data.generated_at || null, items: data.items }
  }
  return { generated_at: null, items: [] }
}

const ISSUE_LIMIT = 30
export const LIKE_LIMIT = 20

function byAdded(a, b) {
  const aKey = a.addedAt || ""
  const bKey = b.addedAt || ""
  if (aKey !== bKey) return aKey < bKey ? 1 : -1
  if ((a.sourceIndex ?? 0) !== (b.sourceIndex ?? 0)) return (a.sourceIndex ?? 0) - (b.sourceIndex ?? 0)
  if (a.source !== b.source) {
    if (a.source === "like") return 1
    if (b.source === "like") return -1
    return a.source === "x" ? -1 : 1
  }
  return 0
}

export function mergeItems(xItems, threadItems, limit = ISSUE_LIMIT) {
  const items = [...xItems, ...threadItems]
  items.sort(byAdded)
  const cap = Number.isFinite(limit) ? limit : ISSUE_LIMIT
  return items.slice(0, Math.max(0, cap))
}

export function withLikes(bookmarks, likeItems, limit = LIKE_LIMIT) {
  const seen = new Set(bookmarks.map((item) => item.id))
  const cap = Number.isFinite(limit) ? limit : LIKE_LIMIT
  const likes = likeItems
    .filter((item) => item && item.id && !seen.has(item.id))
    .sort(byAdded)
    .slice(0, Math.max(0, cap))
  return [...bookmarks, ...likes].sort(byAdded)
}

export function buildBlocks(items) {
  const blocks = []
  let previousKey = null
  let seenPiece = false
  for (const item of items) {
    const key = item.monthKey || "undated"
    if (key !== previousKey) {
      if (seenPiece) blocks.push({ type: "month", label: item.monthLabel || "Undated" })
      previousKey = key
    }
    blocks.push({ type: "piece", item })
    seenPiece = true
  }
  return blocks
}

export function issueDateFrom(generatedAt, items) {
  const stamp = generatedAt || items.find((item) => item.date)?.date || ""
  return formatIssueDate(stamp)
}

const SOURCE_LABELS = { x: "X", like: "X", threads: "Threads", instagram: "Instagram", pinterest: "Pinterest", link: "Link", upload: "Upload", audio: "Audio" }

export function namesOf(item) {
  const handle = item.author.handle
  const name = item.author.name
  const same = !name || slug(name) === slug(handle)
  const primary = same ? (handle ? `@${handle}` : "Anonymous") : name
  const secondary = []
  if (!same && handle) secondary.push(`@${handle}`)
  if (item.dateLabel) secondary.push(item.dateLabel)
  secondary.push(SOURCE_LABELS[item.source] || "X")
  if (item.pure && item.motion === "video") secondary.push("Video")
  if (item.pure && item.motion === "gif") secondary.push("GIF")
  return { primary, secondary: secondary.join(" · ") }
}

export function accessLabel(item) {
  const { primary } = namesOf(item)
  const when = item.dateLabel ? `, ${item.dateLabel}` : ""
  if (item.role === "mosaic") return `Gallery by ${primary}${when}`
  if (item.video) return `Video by ${primary}${when}`
  if (item.media.length) return `Photo by ${primary}${when}`
  return `${primary}${when}`
}

export function briefOf(item) {
  let domain = hostnameOf(item.links[0] || "")
  if (!domain) {
    const match = String(item.text || "").match(/\b[a-z0-9.-]+\.[a-z]{2,}\b/i)
    domain = match ? match[0].replace(/^www\./, "") : ""
  }
  let headline = item.text.replace(/\s+/g, " ").trim()
  if (domain && headline.toLowerCase().endsWith(domain.toLowerCase())) {
    headline = headline.slice(0, -domain.length).replace(/[\s:–—|-]+$/g, "").trim()
  }
  if (domain && headline.toLowerCase() === domain.toLowerCase()) headline = ""
  return { domain, headline }
}
