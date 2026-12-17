import {
  MEDIA_GROUPS,
  ORIGIN_Y,
  PAD,
  PILE_DY,
  ZOOM_MAX,
  ZOOM_MIN,
  arrangeGroups,
  arrangePiles,
  cardWidthFor,
  clampCardWidth,
  fannedPositions,
  mediaKind,
  anyCardInView,
  fitView,
  packMasonry,
  packSized,
  placeNew,
  resizeCard,
  soundGroups,
  soundStackStore,
  stackedPositions,
  usablePosition,
  zoomAbout,
} from "./layout.js"
import { installMotion, renderCard } from "./render.js"
import { motionReduced } from "./settings.js"
import { themeOrder } from "./themes.js"

const STORE = "pinfield.board.v1"

export function clearStoredLayout() {
  try {
    localStorage.removeItem(STORE)
  } catch {
    /* ignore */
  }
}
const DRAG_THRESHOLD = 8

function clampZoom(value) {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value))
}

function readStore() {
  try {
    const data = JSON.parse(localStorage.getItem(STORE) || "null")
    if (!data || data.v !== 1) return null
    if (typeof data.cardWidth !== "number" || data.cardWidth < 120 || data.cardWidth > 480) return null
    if (!data.positions || typeof data.positions !== "object") return null
    return data
  } catch {
    return null
  }
}

function controlZone(event) {
  if (event.target.closest("[data-interactive]")) return true
  const video = event.target.closest("video")
  if (!video || video.dataset.motion !== "video") return false
  const rect = video.getBoundingClientRect()
  return event.clientY >= rect.bottom - Math.max(36, rect.height * 0.22)
}

