import { API_BASE } from "./config.js"

const KEY = "inspo.key"

export class AuthError extends Error {}

export function getKey() {
  return localStorage.getItem(KEY) || ""
}
export function setKey(value) {
  localStorage.setItem(KEY, value.trim())
}
export function forgetKey() {
  localStorage.removeItem(KEY)
}

// Allow https://site/#key=... to sign in a new device in one click.
export function adoptKeyFromHash() {
  const match = location.hash.match(/key=([^&]+)/)
  if (!match) return
  setKey(decodeURIComponent(match[1]))
  history.replaceState(null, "", location.pathname + location.search)
}

async function call(path, { method = "GET", body } = {}) {
  const response = await fetch(`${API_BASE}/${path}`, {
    method,
    headers: { "x-inspo-key": getKey(), ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (response.status === 401) throw new AuthError("unauthorized")
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`)
  return data
}

export const api = {
  ping: () => call("ping"),
  items: (params = "") => call(`items${params}`),
  saveLink: (url) => call("link", { method: "POST", body: { url } }),
  signUpload: (filename, kind) => call("upload/sign", { method: "POST", body: { filename, kind } }),
  commitUpload: (payload) => call("upload/commit", { method: "POST", body: payload }),
  saveTranscript: (id, transcript) => call(`audio/${id}/transcript`, { method: "POST", body: transcript }),
  saveNotes: (id, notes) => call(`audio/${id}/notes`, { method: "POST", body: { notes } }),
  setCategory: (id, theme_id, tags) => call(`items/${id}/category`, { method: "POST", body: { theme_id, tags } }),
  remove: (id) => call(`items/${id}`, { method: "DELETE" }),
  views: () => call("views"),
  view: (id) => call(`views/${id}`),
  saveView: (view) => call("views", { method: "POST", body: view }),
  deleteView: (id) => call(`views/${id}`, { method: "DELETE" }),
  saveFacets: (dimension, assignments) => call("facets", { method: "POST", body: { dimension, assignments } }),
  dropFacet: (dimension) => call(`facets/${encodeURIComponent(dimension)}`, { method: "DELETE" }),
  importItems: (items) => call("import", { method: "POST", body: { items } }),
}

// Direct-to-storage upload through a signed URL (the file never passes through the function).
export async function putFile(signedUrl, file) {
  const form = new FormData()
  form.append("cacheControl", "31536000")
  form.append("", file)
  const response = await fetch(signedUrl, { method: "PUT", body: form })
  if (!response.ok) throw new Error(`Upload failed (${response.status})`)
}

// Claude-powered questions run in a Netlify Function (the Anthropic key lives in Netlify, not in the page).
export async function askClaude(payload) {
  const response = await fetch("/api/ask", {
    method: "POST",
    headers: { "x-inspo-key": getKey(), "content-type": "application/json" },
    body: JSON.stringify(payload),
  })
  if (response.status === 401) throw new AuthError("unauthorized")
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`)
  return data
}
