const FORMAT = "ram-clinics-encrypted-backup";
const VERSION = 1;
const ITERATIONS = 310000;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function toBase64(bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 100_000_000
      || !/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) {
    throw new TypeError("Invalid encrypted backup encoding.");
  }
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function getCrypto(provider) {
  if (!provider?.subtle || typeof provider.getRandomValues !== "function") {
    throw new Error("Secure encryption is not available in this browser context.");
  }
  return provider;
}

async function deriveKey(password, salt, usage, provider) {
  const material = await provider.subtle.importKey(
    "raw", encoder.encode(password), "PBKDF2", false, ["deriveKey"]
  );
  return provider.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: ITERATIONS, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    [usage]
  );
}

export function isEncryptedBackup(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value)
    && value.format === FORMAT);
}

export async function encryptBackup(backup, password, cryptoProvider = globalThis.crypto) {
  if (!backup || typeof backup !== "object" || Array.isArray(backup)) {
    throw new TypeError("Backup must be a JSON object.");
  }
  if (typeof password !== "string" || password.length < 12) {
    throw new TypeError("Backup password must contain at least 12 characters.");
  }
  const provider = getCrypto(cryptoProvider);
  const salt = provider.getRandomValues(new Uint8Array(16));
  const iv = provider.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, "encrypt", provider);
  const plaintext = encoder.encode(JSON.stringify(backup));
  const ciphertext = await provider.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext);
  return {
    format: FORMAT,
    version: VERSION,
    cipher: "AES-256-GCM",
    kdf: "PBKDF2-SHA-256",
    iterations: ITERATIONS,
    salt: toBase64(salt),
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(ciphertext)),
    createdAt: new Date().toISOString()
  };
}

export async function decryptBackup(envelope, password, cryptoProvider = globalThis.crypto) {
  if (!isEncryptedBackup(envelope) || envelope.version !== VERSION
      || envelope.cipher !== "AES-256-GCM" || envelope.kdf !== "PBKDF2-SHA-256"
      || envelope.iterations !== ITERATIONS
      || typeof envelope.createdAt !== "string"
      || !Number.isFinite(Date.parse(envelope.createdAt))) {
    throw new TypeError("Unsupported or malformed encrypted backup.");
  }
  if (typeof password !== "string" || password.length === 0) {
    throw new TypeError("Backup password is required.");
  }
  const provider = getCrypto(cryptoProvider);
  const salt = fromBase64(envelope.salt);
  const iv = fromBase64(envelope.iv);
  const ciphertext = fromBase64(envelope.ciphertext);
  if (salt.length !== 16 || iv.length !== 12 || ciphertext.length < 16) {
    throw new TypeError("Malformed encrypted backup.");
  }
  const key = await deriveKey(password, salt, "decrypt", provider);
  const plaintext = await provider.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  const parsed = JSON.parse(decoder.decode(plaintext));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new TypeError("Decrypted backup must be a JSON object.");
  }
  return parsed;
}
