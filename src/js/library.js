import { normalizeItem } from "./normalize.js"

// Turn a row from the inspo-api into the shape the board already understands.
export function fromApi(row, index) {
  const media = []
  let audioFile = null
  for (const m of row.media || []) {
    if (m.type === "audio") {
      audioFile = m
      continue
    }
    const motion = m.type === "video" || m.type === "gif"
    if (m.storage_path) {
      media.push({
        type: m.type,
        trusted: true,
        src: m.poster_url || (m.type === "photo" ? m.url : ""),
        video_url: motion ? m.url : "",
        width: m.width,
        height: m.height,
        alt: m.alt || "",
      })
    } else {
      media.push({
        type: m.type,
        url: m.type === "photo" ? m.remote_url : m.poster_url || "",
        poster: m.poster_url || "",
        video_url: motion ? m.remote_url : "",
        hotlink: true,
        width: m.width,
        height: m.height,
        alt: m.alt || "",
      })
    }
  }
  const item = normalizeItem(
    {
      id: row.id,
      source: row.source,
      url: row.url || "",
      title: row.title && row.source !== "x" && row.source !== "threads" ? row.title : "",
      text: row.body || "",
      author: { name: row.author_name || "", handle: row.author_handle || "" },
      created_at: row.posted_at || row.saved_at,
      added_at: row.saved_at,
      links: row.links || [],
      quoted: row.quoted,
      media,
    },
    row.source,
    index,
  )
  item.tags = row.tags || []
  item.summary = row.summary || ""
  item.theme = row.theme_id || "other"
  item.facets = row.facets && typeof row.facets === "object" ? row.facets : {}
  item.audio = null
  if (row.source === "audio") {
    item.audio = { ...(row.audio || { status: "uploaded", segments: [], notes: [] }), url: audioFile?.url || "" }
    item.role = "audio"
    item.pure = false
  }
  return item
}

export function searchText(item) {
  return [
    item.title,
    item.text,
    item.summary,
    item.author.name,
    item.author.handle,
    item.themeLabel,
    ...(item.tags || []),
    item.audio?.transcript,
    item.url,
  ]
    .filter(Boolean)
    .join("\n")
    .toLowerCase()
}
