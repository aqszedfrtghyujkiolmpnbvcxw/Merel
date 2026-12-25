/**
 * Local privacy lock, not server-side authentication.
 *
 * Merel is a static site. There is no server that checks a Face ID assertion
 * or a PIN. The credential id and the PIN hash stay in this browser only.
 * This keeps a casual glance out of the chats. It does not protect the data
 * from someone who can use this browser profile, read local storage, or
 * change the page scripts.
 */

const STORE_KEY = "merel-lock-v1";
const PIN_ITERATIONS = 150000;

function bytesToBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(value) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function randomBytes(length) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

export function loadLock() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveLock(record) {
  localStorage.setItem(STORE_KEY, JSON.stringify(record));
}

export async function platformPasskeyAvailable() {
  if (!window.isSecureContext || !window.PublicKeyCredential || !navigator.credentials?.create) {
    return false;
  }
  try {
    if (typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === "function") {
      return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    }
  } catch {
    return false;
  }
  return false;
}

export async function registerPasskey() {
  // The challenge is generated on the device. Nothing is sent to a server to verify it.
  const credential = await navigator.credentials.create({
    publicKey: {
      challenge: randomBytes(32),
      rp: { name: "Merel", id: location.hostname },
      user: {
        id: randomBytes(16),
        name: "merel",
        displayName: "Merel",
      },
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
      ],
      authenticatorSelection: {
        authenticatorAttachment: "platform",
        residentKey: "preferred",
        userVerification: "required",
      },
      timeout: 60000,
      attestation: "none",
    },
  });
  if (!credential) throw new Error("geen passkey");
  saveLock({
    method: "passkey",
    credentialId: bytesToBase64Url(new Uint8Array(credential.rawId)),
  });
}

export async function unlockWithPasskey() {
  const record = loadLock();
  if (!record?.credentialId) throw new Error("geen passkey");
  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge: randomBytes(32),
      rpId: location.hostname,
      allowCredentials: [
        {
          type: "public-key",
          id: base64UrlToBytes(record.credentialId),
        },
      ],
      userVerification: "required",
      timeout: 60000,
    },
  });
  if (!assertion) throw new Error("geen bevestiging");
  const got = bytesToBase64Url(new Uint8Array(assertion.rawId));
  if (got !== record.credentialId) throw new Error("andere passkey");
  // A matching credential id only means this browser completed the local Face ID prompt.
  // Without a server, the signature itself is not checked here.
  return true;
}

async function hashPin(pin, saltBytes, iterations) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: saltBytes, iterations, hash: "SHA-256" },
    key,
    256,
  );
  return bytesToBase64Url(new Uint8Array(bits));
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function pinLooksValid(pin) {
  return /^\d{4,8}$/.test(pin);
}

export async function savePin(pin) {
  const salt = randomBytes(16);
  const hash = await hashPin(pin, salt, PIN_ITERATIONS);
  saveLock({
    method: "pin",
    pin: {
      salt: bytesToBase64Url(salt),
      hash,
      iterations: PIN_ITERATIONS,
    },
  });
}

export async function unlockWithPin(pin) {
  const record = loadLock();
  if (record?.method !== "pin" || !record.pin) return false;
  const hash = await hashPin(pin, base64UrlToBytes(record.pin.salt), record.pin.iterations || PIN_ITERATIONS);
  return safeEqual(hash, record.pin.hash);
}