export function mountBoard(viewport, items, themeFile) {
  const world = viewport.querySelector(".world")
  const zoomOut = document.querySelector("#zoom-out")
  const zoomIn = document.querySelector("#zoom-in")
  const reset = document.querySelector("#reset-layout")
  const recenter = document.querySelector("#recenter")
  const arrange = document.querySelector("#auto-arrange")
  const sortType = document.querySelector("#sort-type")
  const stackTheme = document.querySelector("#stack-theme")
  const eager = { count: 8 }
  const nodes = new Map()
  const fragment = document.createDocumentFragment()
  for (const item of items) {
    const card = renderCard(item, eager)
    nodes.set(item.id, card)
    fragment.appendChild(card)
  }
  world.replaceChildren(fragment)
  world.style.visibility = "hidden"

  const ids = items.map((item) => item.id)
  let cardWidth = 280
  let positions = {}
  let zoom = 1
  let panX = 0
  let panY = 0
  let gesture = null
  let pointers = new Map()
  let suppressClick = false
  let saveTimer = 0
  let moveTimer = 0
  let settling = false
  let groupLabels = []
  let stacks = null
  const unlisten = []

  function listen(target, type, fn, options) {
    target.addEventListener(type, fn, options)
    unlisten.push(() => target.removeEventListener(type, fn, options))
  }

  function cardBoxes() {
    const boxes = []
    for (const id of ids) {
      const pos = positions[id]
      const card = nodes.get(id)
      if (!pos || !card || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) continue
      boxes.push({
        x: pos.x,
        y: pos.y,
        w: card.offsetWidth || pos.w || cardWidth,
        h: card.offsetHeight || 160,
      })
    }
    return boxes
  }

  function cardsInView() {
    const viewW = viewport.clientWidth
    const viewH = viewport.clientHeight
    if (viewW < 40 || viewH < 40) return true
    return anyCardInView(cardBoxes(), panX, panY, zoom, viewW, viewH)
  }

  function syncRecenter() {
    const button = document.querySelector("#recenter")
    if (!button) return
    button.hidden = !ids.length || cardsInView()
  }

  function focusCluster(boxes) {
    if (boxes.length < 2) return boxes
    const xs = boxes.map((box) => box.x).sort((a, b) => a - b)
    const ys = boxes.map((box) => box.y).sort((a, b) => a - b)
    const midX = xs[Math.floor(xs.length / 2)]
    const midY = ys[Math.floor(ys.length / 2)]
    const near = boxes.filter((box) => Math.abs(box.x - midX) < 1200 && Math.abs(box.y - midY) < 1200)
    return near.length ? near : boxes
  }

  function recenterView() {
    const viewW = viewport.clientWidth
    const viewH = viewport.clientHeight
    if (viewW < 40 || viewH < 40) return
    const boxes = cardBoxes()
    let next = fitView(boxes, viewW, viewH)
    zoom = next.zoom
    panX = next.panX
    panY = next.panY
    if (!cardsInView()) {
      next = fitView(focusCluster(boxes), viewW, viewH)
      zoom = next.zoom
      panX = next.panX
      panY = next.panY
    }
    applyView()
  }

  function applyView() {
    world.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`
    syncRecenter()
  }

  function widthOf(id) {
    return clampCardWidth(positions[id]?.w, cardWidth)
  }

  function place(card, pos) {
    card.style.width = `${clampCardWidth(pos.w, cardWidth)}px`
    card.style.left = `${pos.x}px`
    card.style.top = `${pos.y}px`
    card.style.zIndex = String(pos.z)
    card.style.setProperty("--tilt", `${pos.r || 0}deg`)
  }

  function placeAll() {
    for (const [id, card] of nodes) {
      const pos = positions[id]
      if (pos) place(card, pos)
    }
    applyView()
    world.style.visibility = "visible"
  }

  function measureSizes() {
    const sizes = {}
    for (const id of ids) {
      const card = nodes.get(id)
      const width = widthOf(id)
      card.style.width = `${width}px`
      sizes[id] = { w: width, h: card.offsetHeight || 180 }
    }
    return sizes
  }

  function clearGroups() {
    groupLabels = []
    world.querySelectorAll(".group-label").forEach((node) => node.remove())
  }

  function showGroups(labels) {
    clearGroups()
    groupLabels = labels.map((item) => ({ label: item.label, x: item.x, y: item.y }))
    for (const item of groupLabels) {
      const node = document.createElement("p")
      node.className = "group-label"
      node.textContent = item.label
      node.style.left = `${item.x}px`
      node.style.top = `${item.y}px`
      world.appendChild(node)
    }
  }

  function persist() {
    const kept = {}
    for (const id of ids) {
      const pos = positions[id]
      if (!pos) continue
      const stored = {
        x: Math.round(pos.x * 10) / 10,
        y: Math.round(pos.y * 10) / 10,
        z: pos.z,
      }
      if (Number.isFinite(pos.w) && Math.abs(pos.w - cardWidth) > 1) stored.w = Math.round(pos.w)
      if (Number.isFinite(pos.r) && Math.abs(pos.r) > 0.05) stored.r = Math.round(pos.r * 10) / 10
      kept[id] = stored
    }
    const payload = {
      v: 1,
      cardWidth,
      positions: kept,
      view: {
        panX: Math.round(panX * 10) / 10,
        panY: Math.round(panY * 10) / 10,
        zoom: Math.round(zoom * 1000) / 1000,
      },
    }
    if (groupLabels.length) payload.groups = groupLabels
    if (stacks?.active) {
      const piles = {}
      for (const pile of Object.values(stacks.piles)) {
        piles[pile.theme] = {
          label: pile.label,
          x: Math.round(pile.x * 10) / 10,
          y: Math.round(pile.y * 10) / 10,
          zBase: pile.zBase,
          open: pile.open,
          ids: pile.ids,
        }
      }
      payload.stacks = { piles }
    }
    try {
      localStorage.setItem(STORE, JSON.stringify(payload))
    } catch {
      /* a full or private store still leaves the board usable */
    }
  }

  function saveSoon() {
    window.clearTimeout(saveTimer)
    saveTimer = window.setTimeout(persist, 160)
  }

  function layoutFresh() {
    clearGroups()
    clearStacks()
    const plan = cardWidthFor(viewport.clientWidth || window.innerWidth)
    cardWidth = plan.cardWidth
    positions = {}
    const sizes = measureSizes()
    const heights = Object.fromEntries(ids.map((id) => [id, sizes[id].h]))
    positions = packMasonry(ids, heights, plan.columns, cardWidth, PAD, ORIGIN_Y)
    zoom = 1
    panX = 0
    panY = 0
    placeAll()
  }

  function savedPositions(stored) {
    const saved = {}
    const source = stored.positions && typeof stored.positions === "object" ? stored.positions : {}
    for (const [id, pos] of Object.entries(source)) {
      if (usablePosition(pos)) saved[id] = pos
    }
    return saved
  }

  function layoutFromStore(stored) {
    const saved = savedPositions(stored)
    const known = ids.some((id) => saved[id])
    if (!known) {
      layoutFresh()
      return
    }
    cardWidth = stored.cardWidth
    positions = {}
    for (const id of ids) {
      const entry = saved[id]
      if (entry && Number.isFinite(entry.w)) positions[id] = { w: clampCardWidth(entry.w, cardWidth) }
    }
    const sizes = measureSizes()
    const missing = ids.some((id) => !saved[id])
    positions = placeNew(ids, sizes, saved, PAD, ORIGIN_Y)
    const view = stored.view && typeof stored.view === "object" ? stored.view : {}
    zoom = clampZoom(Number(view.zoom) || 1)
    panX = Number.isFinite(view.panX) && Math.abs(view.panX) <= 100000 ? view.panX : 0
    panY = Number.isFinite(view.panY) && Math.abs(view.panY) <= 100000 ? view.panY : 0
    placeAll()
    const groups = soundGroups(stored.groups)
    if (soundStackStore(stored.stacks)) restoreStacks(stored)
    if (!stacks?.active && !missing && groups) showGroups(groups)
    if (!cardsInView()) recenterView()
  }

  function viewFrame() {
    const width = Math.max(280, viewport.clientWidth / zoom - PAD * 2)
    return {
      originX: (PAD - panX) / zoom,
      originY: (ORIGIN_Y - panY) / zoom,
      width,
    }
  }

  function keepWidths(packed, sizes) {
    const next = {}
    for (const id of ids) {
      const pos = packed[id]
      if (!pos) continue
      next[id] = { x: pos.x, y: pos.y, z: pos.z }
      if (pos.r) next[id].r = pos.r
      if (Math.abs(sizes[id].w - cardWidth) > 1) next[id].w = sizes[id].w
    }
    return next
  }

  function animateTo(next) {
    window.clearTimeout(moveTimer)
    const order = ids.slice().sort((a, b) => next[a].y - next[b].y || next[a].x - next[b].x)
    if (motionReduced()) {
      positions = next
      placeAll()
      persist()
      return
    }
    for (const card of nodes.values()) card.classList.remove("is-moving")
    order.forEach((id, index) => {
      nodes.get(id).style.setProperty("--move-delay", `${Math.min(index, 20) * 18}ms`)
    })
    world.offsetHeight
    settling = true
    for (const card of nodes.values()) card.classList.add("is-moving")
    positions = next
    placeAll()
    const wait = 760 + Math.min(ids.length, 20) * 18
    moveTimer = window.setTimeout(() => {
      settling = false
      for (const card of nodes.values()) card.classList.remove("is-moving")
      persist()
    }, wait)
  }

  function stopMotion() {
    if (!settling) return
    settling = false
    window.clearTimeout(moveTimer)
    for (const card of nodes.values()) card.classList.remove("is-moving")
  }

  function autoArrange() {
    stopMotion()
    clearGroups()
    clearStacks()
    const frame = viewFrame()
    const sizes = measureSizes()
    const entries = ids.map((id) => ({ id, w: sizes[id].w, h: sizes[id].h }))
    animateTo(keepWidths(packSized(entries, frame.width, frame.originX, frame.originY), sizes))
  }

  function sortByMedia() {
    stopMotion()
    clearGroups()
    clearStacks()
    const frame = viewFrame()
    const sizes = measureSizes()
    const buckets = new Map(MEDIA_GROUPS.map((group) => [group.id, []]))
    for (const item of items) {
      const kind = mediaKind(item)
      if (!buckets.has(kind)) continue
      buckets.get(kind).push(item.id)
    }
    const groups = MEDIA_GROUPS.map((group) => ({
      label: group.label,
      entries: buckets.get(group.id).map((id) => ({ id, w: sizes[id].w, h: sizes[id].h })),
    }))
    const arranged = arrangeGroups(groups, frame.width, frame.originX, frame.originY)
    showGroups(arranged.labels.map((label) => ({ ...label, y: label.y })))
    animateTo(keepWidths(arranged.positions, sizes))
  }

  function clearStacks() {
    stacks = null
    world.querySelectorAll(".pile-label").forEach((node) => node.remove())
  }

  function snapshotPositions() {
    const next = {}
    for (const id of ids) {
      const pos = positions[id]
      if (!pos) continue
      next[id] = { x: pos.x, y: pos.y, z: pos.z }
      if (pos.r) next[id].r = pos.r
      if (Number.isFinite(pos.w) && Math.abs(pos.w - cardWidth) > 1) next[id].w = pos.w
    }
    return next
  }

  function pileOf(id) {
    if (!stacks?.active) return null
    for (const pile of Object.values(stacks.piles)) {
      if (pile.ids.includes(id)) return pile
    }
    return null
  }

  function labelPoint(pile, sizes) {
    if (pile.open) {
      let left = Infinity
      let bottom = -Infinity
      for (const id of pile.ids) {
        const pos = positions[id]
        const height = sizes[id]?.h || 180
        left = Math.min(left, pos.x)
        bottom = Math.max(bottom, pos.y + height)
      }
      return { x: Number.isFinite(left) ? left : pile.x, y: bottom + 12 }
    }
    const depth = Math.max(0, pile.ids.length - 1)
    const top = pile.ids[pile.ids.length - 1]
    const height = sizes[top]?.h || 180
    return { x: pile.x, y: pile.y + height + depth * PILE_DY + 12 }
  }

  function showPileLabels() {
    world.querySelectorAll(".pile-label").forEach((node) => node.remove())
    if (!stacks?.active) return
    const sizes = measureSizes()
    for (const pile of Object.values(stacks.piles)) {
      if (!pile.ids.length) continue
      const point = labelPoint(pile, sizes)
      const node = document.createElement("button")
      node.type = "button"
      node.className = "pile-label"
      node.dataset.theme = pile.theme
      node.textContent = `${pile.label} · ${pile.ids.length}`
      node.style.left = `${point.x}px`
      node.style.top = `${point.y}px`
      world.appendChild(node)
    }
  }

  function restoreStacks(stored) {
    const piles = {}
    for (const [theme, pile] of Object.entries(stored.stacks.piles)) {
      if (!pile || !Array.isArray(pile.ids)) continue
      const x = Number(pile.x)
      const y = Number(pile.y)
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue
      if (Math.abs(x) > 20000 || Math.abs(y) > 20000) continue
      const members = pile.ids.filter((id) => positions[id])
      if (!members.length) continue
      piles[theme] = {
        theme,
        label: typeof pile.label === "string" && pile.label ? pile.label : theme,
        x,
        y,
        zBase: Number(pile.zBase) || 1,
        open: Boolean(pile.open),
        ids: members,
      }
    }
    if (!Object.keys(piles).length) return
    stacks = { active: true, piles }
    for (const id of ids) {
      const saved = stored.positions[id]
      if (saved && Number.isFinite(saved.r) && positions[id]) positions[id].r = saved.r
    }
    placeAll()
    showPileLabels()
  }

  function pullOut(id) {
    const pile = pileOf(id)
    if (!pile) return
    const index = pile.ids.indexOf(id)
    if (index < 0) return
    pile.ids.splice(index, 1)
    if (positions[id]) positions[id].r = 0
    if (!pile.ids.length) {
      delete stacks.piles[pile.theme]
      if (!Object.keys(stacks.piles).length) stacks = null
    } else if (!pile.open) {
      const rebuilt = stackedPositions(pile.ids, { x: pile.x, y: pile.y }, pile.zBase)
      for (const [member, pos] of Object.entries(rebuilt)) {
        positions[member].x = pos.x
        positions[member].y = pos.y
        positions[member].z = pos.z
        positions[member].r = pos.r
        place(nodes.get(member), positions[member])
      }
    }
    showPileLabels()
  }

  function togglePile(theme) {
    const pile = stacks?.piles?.[theme]
    if (!pile?.ids.length) return
    stopMotion()
    const sizes = measureSizes()
    pile.open = !pile.open
    const moved = pile.open
      ? fannedPositions(pile.ids, { x: pile.x, y: pile.y }, sizes, pile.zBase)
      : stackedPositions(pile.ids, { x: pile.x, y: pile.y }, pile.zBase)
    const next = snapshotPositions()
    for (const [id, pos] of Object.entries(moved)) {
      next[id] = {
        ...next[id],
        x: pos.x,
        y: pos.y,
        z: pos.z,
        r: pos.r || 0,
      }
      if (!next[id].r) delete next[id].r
    }
    animateTo(next)
    showPileLabels()
  }

  function toggleFromCard(id) {
    const pile = pileOf(id)
    if (!pile) return false
    const top = pile.ids[pile.ids.length - 1]
    if (!pile.open || id === top) {
      togglePile(pile.theme)
      return true
    }
    return false
  }

  function stackByTheme() {
    stopMotion()
    clearGroups()
    clearStacks()
    const frame = viewFrame()
    const sizes = measureSizes()
    const themes = themeOrder(themeFile)
    const groups = []
    for (const theme of themes) {
      const members = items.filter((item) => item.theme === theme.id).map((item) => item.id).reverse()
      if (!members.length) continue
      let w = 0
      let h = 0
      for (const id of members) {
        w = Math.max(w, sizes[id].w)
        h = Math.max(h, sizes[id].h)
      }
      groups.push({
        theme: theme.id,
        label: theme.label || theme.id,
        count: members.length,
        w,
        h,
        ids: members,
      })
    }
    const placed = arrangePiles(groups, frame.width, frame.originX, frame.originY)
    const piles = {}
    const next = snapshotPositions()
    placed.forEach((pile, index) => {
      const zBase = (index + 1) * 40
      piles[pile.theme] = {
        theme: pile.theme,
        label: pile.label,
        x: pile.x,
        y: pile.y,
        zBase,
        open: false,
        ids: pile.ids,
      }
      const stacked = stackedPositions(pile.ids, { x: pile.x, y: pile.y }, zBase)
      for (const [id, pos] of Object.entries(stacked)) {
        next[id] = { ...next[id], x: pos.x, y: pos.y, z: pos.z, r: pos.r }
      }
    })
    stacks = { active: true, piles }
    animateTo(next)
    showPileLabels()
  }

  function zoomAt(originX, originY, factor) {
    const next = zoomAbout({ panX, panY, zoom }, originX, originY, factor)
    zoom = next.zoom
    panX = next.panX
    panY = next.panY
    applyView()
    saveSoon()
  }

  function center() {
    const rect = viewport.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  }

  function openPost(url) {
    if (!url) return
    const opened = window.open(url, "_blank", "noopener,noreferrer")
    if (opened) opened.opener = null
  }

  function pinchInfo() {
    const points = [...pointers.values()]
    const dx = points[0].x - points[1].x
    const dy = points[0].y - points[1].y
    return {
      dist: Math.hypot(dx, dy) || 1,
      midX: (points[0].x + points[1].x) / 2,
      midY: (points[0].y + points[1].y) / 2,
    }
  }

  function onPointerDown(event) {
    if (event.button !== 0) return
    suppressClick = false
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (pointers.size >= 2) {
      if (gesture?.card) {
        gesture.card.classList.remove("is-lifted")
        gesture.card.classList.remove("is-resizing")
      }
      const info = pinchInfo()
      gesture = { type: "pinch", dist: info.dist, zoom, panX, panY, midX: info.midX, midY: info.midY }
      viewport.classList.remove("is-panning")
      return
    }
    if (event.target.closest(".tools") || event.target.closest(".pile-label")) return
    const handle = event.target.closest(".handle")
    const handledCard = handle?.closest(".card")
    if (handle && handledCard && nodes.has(handledCard.dataset.id)) {
      stopMotion()
      clearGroups()
      const pos = positions[handledCard.dataset.id]
      gesture = {
        type: "resize",
        pointerId: event.pointerId,
        card: handledCard,
        corner: handle.dataset.corner,
        x: event.clientX,
        y: event.clientY,
        originX: pos.x,
        originY: pos.y,
        originW: handledCard.offsetWidth,
        originH: handledCard.offsetHeight,
      }
      handledCard.classList.add("is-resizing")
      try {
        handledCard.setPointerCapture(event.pointerId)
      } catch {
        /* the pointer can already be gone */
      }
      return
    }
    const card = event.target.closest(".card")
    if (card && nodes.has(card.dataset.id)) stopMotion()
    if (card && nodes.has(card.dataset.id) && !controlZone(event)) {
      const pos = positions[card.dataset.id]
      gesture = {
        type: "arm-drag",
        pointerId: event.pointerId,
        card,
        x: event.clientX,
        y: event.clientY,
        originX: pos.x,
        originY: pos.y,
      }
      return
    }
    if (event.target.closest("video")) return
    gesture = {
      type: "arm-pan",
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      panX,
      panY,
    }
  }

  function onPointerMove(event) {
    const point = pointers.get(event.pointerId)
    if (point) {
      point.x = event.clientX
      point.y = event.clientY
    }
    if (gesture && gesture.type === "pinch" && pointers.size >= 2) {
      const info = pinchInfo()
      const next = zoomAbout(
        { panX: gesture.panX, panY: gesture.panY, zoom: gesture.zoom },
        gesture.midX,
        gesture.midY,
        info.dist / gesture.dist,
      )
      const shiftX = info.midX - gesture.midX
      const shiftY = info.midY - gesture.midY
      zoom = next.zoom
      panX = next.panX + shiftX
      panY = next.panY + shiftY
      applyView()
      return
    }
    if (!gesture || event.pointerId !== gesture.pointerId) return
    const dx = event.clientX - gesture.x
    const dy = event.clientY - gesture.y
    if (gesture.type === "resize") {
      event.preventDefault()
      const next = resizeCard(
        { x: gesture.originX, y: gesture.originY, w: gesture.originW, h: gesture.originH },
        gesture.corner,
        dx,
        dy,
        zoom,
      )
      const id = gesture.card.dataset.id
      positions[id].x = next.x
      positions[id].y = next.y
      positions[id].w = next.w
      place(gesture.card, positions[id])
      if (gesture.corner === "nw" || gesture.corner === "ne") {
        const actualH = gesture.card.offsetHeight
        positions[id].y = gesture.originY + gesture.originH - actualH
        gesture.card.style.top = `${positions[id].y}px`
      }
      return
    }
    if ((gesture.type === "arm-drag" || gesture.type === "arm-pan") && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
    if (gesture.type === "arm-drag") {
      gesture.type = "drag"
      clearGroups()
      const id = gesture.card.dataset.id
      pullOut(id)
      const top = Object.values(positions).reduce((max, pos) => Math.max(max, pos.z), 1) + 1
      positions[id].z = top
      positions[id].r = 0
      gesture.card.classList.add("is-lifted")
      try {
        gesture.card.setPointerCapture(event.pointerId)
      } catch {
        /* the pointer can already be gone */
      }
      place(gesture.card, positions[id])
    } else if (gesture.type === "arm-pan") {
      gesture.type = "pan"
      viewport.classList.add("is-panning")
      try {
        viewport.setPointerCapture(event.pointerId)
      } catch {
        /* the pointer can already be gone */
      }
    }
    if (gesture.type === "drag") {
      event.preventDefault()
      const id = gesture.card.dataset.id
      positions[id].x = gesture.originX + dx / zoom
      positions[id].y = gesture.originY + dy / zoom
      place(gesture.card, positions[id])
    } else if (gesture.type === "pan") {
      event.preventDefault()
      panX = gesture.panX + dx
      panY = gesture.panY + dy
      applyView()
    }
  }

  function endGesture(event) {
    pointers.delete(event.pointerId)
    if (gesture && gesture.type === "pinch") {
      if (pointers.size < 2) {
        gesture = null
        saveSoon()
      }
      return
    }
    if (!gesture || event.pointerId !== gesture.pointerId) return
    const finished = gesture
    gesture = null
    viewport.classList.remove("is-panning")
    if (finished.type === "resize") {
      finished.card.classList.remove("is-resizing")
      suppressClick = true
      persist()
      return
    }
    if (finished.type === "drag") {
      finished.card.classList.remove("is-lifted")
      suppressClick = true
      persist()
      return
    }
    if (finished.type === "pan") {
      suppressClick = true
      persist()
    }
  }

  listen(world, "click", (event) => {
    const pileLabel = event.target.closest(".pile-label")
    if (pileLabel) {
      event.preventDefault()
      event.stopPropagation()
      togglePile(pileLabel.dataset.theme)
      return
    }
    const card = event.target.closest(".card")
    if (!card) return
    if (event.target.closest(".handle")) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (suppressClick) {
      suppressClick = false
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (controlZone(event)) return
    if (toggleFromCard(card.dataset.id)) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    event.preventDefault()
    event.stopPropagation()
    openPost(card.dataset.url)
  }, true)

  listen(world, "keydown", (event) => {
    const card = event.target.closest(".card")
    if (!card || event.key !== "Enter") return
    event.preventDefault()
    openPost(card.dataset.url)
  })

  listen(world, "dragstart", (event) => event.preventDefault())
  listen(viewport, "pointerdown", onPointerDown)
  listen(window, "pointermove", onPointerMove, { passive: false })
  listen(window, "pointerup", endGesture)
  listen(window, "pointercancel", endGesture)

  listen(viewport, "wheel", (event) => {
    event.preventDefault()
    if (event.ctrlKey || event.metaKey) {
      const factor = Math.exp(-event.deltaY * 0.01)
      zoomAt(event.clientX, event.clientY, factor)
      return
    }
    panX -= event.deltaX
    panY -= event.deltaY
    applyView()
    saveSoon()
  }, { passive: false })

  if (zoomIn) listen(zoomIn, "click", () => {
    const point = center()
    zoomAt(point.x, point.y, 1.15)
  })
  if (zoomOut) listen(zoomOut, "click", () => {
    const point = center()
    zoomAt(point.x, point.y, 1 / 1.15)
  })
  if (arrange) listen(arrange, "click", autoArrange)
  if (sortType) listen(sortType, "click", sortByMedia)
  if (stackTheme) listen(stackTheme, "click", stackByTheme)
  if (recenter) listen(recenter, "click", () => {
    recenterView()
    persist()
  })
  if (reset) listen(reset, "click", () => {
    try {
      localStorage.removeItem(STORE)
    } catch {
      /* ignore */
    }
    layoutFresh()
    persist()
  })
  listen(document, "pinfield-reset", () => {
    try {
      localStorage.removeItem(STORE)
    } catch {
      /* ignore */
    }
    layoutFresh()
    persist()
  })

  const stored = readStore()
  if (stored) layoutFromStore(stored)
  else layoutFresh()
  persist()
  const stopVideos = installMotion(world)
  return function unmountBoard() {
    stopVideos()
    window.clearTimeout(saveTimer)
    window.clearTimeout(moveTimer)
    for (const undo of unlisten) undo()
  }
}
