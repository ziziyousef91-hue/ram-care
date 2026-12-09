import test from "node:test";
import assert from "node:assert/strict";
import { decryptBackup, encryptBackup, isEncryptedBackup } from "../backup-crypto.js";

const password = "Synthetic-Backup-Passphrase-2026!";

test("encrypted backup round-trips without exposing plaintext collections", async () => {
  const original = { patients: [{ id: "synthetic-1", name: "Synthetic Patient", history: "test only" }] };
  const encrypted = await encryptBackup(original, password);
  assert.equal(isEncryptedBackup(encrypted), true);
  assert.equal(encrypted.cipher, "AES-256-GCM");
  assert.equal(encrypted.kdf, "PBKDF2-SHA-256");
  assert.equal(JSON.stringify(encrypted).includes("Synthetic Patient"), false);
  assert.deepEqual(await decryptBackup(encrypted, password), original);
});

test("encrypted backups reject incorrect passwords and tampered ciphertext", async () => {
  const encrypted = await encryptBackup({ patients: [] }, password);
  await assert.rejects(() => decryptBackup(encrypted, "Wrong-Password-123!"));
  const tampered = { ...encrypted, ciphertext: encrypted.ciphertext.slice(0, -4) + "AAAA" };
  await assert.rejects(() => decryptBackup(tampered, password));
});

test("encrypted backups reject malformed envelopes and weak new passwords", async () => {
  await assert.rejects(() => encryptBackup({ patients: [] }, "short"));
  await assert.rejects(() => decryptBackup({ format: "ram-clinics-encrypted-backup", version: 99 }, password));
  await assert.rejects(() => decryptBackup({ format: "ram-clinics-encrypted-backup", version: 1,
    cipher: "AES-256-GCM", kdf: "PBKDF2-SHA-256", iterations: 310000,
    createdAt: "2026-12-09T00:00:00.000Z", salt: "AA==", iv: "AA==", ciphertext: "AA==" }, password));
});
