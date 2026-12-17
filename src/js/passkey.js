// Passkey (WebAuthn) sign-in. The server stores only the public half; the private half stays in
// your device's keychain (iCloud Keychain, Google Password Manager, ...) behind Face ID / Touch ID.
import { API_BASE } from "./config.js"
import { getKey, setKey } from "./api.js"

const b64u = {
  enc(buffer) {
    const bytes = new Uint8Array(buffer)
    let text = ""
    for (const byte of bytes) text += String.fromCharCode(byte)
    return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
  },
  dec(value) {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4)
    return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0)).buffer
  },
}

async function post(path, body = {}, key = "") {
  const response = await fetch(`${API_BASE}/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(key ? { "x-inspo-key": key } : {}) },
    body: JSON.stringify(body),
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`)
  return data
}

export const passkeysSupported = () => Boolean(window.PublicKeyCredential && navigator.credentials)

export async function hasPasskey() {
  try {
    return (await post("auth/options")).registered === true
  } catch {
    return false
  }
}

const common = (cred) => ({
  id: cred.id,
  rawId: b64u.enc(cred.rawId),
  type: cred.type,
  clientExtensionResults: cred.getClientExtensionResults(),
  authenticatorAttachment: cred.authenticatorAttachment || undefined,
})

export async function signInWithPasskey() {
  const { registered, options, challengeId } = await post("auth/options")
  if (!registered) throw new Error("No passkey has been created yet")
  const cred = await navigator.credentials.get({
    publicKey: {
      ...options,
      challenge: b64u.dec(options.challenge),
      allowCredentials: (options.allowCredentials || []).map((c) => ({ ...c, id: b64u.dec(c.id) })),
    },
  })
  const r = cred.response
  const { token } = await post("auth/verify", {
    challengeId,
    response: {
      ...common(cred),
      response: {
        clientDataJSON: b64u.enc(r.clientDataJSON),
        authenticatorData: b64u.enc(r.authenticatorData),
        signature: b64u.enc(r.signature),
        userHandle: r.userHandle ? b64u.enc(r.userHandle) : undefined,
      },
    },
  })
  setKey(token)
}

// Needs to be signed in already (with the owner key the first time).
export async function createPasskey(label = "") {
  const key = getKey()
  const { options, challengeId } = await post("auth/register/options", {}, key)
  const cred = await navigator.credentials.create({
    publicKey: {
      ...options,
      challenge: b64u.dec(options.challenge),
      user: { ...options.user, id: b64u.dec(options.user.id) },
      excludeCredentials: (options.excludeCredentials || []).map((c) => ({ ...c, id: b64u.dec(c.id) })),
    },
  })
  const r = cred.response
  const out = await post(
    "auth/register/verify",
    {
      challengeId,
      label,
      response: {
        ...common(cred),
        response: {
          clientDataJSON: b64u.enc(r.clientDataJSON),
          attestationObject: b64u.enc(r.attestationObject),
          transports: r.getTransports ? r.getTransports() : [],
        },
      },
    },
    key,
  )
  setKey(out.token)
}
