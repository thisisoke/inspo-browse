import { AuthError, api, askClaude } from "./api.js"

const BATCH = 25

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}

const forClaude = (item, previous) => ({
  id: item.id,
  source: item.source,
  title: item.title,
  text: item.text,
  author: item.author?.handle || item.author?.name || "",
  theme: item.dbThemeLabel || "",
  tags: item.tags || [],
  ...(previous ? { previous } : {}),
})

const niceDate = (iso) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" })
const validDimension = (name) => /^[a-z0-9][a-z0-9 _-]{0,39}$/i.test(name || "")

// "Ask Claude": organize the library along a new dimension, or find items by meaning.
// Every run is saved as a view. Before a new organize run, Claude looks at past views and may reuse or refine one.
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

  const freshRow = el("label", "ask-fresh")
  const fresh = document.createElement("input")
  fresh.type = "checkbox"
  freshRow.append(fresh, document.createTextNode(" Start fresh, ignore past views"))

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

  const history = document.createElement("details")
  history.className = "ask-history"
  const summary = el("summary", "", "Past views")
  const list = el("ul", "ask-list")
  history.append(summary, list)

  panel.append(modes, form, freshRow, status, groupRow, clear, history)
  document.body.appendChild(panel)

  let mode = "organize"
  const setMode = (next) => {
    mode = next
    organize.classList.toggle("is-selected", mode === "organize")
    find.classList.toggle("is-selected", mode === "find")
    freshRow.hidden = mode !== "organize"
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
    if (dimension === "theme" || !window.confirm(`Remove the "${dimension}" dimension from every item? Saved views keep their snapshot.`)) return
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

  // ---- history list ----
  async function refreshHistory() {
    try {
      const { views } = await api.views()
      summary.textContent = views.length ? `Past views (${views.length})` : "Past views"
      list.replaceChildren(
        ...views.map((view) => {
          const li = el("li", "ask-view")
          const open = el("button", "ask-open")
          open.type = "button"
          open.append(
            el("span", "ask-view-title", view.instruction),
            el("span", "ask-view-meta", `${view.mode === "organize" ? view.dimension || "organize" : "find"} · ${view.item_count} items · ${niceDate(view.created_at)}${view.parent_id ? " · refined" : ""}`),
          )
          open.addEventListener("click", () => openView(view.id))
          const remove = el("button", "ask-drop", "×")
          remove.type = "button"
          remove.setAttribute("aria-label", "Delete this view")
          remove.addEventListener("click", async () => {
            await api.deleteView(view.id).catch(fail)
            refreshHistory()
          })
          li.append(open, remove)
          return li
        }),
      )
    } catch (error) {
      if (error instanceof AuthError) onAuthLost()
    }
  }

  // Put a saved view back on the board.
  async function openView(id) {
    try {
      const { view } = await api.view(id)
      if (view.mode === "find") {
        onFind(new Map(view.matches.map((m) => [m.id, m.reason])))
        clear.hidden = false
        status.textContent = `Showing "${view.instruction}" (${view.matches.length} found).`
        return
      }
      const items = new Map(getItems().map((item) => [item.id, item]))
      const entries = Object.entries(view.assignments).filter(([itemId]) => items.has(itemId))
      for (let i = 0; i < entries.length; i += 400) {
        await api.saveFacets(view.dimension, entries.slice(i, i + 400).map(([itemId, label]) => ({ id: itemId, label })))
      }
      for (const [itemId, label] of entries) {
        const item = items.get(itemId)
        item.facets = { ...(item.facets || {}), [view.dimension]: label }
      }
      refreshGroups()
      select.value = view.dimension
      drop.hidden = false
      onGroup(view.dimension)
      status.textContent = `Showing "${view.instruction}" (${niceDate(view.created_at)}).`
    } catch (error) {
      fail(error)
    }
  }

  // ---- organize ----
  async function labelItems(items, { instruction, dimension, labels, previousOf }, assignments, onProgress) {
    let dim = dimension
    let model = ""
    for (let i = 0; i < items.length; i += BATCH) {
      const batch = items.slice(i, i + BATCH)
      onProgress(i)
      const result = await askClaude({
        mode: "organize",
        instruction,
        dimension: dim,
        existingLabels: [...labels],
        items: batch.map((item) => forClaude(item, previousOf?.(item))),
      })
      dim = dim || result.dimension
      if (!validDimension(dim)) dim = "custom"
      await api.saveFacets(dim, result.assignments)
      const byId = new Map(batch.map((item) => [item.id, item]))
      for (const { id, label } of result.assignments) {
        labels.add(label)
        assignments.set(id, label)
        const item = byId.get(id)
        if (item) item.facets = { ...(item.facets || {}), [dim]: label }
      }
      model = result.model || model
    }
    return { dimension: dim, model }
  }

  // Ask Claude whether anything we've done before is a useful starting point.
  async function recallPrior(instruction) {
    if (fresh.checked) return null
    const { views } = await api.views()
    const past = views.filter((view) => view.mode === "organize" && validDimension(view.dimension)).slice(0, 40)
    if (!past.length) return null
    status.textContent = "Checking what we've done before…"
    const verdict = await askClaude({
      mode: "recall",
      instruction,
      views: past.map((view) => ({
        id: view.id,
        instruction: view.instruction,
        dimension: view.dimension,
        labels: Object.keys(view.labels || {}),
        created: view.created_at,
      })),
    })
    if (!verdict.viewId || verdict.relation === "none") return null
    const { view } = await api.view(verdict.viewId)
    return { view, relation: verdict.relation, reason: verdict.reason }
  }

  async function organizeAll(instruction) {
    const items = getItems()
    const prior = await recallPrior(instruction)
    const assignments = new Map()
    const labels = new Set()
    let dimension = ""
    let how = "fresh"

    if (prior) {
      const { view, relation, reason } = prior
      status.textContent = `Building on "${view.instruction}" (${niceDate(view.created_at)}): ${reason}`
      dimension = view.dimension
      for (const label of Object.keys(view.labels || {})) labels.add(label)
      how = relation
      if (relation === "same") {
        // Reuse the saved result and only label what's new since then.
        const known = items.filter((item) => view.assignments[item.id])
        for (const item of known) {
          assignments.set(item.id, view.assignments[item.id])
          item.facets = { ...(item.facets || {}), [dimension]: view.assignments[item.id] }
        }
        for (let i = 0; i < known.length; i += 400) {
          await api.saveFacets(dimension, known.slice(i, i + 400).map((item) => ({ id: item.id, label: view.assignments[item.id] })))
        }
        const fresher = items.filter((item) => !view.assignments[item.id])
        if (!fresher.length) {
          status.textContent = `You've asked this before. Reused "${view.instruction}" (${niceDate(view.created_at)}); nothing new to label.`
          finish(dimension)
          return
        }
        const out = await labelItems(fresher, { instruction: view.instruction, dimension, labels }, assignments, (n) => {
          status.textContent = `Reusing "${view.instruction}". Labeling ${fresher.length} new items… ${n} done`
        })
        await record({ instruction, dimension: out.dimension, assignments, parent: view.id, recall: prior, model: out.model })
        status.textContent = `Reused "${view.instruction}" and labeled ${fresher.length} new items.`
        finish(out.dimension)
        return
      }
      if (relation === "related") dimension = "" // only the vocabulary carries over
    }

    const out = await labelItems(
      items,
      {
        instruction,
        dimension,
        labels,
        previousOf: how === "refine" ? (item) => prior.view.assignments[item.id] : undefined,
      },
      assignments,
      (n) => {
        const lead = prior ? `Building on "${prior.view.instruction}". ` : ""
        status.textContent = `${lead}Organizing… ${n} of ${items.length}`
      },
    )
    await record({ instruction, dimension: out.dimension, assignments, parent: prior ? prior.view.id : null, recall: prior, model: out.model })
    status.textContent = `Done. Grouped by "${out.dimension}" (${new Set(assignments.values()).size} groups).${prior ? ` Refined from "${prior.view.instruction}".` : ""}`
    finish(out.dimension)
  }

  async function record({ instruction, dimension, assignments, parent, recall, model }) {
    try {
      await api.saveView({
        mode: "organize",
        instruction,
        dimension,
        assignments: Object.fromEntries(assignments),
        parent_id: parent,
        recall: recall ? { view_id: recall.view.id, relation: recall.relation, reason: recall.reason } : null,
        model,
      })
    } catch {
      /* the labels are saved either way; only the history entry is missing */
    }
    refreshHistory()
  }

  function finish(dimension) {
    refreshGroups()
    select.value = dimension
    drop.hidden = false
    onGroup(dimension)
  }

  // ---- find ----
  async function findAll(instruction) {
    const items = getItems()
    const found = new Map()
    let model = ""
    for (let i = 0; i < items.length; i += BATCH) {
      status.textContent = `Looking… ${Math.min(i, items.length)} of ${items.length}`
      const result = await askClaude({ mode: "find", instruction, items: items.slice(i, i + BATCH).map((item) => forClaude(item)) })
      model = result.model || model
      for (const match of result.matches) found.set(match.id, match.reason)
    }
    status.textContent = found.size ? `${found.size} found. The rest are dimmed; hover a card for why.` : "Nothing fit."
    clear.hidden = false
    onFind(found)
    try {
      await api.saveView({ mode: "find", instruction, matches: [...found].map(([id, reason]) => ({ id, reason })), model })
      refreshHistory()
    } catch {
      /* history is best-effort */
    }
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
      refreshHistory()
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
