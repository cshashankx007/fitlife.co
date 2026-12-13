const { randomInt, timingSafeEqual } = require("node:crypto");

const GMAIL_PATTERN = /^[a-z0-9][a-z0-9.+-]{0,62}@gmail\.com$/i;
const PHONE_PATTERN = /^\+?[1-9]\d{6,14}$/;
const OTP_PATTERN = /^\d{6}$/;
const MIN_PASSWORD_LENGTH = 12;
const MAX_BCRYPT_BYTES = 72;

function normalizeGmail(value) {
  if (typeof value !== "string") {
    return null;
  }
  const gmail = value.trim().toLowerCase();
  return gmail.length <= 254 && GMAIL_PATTERN.test(gmail) ? gmail : null;
}

function validatePassword(password) {
  if (typeof password !== "string") {
    return "Enter a password.";
  }
  if ([...password].length < MIN_PASSWORD_LENGTH) {
    return `Use at least ${MIN_PASSWORD_LENGTH} characters for your password.`;
  }
  if (Buffer.byteLength(password, "utf8") > MAX_BCRYPT_BYTES) {
    return "Password must be no more than 72 UTF-8 bytes.";
  }
  return null;
}

function normalizePhone(value) {
  if (typeof value !== "string") {
    return null;
  }
  const phone = value.trim();
  return PHONE_PATTERN.test(phone) ? phone : null;
}

function generateOtp() {
  return String(randomInt(100000, 1000000));
}

function isOtp(value) {
  return typeof value === "string" && OTP_PATTERN.test(value);
}

function constantTimeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string") {
    return false;
  }
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length
    && timingSafeEqual(leftBuffer, rightBuffer);
}

module.exports = {
  constantTimeEqual,
  generateOtp,
  isOtp,
  normalizeGmail,
  normalizePhone,
  validatePassword,
};
