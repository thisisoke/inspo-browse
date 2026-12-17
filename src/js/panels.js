import { AuthError, api, putFile, setKey } from "./api.js"
import { createPasskey, hasPasskey, passkeysSupported, signInWithPasskey } from "./passkey.js"
import { transcribeBlob } from "./whisper.js"

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}

// ---- lock screen -------------------------------------------------------------
export function showLock(onUnlock, message = "") {
  document.querySelector(".lock")?.remove()
  const wrap = el("div", "lock")
  const card = el("div", "lock-card")
  wrap.appendChild(card)
  document.body.appendChild(wrap)

  const finish = () => {
    wrap.remove()
    onUnlock()
  }

  function offerPasskey() {
    card.replaceChildren(el("h2", "", "Skip the key next time?"))
    card.append(el("p", "lock-note", "Create a passkey and this device unlocks with Face ID or Touch ID."))
    const create = el("button", "", "Create passkey")
    const skip = el("button", "lock-quiet", "Not now")
    const note = el("p", "lock-note")
    create.type = skip.type = "button"
    create.addEventListener("click", async () => {
      create.disabled = true
      try {
        await createPasskey(navigator.platform || "device")
        finish()
      } catch (error) {
        note.textContent = error.name === "NotAllowedError" ? "Cancelled. You can try again." : error.message
        create.disabled = false
      }
    })
    skip.addEventListener("click", finish)
    card.append(create, skip, note)
  }

  function keyForm(note) {
    const form = el("form", "lock-form")
    const input = document.createElement("input")
    input.type = "password"
    input.placeholder = "Owner key"
    input.autocomplete = "current-password"
    const go = el("button", "", "Open board")
    go.type = "submit"
    form.append(input, go)
    form.addEventListener("submit", async (event) => {
      event.preventDefault()
      if (!input.value.trim()) return
      setKey(input.value)
      try {
        await api.ping()
      } catch {
        note.textContent = "That key didn't work."
        input.select()
        return
      }
      if (passkeysSupported()) offerPasskey()
      else finish()
    })
    return { form, input }
  }

  async function render() {
    const registered = passkeysSupported() && (await hasPasskey())
    card.replaceChildren(el("h2", "", "Inspo"))
    const note = el("p", "lock-note", message || (registered ? "Unlock with your passkey." : "Enter your owner key to get in."))
    card.appendChild(note)
    const { form, input } = keyForm(note)
    if (registered) {
      const unlock = el("button", "", "Unlock with passkey")
      unlock.type = "button"
      const more = el("button", "lock-quiet", "Use owner key instead")
      more.type = "button"
      form.hidden = true
      unlock.addEventListener("click", async () => {
        unlock.disabled = true
        try {
          await signInWithPasskey()
          finish()
        } catch (error) {
          note.textContent = error.name === "NotAllowedError" ? "Cancelled. Try again, or use the owner key." : error.message
          unlock.disabled = false
        }
      })
      more.addEventListener("click", () => {
        form.hidden = false
        more.hidden = true
        input.focus()
      })
      card.append(unlock, more, form)
      unlock.focus()
    } else {
      card.appendChild(form)
      input.focus()
    }
  }
  render()
}

// ---- search ------------------------------------------------------------------
export function mountSearch(onQuery) {
  const input = document.querySelector("#search-input")
  const count = document.querySelector("#search-count")
  let timer = 0
  input.addEventListener("input", () => {
    window.clearTimeout(timer)
    timer = window.setTimeout(() => onQuery(input.value.trim().toLowerCase()), 120)
  })
  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      input.value = ""
      onQuery("")
      input.blur()
    }
  })
  document.addEventListener("keydown", (event) => {
    if (event.key === "/" && document.activeElement === document.body) {
      event.preventDefault()
      input.focus()
    }
  })
  return (matches, total) => {
    count.textContent = input.value.trim() ? `${matches} of ${total}` : ""
  }
}

// ---- add panel ---------------------------------------------------------------
function mediaInfo(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file)
    const done = (info) => {
      URL.revokeObjectURL(url)
      resolve(info)
    }
    if (file.type.startsWith("image/")) {
      const img = new Image()
      img.onload = () => done({ width: img.naturalWidth, height: img.naturalHeight })
      img.onerror = () => done({})
      img.src = url
    } else if (file.type.startsWith("video/")) {
      const video = document.createElement("video")
      video.preload = "metadata"
      video.onloadedmetadata = () => done({ width: video.videoWidth, height: video.videoHeight, duration_s: video.duration })
      video.onerror = () => done({})
      video.src = url
    } else done({})
  })
}

