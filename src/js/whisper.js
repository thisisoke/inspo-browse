// Free, in-browser transcription for audio and video files (Whisper via Transformers.js).
const MAX_SECONDS = 90 * 60

async function decodeMono16k(blob) {
  const Ctx = window.AudioContext || window.webkitAudioContext
  const ctx = new Ctx({ sampleRate: 16000 })
  let buffer
  try {
    buffer = await ctx.decodeAudioData(await blob.arrayBuffer())
  } catch {
    throw new Error("This browser can't read the audio in that file")
  } finally {
    ctx.close()
  }
  if (buffer.duration > MAX_SECONDS) throw new Error("Over 90 minutes, which is too long to transcribe in the browser")
  const mono = new Float32Array(buffer.length)
  for (let c = 0; c < buffer.numberOfChannels; c += 1) {
    const channel = buffer.getChannelData(c)
    for (let i = 0; i < mono.length; i += 1) mono[i] += channel[i] / buffer.numberOfChannels
  }
  return { audio: mono, duration: buffer.duration }
}

// onStatus receives short human-readable progress strings.
export async function transcribeBlob(blob, onStatus = () => {}) {
  onStatus("reading audio")
  const { audio, duration } = await decodeMono16k(blob)
  const worker = new Worker(new URL("./whisper.worker.js", import.meta.url), { type: "module" })
  try {
    const out = await new Promise((resolve, reject) => {
      worker.onerror = () => reject(new Error("Could not start the transcriber"))
      worker.onmessage = ({ data }) => {
        if (data.type === "progress") {
          const p = data.progress
          if (p.status === "progress" && Number.isFinite(p.progress)) onStatus(`downloading model ${Math.round(p.progress)}%`)
        } else if (data.type === "listening") onStatus("listening")
        else if (data.type === "done") resolve(data.out)
        else if (data.type === "error") reject(new Error(data.message))
      }
      worker.postMessage({ audio }, [audio.buffer])
    })
    const segments = (out.chunks || [])
      .map((chunk) => ({
        start: chunk.timestamp?.[0] ?? 0,
        end: chunk.timestamp?.[1] ?? duration,
        text: String(chunk.text || "").trim(),
      }))
      .filter((segment) => segment.text)
    return { text: String(out.text || "").trim(), segments, duration_s: duration, provider: "browser/whisper-base" }
  } finally {
    worker.terminate()
  }
}
