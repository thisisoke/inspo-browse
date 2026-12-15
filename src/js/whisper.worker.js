// Runs Whisper in the browser (WebAssembly), off the main thread. No account or API key.
// The model is downloaded from Hugging Face on first use and cached by the browser.
import { pipeline } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3/+esm"

const MODEL = "Xenova/whisper-base"
let recognizer = null

self.onmessage = async ({ data }) => {
  try {
    if (!recognizer) {
      recognizer = await pipeline("automatic-speech-recognition", MODEL, {
        progress_callback: (p) => self.postMessage({ type: "progress", progress: p }),
      })
    }
    self.postMessage({ type: "listening" })
    const out = await recognizer(data.audio, {
      return_timestamps: true,
      chunk_length_s: 30,
      stride_length_s: 5,
    })
    self.postMessage({ type: "done", out })
  } catch (error) {
    self.postMessage({ type: "error", message: String(error?.message || error) })
  }
}