async function audioInfo(file, bins = 120) {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)()
    const buffer = await ctx.decodeAudioData(await file.arrayBuffer())
    ctx.close()
    const data = buffer.getChannelData(0)
    const size = Math.max(1, Math.floor(data.length / bins))
    const peaks = []
    for (let i = 0; i < bins; i += 1) {
      let max = 0
      for (let j = i * size; j < Math.min(data.length, (i + 1) * size); j += Math.max(1, Math.floor(size / 40))) {
        max = Math.max(max, Math.abs(data[j]))
      }
      peaks.push(max)
    }
    const top = Math.max(...peaks, 0.001)
    return { duration_s: buffer.duration, peaks: peaks.map((p) => Math.round((p / top) * 100) / 100) }
  } catch {
    return {}
  }
}

export function mountAdd({ onAdded, onAuthLost }) {
  const button = document.querySelector("#add")
  const panel = el("div", "addpanel")
  panel.hidden = true
  panel.setAttribute("role", "dialog")
  panel.setAttribute("aria-label", "Add to board")

  const form = el("form", "add-link")
  const url = document.createElement("input")
  url.type = "url"
  url.placeholder = "Paste a link (Pinterest, Instagram, Threads, X, any page)"
  url.setAttribute("aria-label", "Link")
  const save = el("button", "", "Save")
  save.type = "submit"
  form.append(url, save)

  const drop = el("label", "add-drop")
  drop.append(el("strong", "", "Drop images, video or audio"), el("span", "", "or tap to choose files"))
  const files = document.createElement("input")
  files.type = "file"
  files.multiple = true
  files.accept = "image/*,video/*,audio/*"
  drop.appendChild(files)

  const log = el("ul", "add-log")
  log.setAttribute("aria-live", "polite")
  panel.append(form, drop, log)
  document.body.appendChild(panel)

  const note = (text, state = "") => {
    const li = el("li", state, text)
    log.prepend(li)
    return li
  }
  const guard = async (work, line) => {
    try {
      return await work()
    } catch (error) {
      if (error instanceof AuthError) onAuthLost()
      line.textContent = `${line.textContent.split(" — ")[0]} — ${error.message}`
      line.className = "bad"
      return null
    }
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault()
    const value = url.value.trim()
    if (!value) return
    const line = note(`Saving ${value}`)
    save.disabled = true
    const result = await guard(() => api.saveLink(value), line)
    save.disabled = false
    if (result) {
      line.textContent = result.note ? `Saved (link only) — ${result.note}` : "Saved"
      line.className = "ok"
      url.value = ""
      onAdded()
    }
  })

  async function uploadOne(file) {
    const kind = file.type.startsWith("audio/") ? "audio" : "media"
    const line = note(`${file.name}`)
    await guard(async () => {
      line.textContent = `${file.name} — preparing`
      const info = kind === "audio" ? await audioInfo(file) : await mediaInfo(file)
      const slot = await api.signUpload(file.name, kind)
      line.textContent = `${file.name} — uploading`
      await putFile(slot.signedUrl, file)
      const { item } = await api.commitUpload({ path: slot.path, filename: file.name, mime: file.type, bytes: file.size, kind, ...info })
      line.textContent = `${file.name} — saved`
      line.className = "ok"
      onAdded()
      if (kind === "audio" || file.type.startsWith("video/")) {
        if (file.size > 400 * 1024 * 1024) {
          line.textContent = `${file.name} — saved (too large to transcribe in the browser)`
          return
        }
        try {
          const transcript = await transcribeBlob(file, (status) => {
            line.textContent = `${file.name} — ${status}`
          })
          await api.saveTranscript(item.id, transcript)
          line.textContent = `${file.name} — transcribed`
        } catch (error) {
          line.textContent = `${file.name} — saved, but transcription failed: ${error.message}`
          line.className = "bad"
        }
        onAdded()
      }
    }, line)
  }

  async function takeFiles(list) {
    for (const file of list) {
      if (/^(image|video|audio)\//.test(file.type)) await uploadOne(file)
      else note(`${file.name} — only images, video and audio`, "bad")
    }
  }
  files.addEventListener("change", () => {
    takeFiles([...files.files])
    files.value = ""
  })
  for (const type of ["dragenter", "dragover"]) {
    window.addEventListener(type, (event) => {
      if (!event.dataTransfer?.types?.includes("Files")) return
      event.preventDefault()
      panel.hidden = false
      button.classList.add("is-on")
      drop.classList.add("is-over")
    })
  }
  window.addEventListener("dragleave", (event) => {
    if (!event.relatedTarget) drop.classList.remove("is-over")
  })
  window.addEventListener("drop", (event) => {
    if (!event.dataTransfer?.files?.length) return
    event.preventDefault()
    drop.classList.remove("is-over")
    takeFiles([...event.dataTransfer.files])
  })

  const toggle = (open) => {
    panel.hidden = !open
    button.classList.toggle("is-on", open)
    if (open) url.focus()
  }
  button.addEventListener("click", () => toggle(panel.hidden))
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !panel.hidden) toggle(false)
  })
  // Share-sheet / bookmarklet entry: ?add=<url>
  const preset = new URLSearchParams(location.search).get("add")
  if (preset) {
    url.value = preset
    toggle(true)
    history.replaceState(null, "", location.pathname)
  }
}
