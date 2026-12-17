import { AuthError, api, askClaude } from "./api.js"

const BATCH = 25

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}

const forClaude = (item) => ({
  id: item.id,
  source: item.source,
  title: item.title,
  text: item.text,
  author: item.author?.handle || item.author?.name || "",
  theme: item.dbThemeLabel || "",
  tags: item.tags || [],
})

// "Ask Claude": organize the library along a new dimension, or find items by meaning.
export function mountAsk({ getItems, getGroupBy, onGroup, onFind, onAuthLost }) {
  const button = document.querySelector("#ask")
  const panel = el("div", "addpanel askpanel")
  panel.hidden = true
  panel.setAttribute("role", "dialog")
  panel.setAttribute("aria-label", "Ask Claude")

  const modes = el("div", "segment ask-modes")
  const organize = el("button", "", "Organize by…")
  const find = el("button", "", "Find…")
  organize.type = find.type = "button"
  modes.append(organize, find)

  const form = el("form", "add-link")
  const input = document.createElement("input")
  input.setAttribute("aria-label", "Ask Claude")
  const run = el("button", "", "Go")
  run.type = "submit"
  form.append(input, run)

  const status = el("p", "ask-status")
  status.setAttribute("aria-live", "polite")

  const groupRow = el("label", "ask-group", "Group by ")
  const select = document.createElement("select")
  groupRow.appendChild(select)
  const drop = el("button", "ask-drop", "Remove")
  drop.type = "button"
  groupRow.appendChild(drop)
  const clear = el("button", "ask-drop", "Clear results")
  clear.type = "button"
  clear.hidden = true

  panel.append(modes, form, status, groupRow, clear)
  document.body.appendChild(panel)

  let mode = "organize"
  const setMode = (next) => {
    mode = next
    organize.classList.toggle("is-selected", mode === "organize")
    find.classList.toggle("is-selected", mode === "find")
    input.placeholder = mode === "organize"
      ? "A new angle: mood, color palette, good for a landing page…"
      : "Describe what you're after: calm interfaces with lots of whitespace…"
    input.focus()
  }
  organize.addEventListener("click", () => setMode("organize"))
  find.addEventListener("click", () => setMode("find"))

  function refreshGroups() {
    const dims = new Set()
    for (const item of getItems()) for (const key of Object.keys(item.facets || {})) dims.add(key)
    const current = getGroupBy()
    select.replaceChildren(new Option("Theme", "theme"), ...[...dims].sort().map((d) => new Option(d, d)))
    select.value = dims.has(current) ? current : "theme"
    drop.hidden = select.value === "theme"
  }
  select.addEventListener("change", () => {
    drop.hidden = select.value === "theme"
    onGroup(select.value)
  })
  drop.addEventListener("click", async () => {
    const dimension = select.value
    if (dimension === "theme" || !window.confirm(`Remove the "${dimension}" dimension from every item?`)) return
    try {
      await api.dropFacet(dimension)
      for (const item of getItems()) delete item.facets?.[dimension]
      onGroup("theme")
      refreshGroups()
      status.textContent = `Removed "${dimension}".`
    } catch (error) {
      status.textContent = error.message
    }
  })
  clear.addEventListener("click", () => {
    onFind(null)
    clear.hidden = true
    status.textContent = ""
  })

  const fail = (error) => {
    if (error instanceof AuthError) onAuthLost()
    status.textContent = error.message
  }

  async function organizeAll(instruction) {
    const items = getItems()
    let dimension = ""
    const labels = new Set()
    let done = 0
    for (let i = 0; i < items.length; i += BATCH) {
      const batch = items.slice(i, i + BATCH)
      status.textContent = `Organizing… ${done} of ${items.length}`
      const result = await askClaude({
        mode: "organize",
        instruction,
        dimension,
        existingLabels: [...labels],
        items: batch.map(forClaude),
      })
      dimension = dimension || result.dimension
      if (!/^[a-z0-9][a-z0-9 _-]{0,39}$/i.test(dimension)) dimension = "custom"
      await api.saveFacets(dimension, result.assignments)
      const byId = new Map(batch.map((item) => [item.id, item]))
      for (const { id, label } of result.assignments) {
        labels.add(label)
        const item = byId.get(id)
        if (item) item.facets = { ...(item.facets || {}), [dimension]: label }
      }
      done += batch.length
    }
    status.textContent = `Done. Grouped by "${dimension}" (${labels.size} groups).`
    refreshGroups()
    select.value = dimension
    drop.hidden = false
    onGroup(dimension)
  }

  async function findAll(instruction) {
    const items = getItems()
    const found = new Map()
    for (let i = 0; i < items.length; i += BATCH) {
      status.textContent = `Looking… ${Math.min(i, items.length)} of ${items.length}`
      const result = await askClaude({ mode: "find", instruction, items: items.slice(i, i + BATCH).map(forClaude) })
      for (const match of result.matches) found.set(match.id, match.reason)
    }
    status.textContent = found.size ? `${found.size} found. The rest are dimmed; hover a card for why.` : "Nothing fit."
    clear.hidden = false
    onFind(found)
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault()
    const instruction = input.value.trim()
    if (!instruction) return
    if (!getItems().length) {
      status.textContent = "Nothing on the board yet."
      return
    }
    run.disabled = true
    try {
      await (mode === "organize" ? organizeAll(instruction) : findAll(instruction))
    } catch (error) {
      fail(error)
    }
    run.disabled = false
  })

  const toggle = (open) => {
    panel.hidden = !open
    button.classList.toggle("is-on", open)
    if (open) {
      const add = document.querySelector(".addpanel:not(.askpanel)")
      if (add) add.hidden = true
      document.querySelector("#add")?.classList.remove("is-on")
      refreshGroups()
      setMode(mode)
    }
  }
  button.addEventListener("click", () => toggle(panel.hidden))
  document.querySelector("#add")?.addEventListener("click", () => {
    panel.hidden = true
    button.classList.remove("is-on")
  })
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !panel.hidden) toggle(false)
  })
  return { refreshGroups }
}
