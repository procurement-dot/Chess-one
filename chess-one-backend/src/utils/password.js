const crypto = require("crypto");

const KEY_LENGTH = 64;
const SALT_BYTES = 16;

/**
 * Hash a plaintext password using scrypt with a random per-user salt.
 * @param {string} password
 * @returns {string} Format "<saltHex>:<derivedKeyHex>"
 */
function hashPassword(password) {
  const salt = crypto.randomBytes(SALT_BYTES).toString("hex");
  const derivedKey = crypto.scryptSync(String(password), salt, KEY_LENGTH).toString("hex");
  return `${salt}:${derivedKey}`;
}

/**
 * Constant-time verification of a plaintext password against a stored scrypt hash.
 * @param {string} password
 * @param {string|null|undefined} storedHash
 * @returns {boolean}
 */
function verifyPassword(password, storedHash) {
  if (!password || !storedHash || typeof storedHash !== "string") {
    return false;
  }
  const parts = storedHash.split(":");
  if (parts.length !== 2) {
    return false;
  }
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) {
    return false;
  }

  try {
    const keyBuf = Buffer.from(keyHex, "hex");
    const derivedBuf = crypto.scryptSync(String(password), salt, keyBuf.length);
    if (keyBuf.length !== derivedBuf.length) {
      return false;
    }
    return crypto.timingSafeEqual(keyBuf, derivedBuf);
  } catch {
    return false;
  }
}

module.exports = {
  hashPassword,
  verifyPassword,
};
