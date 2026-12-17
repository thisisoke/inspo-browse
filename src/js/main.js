import { clearStoredLayout, mountBoard } from "./board.js"
import { mountFullscreen } from "./fullscreen.js"
import { paintMark } from "./mark.js"
import { AuthError, adoptKeyFromHash, api, getKey } from "./api.js"
import { mountAsk } from "./ask.js"
import { fromApi, searchText } from "./library.js"
import { mountAdd, mountSearch, showLock } from "./panels.js"
import { applyAppearance, configureSettings, mountSettings, readSettings, syncMotionClass, visibleItem } from "./settings.js"
import { formatUpdateStamp } from "./text.js"

adoptKeyFromHash()
configureSettings("pinfield.settings.v1")
applyAppearance()
syncMotionClass()
paintMark(document.querySelector(".mark-anim"))
paintMark(document.querySelector(".mark-still"))

const viewport = document.querySelector("#viewport")
const updatedEl = document.querySelector("#issue-updated")
const statusEl = document.querySelector("#status")
const statusTitle = document.querySelector("#status-title")
const statusLive = document.querySelector("#status-live")
const statusAction = document.querySelector("#status-action")

const FALLBACK_LABELS = {
  title: "Settings",
  appearance: "Appearance",
  light: "Light",
  dark: "Dark",
  system: "System",
  showLikes: "Show likes",
  sources: "Sources",
  sourceX: "X",
  sourceThreads: "Threads",
  reduceMotion: "Reduce animations",
  resetLayout: "Reset layout",
  resetConfirm: "Clear saved positions and sizes?",
  resetYes: "Reset",
  resetNo: "Cancel",
  empty: "Nothing to show yet",
  emptyAction: "Turn on a source in Settings",
  loadError: "Could not load posts",
  retry: "Retry",
  recenter: "Recenter",
  emptyBoard: "Nothing to show yet",
  fullscreenEnter: "Full screen",
  fullscreenExit: "Exit full screen",
}

async function readFile(url) {
  const response = await fetch(url, { cache: "no-store" })
  if (!response.ok) throw new Error(url)
  return response.json()
}

function showStatus(mode) {
  if (!statusEl) return
  statusEl.hidden = mode === "hidden"
  statusEl.dataset.state = mode
  const recenter = document.querySelector("#recenter")
  if (mode !== "hidden" && recenter) recenter.hidden = true
  if (!statusTitle || !statusAction) return
  if (mode === "empty") {
    statusTitle.textContent = labels.emptyBoard || labels.empty
    statusAction.hidden = false
    statusAction.dataset.action = "settings"
    statusAction.textContent = labels.emptyAction
  } else if (mode === "error") {
    statusTitle.textContent = labels.loadError
    statusAction.hidden = false
    statusAction.dataset.action = "retry"
    statusAction.textContent = labels.retry
  } else {
    statusAction.hidden = true
  }
  if (statusLive) {
    if (mode === "loading") statusLive.textContent = "Loading"
    else if (mode === "empty") statusLive.textContent = statusTitle.textContent
    else if (mode === "error") statusLive.textContent = statusTitle.textContent
    else statusLive.textContent = ""
  }
}

function applyUi(ui) {
  const labels = { ...FALLBACK_LABELS, ...(ui.labels || {}) }
  if (ui.title) document.title = ui.title
  const description = document.querySelector('meta[name="description"]')
  if (description && ui.description) description.setAttribute("content", ui.description)
  const mark = ui.mark === "text" ? "text" : "logo"
  document.documentElement.dataset.mark = mark
  const name = ui.label || ui.title || "Pinfield"
  const brandText = document.querySelector(".brand-text")
  if (brandText) brandText.textContent = name
  const logo = document.querySelector(".brand-logo-light")
  if (logo) logo.alt = name
  for (const node of document.querySelectorAll("[data-ui-label]")) {
    const value = labels[node.dataset.uiLabel]
    if (!value) continue
    node.setAttribute("aria-label", value)
    if (node.id === "recenter") node.textContent = value
  }
  for (const node of document.querySelectorAll("[data-ui-tip]")) {
    const value = labels[node.dataset.uiTip]
    if (value) node.dataset.tip = value
  }
  return labels
}

let allItems = []
let themeFile = { order: [], themes: [] }
let unmount = () => {}
let mounted = false
let labels = FALLBACK_LABELS
let settingsReady = false
let starting = false

let query = ""
let reportSearch = () => {}
let found = null
let dbThemeFile = { order: [], themes: [] }
let groupBy = localStorage.getItem("inspo.groupBy") || "theme"

const slugOf = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "other"

