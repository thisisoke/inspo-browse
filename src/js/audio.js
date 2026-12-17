import { api } from "./api.js"
import { transcribeBlob } from "./whisper.js"

const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}

// Audio card body: waveform + play, then a transcript you can click to seek.
// Lines can be starred to pull them out as ideas.
export function renderAudio(item) {
  const audio = item.audio
  const root = el("div", "audio")
  root.dataset.interactive = ""

  if (item.title) root.appendChild(el("p", "audio-title", item.title))

  const player = document.createElement("audio")
  player.preload = "metadata"
  player.src = audio.url
  const play = el("button", "audio-play")
  play.type = "button"
  play.setAttribute("aria-label", "Play")
  play.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path class="p" d="M5 3.2v9.6L13 8 5 3.2Z"/><path class="s" d="M4.5 3.5h2.7v9H4.5zM8.8 3.5h2.7v9H8.8z"/></svg>'

  const wave = el("div", "audio-wave")
  const raw = Array.isArray(audio.peaks) && audio.peaks.length ? audio.peaks : new Array(48).fill(0.3)
  const BARS = 48
  const peaks = Array.from({ length: BARS }, (_, i) => {
    const from = Math.floor((i / BARS) * raw.length)
    const to = Math.max(from + 1, Math.floor(((i + 1) / BARS) * raw.length))
    return Math.max(...raw.slice(from, to))
  })
  const bars = peaks.map((p) => {
    const bar = el("i")
    bar.style.height = `${Math.max(8, Math.round(p * 100))}%`
    wave.appendChild(bar)
    return bar
  })
  const clock = el("span", "audio-clock", fmt(audio.duration_s || 0))
  const row = el("div", "audio-row")
  row.append(play, wave, clock)
  root.append(row, player)

  const duration = () => (Number.isFinite(player.duration) && player.duration > 0 ? player.duration : audio.duration_s || 0)
  player.addEventListener("play", () => root.classList.add("is-playing"))
  player.addEventListener("pause", () => root.classList.remove("is-playing"))
  play.addEventListener("click", () => (player.paused ? player.play() : player.pause()))
  wave.addEventListener("click", (event) => {
    const rect = wave.getBoundingClientRect()
    player.currentTime = ((event.clientX - rect.left) / rect.width) * duration()
    player.play()
  })

  const segments = Array.isArray(audio.segments) ? audio.segments : []
  const notes = new Map((audio.notes || []).map((n) => [Math.round(n.at * 10), n]))
  const list = el("ol", "audio-lines")
  const lines = segments.map((seg) => {
    const li = el("li", "audio-line")
    const stamp = el("button", "audio-stamp", fmt(seg.start))
    stamp.type = "button"
    stamp.addEventListener("click", () => {
      player.currentTime = seg.start
      player.play()
    })
    const text = el("span", "audio-text", seg.text)
    const star = el("button", "audio-star", "★")
    star.type = "button"
    star.setAttribute("aria-label", "Keep as idea")
    const key = Math.round(seg.start * 10)
    li.classList.toggle("is-idea", notes.has(key))
    star.addEventListener("click", async () => {
      if (notes.has(key)) notes.delete(key)
      else notes.set(key, { at: seg.start, text: seg.text })
      li.classList.toggle("is-idea", notes.has(key))
      audio.notes = [...notes.values()].sort((a, b) => a.at - b.at)
      try {
        await api.saveNotes(item.id, audio.notes)
      } catch {
        /* the star stays for this visit */
      }
    })
    li.append(stamp, text, star)
    list.appendChild(li)
    return li
  })

  player.addEventListener("timeupdate", () => {
    const t = player.currentTime
    const total = duration() || 1
    const upto = Math.round((t / total) * bars.length)
    bars.forEach((bar, i) => bar.classList.toggle("is-done", i < upto))
    clock.textContent = `${fmt(t)} / ${fmt(total)}`
    let active = -1
    segments.forEach((seg, i) => {
      if (t >= seg.start) active = i
    })
    lines.forEach((li, i) => li.classList.toggle("is-now", i === active))
  })

  if (segments.length) root.appendChild(list)
  else {
    const status = audio.status
    const message =
      status === "transcribing" ? "Listening…"
      : status === "error" ? `Transcription failed: ${audio.error || "unknown error"}`
      : "No transcript yet."
    const note = el("p", "audio-status", message)
    root.appendChild(note)
    if (status !== "transcribing") {
      const retry = el("button", "audio-retry", "Transcribe")
      retry.type = "button"
      retry.addEventListener("click", async () => {
        retry.disabled = true
        try {
          note.textContent = "Fetching audio"
          const blob = await (await fetch(audio.url)).blob()
          const transcript = await transcribeBlob(blob, (text) => {
            note.textContent = `Transcribing: ${text}`
          })
          await api.saveTranscript(item.id, transcript)
          document.dispatchEvent(new CustomEvent("inspo-refresh"))
        } catch (error) {
          note.textContent = `Transcription failed: ${error.message}`
          retry.disabled = false
        }
      })
      root.appendChild(retry)
    }
  }
  return root
}
