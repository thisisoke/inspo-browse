import { rowPlan } from "./layout.js"
import { renderAudio } from "./audio.js"
import { accessLabel } from "./normalize.js"

function externalLinkReady(href) {
  return Boolean(href)
}

function pieceArticle(item) {
  const article = document.createElement("article")
  article.className = "card"
  article.dataset.id = item.id
  if (externalLinkReady(item.url)) article.dataset.url = item.url
  article.tabIndex = 0
  article.setAttribute("aria-label", accessLabel(item))
  if (item.lang && /^[a-z]{2}(?:-[a-z]{2})?$/i.test(item.lang)) article.lang = item.lang
  return article
}

function playableMedia(media) {
  return Boolean(media && media.motion && media.videoUrl)
}

function ratioOf(media) {
  if (media && media.width > 0 && media.height > 0) return `${media.width} / ${media.height}`
  return "4 / 5"
}

function markBroken(frame, el) {
  frame.classList.remove("is-loading")
  frame.classList.add("is-broken")
  el.removeAttribute("src")
  el.removeAttribute("srcset")
}

function watchStill(frame, img) {
  const ready = () => frame.classList.remove("is-loading")
  if (!img.getAttribute("src")) {
    markBroken(frame, img)
    return
  }
  if (img.complete && img.naturalWidth > 0) {
    ready()
    return
  }
  if (img.complete) {
    markBroken(frame, img)
    return
  }
  img.addEventListener("load", ready)
  img.addEventListener("error", () => markBroken(frame, img))
}

function frameStill(img) {
  const frame = document.createElement("div")
  frame.className = "media-frame is-loading"
  frame.appendChild(img)
  watchStill(frame, img)
  return frame
}

function frameVideo(video) {
  const frame = document.createElement("div")
  frame.className = "media-frame"
  frame.appendChild(video)
  video.addEventListener("error", () => markBroken(frame, video))
  return frame
}

function fillImage(img, media, eager) {
  img.alt = ""
  img.draggable = false
  img.decoding = "async"
  img.referrerPolicy = "no-referrer"
  if (media.srcset) {
    img.srcset = media.srcset
    img.sizes = "(max-width: 720px) 46vw, 320px"
  }
  img.loading = eager ? "eager" : "lazy"
  if (eager) img.fetchPriority = "high"
  if (media.src) img.src = media.src
}

function renderVideo(media, label) {
  const video = document.createElement("video")
  video.className = "motion"
  video.playsInline = true
  video.setAttribute("playsinline", "")
  video.preload = "none"
  video.referrerPolicy = "no-referrer"
  video.dataset.src = media.videoUrl
  video.dataset.motion = media.motion
  if (media.src) video.poster = media.src
  video.style.aspectRatio = ratioOf(media)
  video.setAttribute("aria-label", label)
  if (media.motion === "gif") {
    video.muted = true
    video.defaultMuted = true
    video.loop = true
    video.setAttribute("muted", "")
    video.setAttribute("loop", "")
  } else {
    video.controls = true
    video.preload = media.src ? "none" : "metadata"
    video.src = media.videoUrl
  }
  return video
}

function renderStill(media, eager) {
  const image = document.createElement("img")
  image.style.aspectRatio = ratioOf(media)
  fillImage(image, media, eager)
  return image
}

function renderSolo(item, eager) {
  const media = item.media[0]
  const frame = document.createElement("div")
  frame.className = "solo"
  if (playableMedia(media)) frame.appendChild(frameVideo(renderVideo(media, accessLabel(item))))
  else frame.appendChild(frameStill(renderStill(media, eager.count > 0 && eager.count--)))
  return frame
}

function renderCell(media, item, eager) {
  const cell = document.createElement("div")
  cell.className = "cell"
  if (playableMedia(media)) cell.appendChild(frameVideo(renderVideo(media, accessLabel(item))))
  else cell.appendChild(frameStill(renderStill(media, eager.count > 0 && eager.count--)))
  return cell
}

function renderGrid(item, eager) {
  const grid = document.createElement("div")
  grid.className = "cells"
  if (item.media.length === 3) {
    grid.classList.add("m3")
    for (const media of item.media) grid.appendChild(renderCell(media, item, eager))
    return grid
  }
  let cursor = 0
  for (const width of rowPlan(item.media.length)) {
    const row = document.createElement("div")
    row.className = `row n${width}`
    for (const media of item.media.slice(cursor, cursor + width)) row.appendChild(renderCell(media, item, eager))
    cursor += width
    grid.appendChild(row)
  }
  return grid
}

function authorLine(item) {
  if (item.author.handle) return `@${item.author.handle}`
  return item.author.name || ""
}

function renderText(item) {
  const block = document.createElement("div")
  block.className = "text"
  const paras = item.paragraphs.length ? item.paragraphs : item.text ? [[item.text]] : []
  for (const lines of paras) {
    const paragraph = document.createElement("p")
    paragraph.className = "copy"
    paragraph.textContent = lines.join("\n")
    block.appendChild(paragraph)
  }
  const who = authorLine(item)
  if (who) {
    const line = document.createElement("p")
    line.className = "who"
    line.textContent = who
    block.appendChild(line)
  }
  return block
}

function addLikeMark(card) {
  const mark = document.createElement("span")
  mark.className = "like"
  mark.setAttribute("aria-hidden", "true")
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg")
  svg.setAttribute("viewBox", "0 0 16 16")
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path")
  path.setAttribute("d", "M8 13.6 3.1 8.7a2.7 2.7 0 0 1 3.8-3.8L8 6.1l1.1-1.2a2.7 2.7 0 0 1 3.8 3.8L8 13.6Z")
  svg.appendChild(path)
  mark.appendChild(svg)
  card.appendChild(mark)
}

function addHandles(card) {
  card.classList.add("is-media")
  for (const corner of ["nw", "ne", "sw", "se"]) {
    const handle = document.createElement("span")
    handle.className = `handle ${corner}`
    handle.dataset.corner = corner
    handle.setAttribute("aria-hidden", "true")
    card.appendChild(handle)
  }
}

export function renderCard(item, eager) {
  const card = pieceArticle(item)
  if (item.audio) {
    card.classList.add("is-text", "is-audio")
    card.appendChild(renderAudio(item))
  } else if (item.media.length > 1) card.appendChild(renderGrid(item, eager))
  else if (item.media.length === 1) card.appendChild(renderSolo(item, eager))
  else {
    card.classList.add("is-text")
    card.appendChild(renderText(item))
  }
  if (item.media.length) addHandles(card)
  if (item.source === "like") {
    card.classList.add("is-like")
    addLikeMark(card)
  }
  return card
}

function startGif(video) {
  if (!video.getAttribute("src") && video.dataset.src) video.src = video.dataset.src
  video.muted = true
  video.defaultMuted = true
  video.loop = true
  const play = video.play()
  if (play) play.catch(() => {})
}

export function installMotion(root) {
  const gifs = [...root.querySelectorAll('video[data-motion="gif"]')]
  if (!gifs.length) return () => {}
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const video = entry.target
      const shown = entry.isIntersecting && entry.intersectionRatio >= 0.35
      if (shown) startGif(video)
      else video.pause()
    }
  }, { rootMargin: "200px 0px", threshold: [0, 0.35] })
  for (const video of gifs) observer.observe(video)
  return () => observer.disconnect()
}