// "Theme" uses the stored theme; any other choice groups by an AI-made dimension (item.facets).
function applyGrouping() {
  if (groupBy !== "theme" && !allItems.some((item) => item.facets?.[groupBy])) groupBy = "theme"
  if (groupBy === "theme") {
    for (const item of allItems) {
      item.theme = item.dbTheme
      item.themeLabel = item.dbThemeLabel
    }
    themeFile = dbThemeFile
    return
  }
  const counts = new Map()
  for (const item of allItems) {
    const label = item.facets?.[groupBy] || ""
    item.themeLabel = label || "Other"
    item.theme = label ? `f-${slugOf(label)}` : "other"
    if (label) counts.set(item.theme, { label, n: (counts.get(item.theme)?.n || 0) + 1 })
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1].n - a[1].n)
  themeFile = { order: ranked.map(([id]) => id), themes: ranked.map(([id, v]) => ({ id, label: v.label })) }
}

function applySearch() {
  const cards = [...document.querySelectorAll(".world .card")]
  const byId = new Map(allItems.map((item) => [item.id, searchText(item)]))
  let matches = 0
  for (const card of cards) {
    const hit = (!query || (byId.get(card.dataset.id) || "").includes(query)) && (!found || found.has(card.dataset.id))
    card.classList.toggle("is-dim", !hit)
    if (found?.get(card.dataset.id)) card.title = found.get(card.dataset.id)
    else card.removeAttribute("title")
    if (hit) matches += 1
  }
  reportSearch(matches, cards.length)
}

function showBoard() {
  unmount()
  mounted = false
  const items = allItems.filter((item) => visibleItem(item))
  const world = viewport.querySelector(".world")
  if (!items.length) {
    if (world) world.replaceChildren()
    showStatus("empty")
    return
  }
  showStatus("hidden")
  unmount = mountBoard(viewport, items, themeFile) || (() => {})
  mounted = true
  applySearch()
}

async function start() {
  if (starting) return
  starting = true
  if (!mounted) showStatus("loading")
  try {
    let ui = { title: "Pinfield", label: "Pinfield", mark: "logo", labels: {} }
    try {
      ui = await readFile("data/ui.json")
    } catch {
      ui = { title: "Pinfield", label: "Pinfield", mark: "logo", labels: {} }
    }
    labels = applyUi(ui)

    if (!getKey()) {
      showLock(start)
      showStatus("hidden")
      return
    }
    let data
    try {
      data = await api.items("?limit=1000")
    } catch (error) {
      if (error instanceof AuthError) {
        showLock(start, "Please sign in again.")
        showStatus("hidden")
      } else showStatus("error")
      return
    }
    const themeList = data.themes || []
    dbThemeFile = { order: themeList.map((theme) => theme.id), themes: themeList }
    const labelOf = new Map(themeList.map((theme) => [theme.id, theme.label]))
    const items = data.items.map((row, index) => fromApi(row, index))
    for (const item of items) {
      item.dbTheme = item.theme
      item.dbThemeLabel = labelOf.get(item.theme) || "Other"
    }
    const board = { generated_at: new Date().toISOString() }
    const updateLabel = formatUpdateStamp(board.generated_at || "")
    if (updateLabel && updatedEl) updatedEl.textContent = updateLabel
    allItems = items
    applyGrouping()
    if (!allItems.length) {
      showStatus("empty")
      return
    }
    showBoard()
    applySearch()
  } catch {
    showStatus("error")
  } finally {
    starting = false
    ensureSettings()
  }
}

function ensureSettings() {
  if (settingsReady) return
  settingsReady = true
  watchSettings()
}

let previous = readSettings()

function watchSettings() {
  mountSettings({
    labels,
    onChange(next) {
      const filterChanged = next.showLikes !== previous.showLikes || next.showX !== previous.showX || next.showThreads !== previous.showThreads
      previous = next
      if (filterChanged) showBoard()
    },
    onReset() {
      if (!mounted) clearStoredLayout()
      document.dispatchEvent(new CustomEvent("pinfield-reset"))
    },
  })
  mountFullscreen({ enter: labels.fullscreenEnter, exit: labels.fullscreenExit })
}

reportSearch = mountSearch((value) => {
  query = value
  applySearch()
})
mountAdd({
  onAdded: () => refresh(),
  onAuthLost: () => showLock(start, "Please sign in again."),
})
mountAsk({
  getItems: () => allItems,
  getGroupBy: () => groupBy,
  onGroup: (name) => {
    groupBy = name
    localStorage.setItem("inspo.groupBy", name)
    applyGrouping()
    showBoard()
  },
  onFind: (result) => {
    found = result
    applySearch()
  },
  onAuthLost: () => showLock(start, "Please sign in again."),
})
document.addEventListener("inspo-refresh", () => refresh())

async function refresh() {
  starting = false
  await start()
}

statusAction?.addEventListener("click", () => {
  if (statusAction.dataset.action === "retry") start()
  else {
    document.querySelector("#add")?.click()
  }
})

start()
