const crypto = require("node:crypto");
const bcrypt = require("bcryptjs");
const cors = require("cors");
const express = require("express");
const session = require("express-session");
const helmet = require("helmet");
const {
  constantTimeEqual,
  generateOtp,
  isOtp,
  normalizeGmail,
  normalizePhone,
  validatePassword,
} = require("./validation");

const SESSION_MAX_AGE_MS = 8 * 60 * 60 * 1000;
const RESET_GRANT_MAX_AGE_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const MAX_FITNESS_DATA_BYTES = 64 * 1024;
const MACRO_FIELDS = ["protein", "carbs", "fats", "fiber"];
const DUMMY_PASSWORD_HASH = bcrypt.hashSync(
  crypto.randomBytes(32).toString("hex"),
  10,
);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function asyncRoute(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

async function inTransaction(pool, operation) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await operation(connection);
    await connection.commit();
    return result;
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      error.rollbackError = rollbackError;
    }
    throw error;
  } finally {
    connection.release();
  }
}

function saveSession(req) {
  return new Promise((resolve, reject) => {
    req.session.save((error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
  });
}

function regenerateSession(req, values) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((error) => {
      if (error) {
        reject(error);
        return;
      }
      Object.assign(req.session, values);
      req.session.csrfToken = crypto.randomBytes(32).toString("hex");
      req.session.save((saveError) => {
        if (saveError) {
          reject(saveError);
        } else {
          resolve(req.session.csrfToken);
        }
      });
    });
  });
}

function destroySession(req) {
  return new Promise((resolve, reject) => {
    req.session.destroy((error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
  });
}

function clearSessionCookie(res, secureCookies) {
  res.clearCookie("fitlife.sid", {
    httpOnly: true,
    sameSite: "lax",
    secure: secureCookies,
    path: "/",
  });
}

function safeUser(row) {
  return {
    id: row.id,
    fullName: row.full_name,
    gmail: row.gmail,
    phone: row.phone,
    gmailVerified: Boolean(row.gmail_verified_at),
  };
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requireRecord(value, label) {
  if (!isRecord(value)) {
    throw new HttpError(400, `${label} must be an object.`);
  }
  return value;
}

function requireNumber(value, label, minimum, maximum, integer = false) {
  if (!Number.isFinite(value) || value < minimum || value > maximum
    || (integer && !Number.isInteger(value))) {
    throw new HttpError(400, `${label} is outside the allowed range.`);
  }
  return value;
}

function requireChoice(value, label, choices) {
  if (typeof value !== "string" || !choices.includes(value)) {
    throw new HttpError(400, `${label} is invalid.`);
  }
  return value;
}

function requireText(value, label, maximum = 500) {
  if (typeof value !== "string" || value.length === 0 || value.length > maximum) {
    throw new HttpError(400, `${label} is invalid.`);
  }
  return value;
}

function validateBodyInput(value) {
  const input = requireRecord(value, "Body-analysis input");
  return {
    age: requireNumber(input.age, "Age", 15, 100, true),
    sex: requireChoice(input.sex, "Sex", ["male", "female"]),
    height_cm: requireNumber(input.height_cm, "Height", 100, 250),
    weight_kg: requireNumber(input.weight_kg, "Weight", 30, 300),
    activity_level: requireChoice(input.activity_level, "Activity level", [
      "sedentary", "light", "moderate", "active", "very_active",
    ]),
  };
}

function validateGoalInput(value) {
  const input = requireRecord(value, "Fitness-goal input");
  return {
    current_physique: requireChoice(input.current_physique, "Current physique", [
      "lean", "average", "athletic", "muscular", "prefer_not_to_say",
    ]),
    target_physique: requireChoice(input.target_physique, "Target physique", [
      "lean", "athletic", "muscular", "general_fitness",
    ]),
    goal_focus: requireChoice(input.goal_focus, "Goal focus", [
      "auto", "fat_loss", "muscle_gain", "recomposition", "maintain",
    ]),
    age: requireNumber(input.age, "Age", 15, 100, true),
    sex: requireChoice(input.sex, "Sex", ["male", "female"]),
    height_cm: requireNumber(input.height_cm, "Height", 100, 250),
    weight_kg: requireNumber(input.weight_kg, "Weight", 30, 300),
    activity_level: requireChoice(input.activity_level, "Activity level", [
      "sedentary", "light", "moderate", "active", "very_active",
    ]),
  };
}

function validateFitnessData(value) {
  const data = requireRecord(value, "Fitness data");
  const allowedFields = ["bodyAnalysis", "goalTargets", "nutritionLog", "workoutDays"];
  if (Object.keys(data).some((key) => !allowedFields.includes(key))) {
    throw new HttpError(400, "Fitness data contains unsupported fields.");
  }

  let bodyAnalysis = null;
  if (data.bodyAnalysis != null) {
    const entry = requireRecord(data.bodyAnalysis, "Body analysis");
    const result = requireRecord(entry.result, "Body-analysis result");
    bodyAnalysis = {
      input: validateBodyInput(entry.input),
      result: {
        bmi: requireNumber(result.bmi, "BMI", 1, 200),
        bmi_category: requireText(result.bmi_category, "BMI category", 80),
        bmr_kcal: requireNumber(result.bmr_kcal, "BMR", 100, 10000),
        daily_calories_kcal: requireNumber(result.daily_calories_kcal, "Daily calories", 100, 15000),
        note: result.note === undefined
          ? "These estimates are for informational purposes, not medical advice."
          : requireText(result.note, "Body-analysis note"),
      },
    };
  }

  let goalTargets = null;
  if (data.goalTargets != null) {
    const entry = requireRecord(data.goalTargets, "Fitness goal");
    const result = requireRecord(entry.result, "Fitness-goal result");
    const targets = requireRecord(result.daily_targets, "Daily macro targets");
    goalTargets = {
      input: entry.input == null ? null : validateGoalInput(entry.input),
      result: {
        current_physique: requireText(result.current_physique, "Current physique", 80),
        target_physique: requireText(result.target_physique, "Target physique", 80),
        goal_focus_label: requireText(result.goal_focus_label, "Goal focus", 80),
        maintenance_calories_kcal: requireNumber(
          result.maintenance_calories_kcal, "Maintenance calories", 100, 15000,
        ),
        daily_calories_kcal: requireNumber(result.daily_calories_kcal, "Daily calories", 100, 15000),
        daily_targets: {
          protein_g: requireNumber(targets.protein_g, "Protein target", 1, 2000),
          carbs_g: requireNumber(targets.carbs_g, "Carbohydrate target", 1, 3000),
          fats_g: requireNumber(targets.fats_g, "Fat target", 1, 1000),
          fiber_g: requireNumber(targets.fiber_g, "Fiber target", 1, 500),
        },
        note: requireText(result.note, "Fitness-goal note"),
      },
    };
  }

  const nutritionLog = requireRecord(data.nutritionLog ?? {}, "Nutrition log");
  const nutritionDates = Object.keys(nutritionLog);
  if (nutritionDates.length > 1000) {
    throw new HttpError(400, "Nutrition log cannot contain more than 1000 daily entries.");
  }
  const normalizedNutritionLog = {};
  for (const [date, values] of Object.entries(nutritionLog)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new HttpError(400, "Nutrition log contains an invalid date.");
    }
    const [year, month, day] = date.split("-").map(Number);
    const parsedDate = new Date(Date.UTC(year, month - 1, day));
    if (parsedDate.toISOString().slice(0, 10) !== date) {
      throw new HttpError(400, "Nutrition log contains an invalid date.");
    }
    const entry = requireRecord(values, `Nutrition entry for ${date}`);
    normalizedNutritionLog[date] = Object.fromEntries(
      MACRO_FIELDS.map((field) => [
        field,
        requireNumber(entry[field], `${field} intake for ${date}`, 0, 1000),
      ]),
    );
  }

  const workoutDays = data.workoutDays ?? 3;
  if (![2, 3, 4, 5, 6].includes(workoutDays)) {
    throw new HttpError(400, "Workout days must be 2, 3, 4, 5, or 6.");
  }
  const normalized = {
    bodyAnalysis,
    goalTargets,
    nutritionLog: normalizedNutritionLog,
    workoutDays,
  };
  if (Buffer.byteLength(JSON.stringify(normalized), "utf8") > MAX_FITNESS_DATA_BYTES) {
    throw new HttpError(413, "Fitness data is too large to sync.");
  }
  return normalized;
}

function createAuthApp({
  pool,
  mailer,
  sessionStore,
  sessionSecret,
  frontendOrigin = "http://127.0.0.1:8000",
  secureCookies = false,
  logger = console,
}) {
  if (!pool || !mailer || !sessionStore || typeof sessionSecret !== "string") {
    throw new TypeError("Auth app requires a database pool, mailer, session store, and session secret.");
  }

  const app = express();
  app.disable("x-powered-by");
  if (secureCookies) {
    app.set("trust proxy", 1);
  }
  app.use(helmet());
  app.use(cors({
    origin: frontendOrigin,
    credentials: true,
    methods: ["GET", "POST"],
    allowedHeaders: ["Content-Type", "X-CSRF-Token"],
  }));
  app.use(express.json({ limit: "64kb" }));
  app.use((req, res, next) => {
    if (req.body === undefined) {
      req.body = {};
    }
    next();
  });
  app.use(session({
    name: "fitlife.sid",
    secret: sessionSecret,
    store: sessionStore,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: secureCookies,
      maxAge: SESSION_MAX_AGE_MS,
    },
  }));

  const router = express.Router();
  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  router.use((req, res, next) => {
    if (req.method !== "POST") {
      next();
      return;
    }
    if (req.get("Origin") !== frontendOrigin) {
      res.status(403).json({ error: "Request origin is not allowed." });
      return;
    }
    if (!constantTimeEqual(req.session.csrfToken, req.get("X-CSRF-Token"))) {
      res.status(403).json({ error: "Refresh the page and try again." });
      return;
    }
    next();
  });

  router.get("/csrf", (req, res) => {
    req.session.csrfToken ||= crypto.randomBytes(32).toString("hex");
    res.json({ csrfToken: req.session.csrfToken });
  });

  router.get("/health", asyncRoute(async (req, res) => {
    await pool.execute("SELECT 1");
    res.json({ status: "ok", service: "FITLIFE auth" });
  }));

  router.post("/register/request-otp", asyncRoute(async (req, res) => {
    const fullName = typeof req.body.fullName === "string"
      ? req.body.fullName.trim()
      : "";
    const gmail = normalizeGmail(req.body.gmail);
    const phone = normalizePhone(req.body.phone);
    const passwordError = validatePassword(req.body.password);

    if (!fullName || fullName.length > 120 || /[\u0000-\u001f]/.test(fullName)) {
      throw new HttpError(400, "Enter a valid full name (up to 120 characters).");
    }
    if (!gmail) {
      throw new HttpError(400, "Enter a valid Gmail address.");
    }
    if (!phone) {
      throw new HttpError(400, "Enter a phone number with 7 to 15 digits, optionally starting with +.");
    }
    if (passwordError) {
      throw new HttpError(400, passwordError);
    }

    const passwordHash = await bcrypt.hash(req.body.password, 12);
    const otp = generateOtp();
    const otpHash = await bcrypt.hash(otp, 10);
    await inTransaction(pool, async (connection) => {
      const [existingUsers] = await connection.execute(
        "SELECT id FROM clients WHERE gmail = ? LIMIT 1",
        [gmail],
      );
      if (existingUsers.length > 0) {
        throw new HttpError(409, "That Gmail address is already registered. Please log in instead.");
      }

      await connection.execute(
        "DELETE FROM email_otps WHERE gmail = ? AND purpose = 'registration' AND consumed_at IS NULL",
        [gmail],
      );
      await connection.execute(
        `INSERT INTO pending_registrations
           (gmail, full_name, phone, password_hash, expires_at)
         VALUES (?, ?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 15 MINUTE))
         ON DUPLICATE KEY UPDATE
           full_name = VALUES(full_name),
           phone = VALUES(phone),
           password_hash = VALUES(password_hash),
           expires_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 15 MINUTE)`,
        [gmail, fullName, phone, passwordHash],
      );
      await connection.execute(
        `INSERT INTO email_otps (gmail, purpose, otp_hash, expires_at)
         VALUES (?, 'registration', ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 5 MINUTE))`,
        [gmail, otpHash],
      );
    });

    try {
      await mailer.sendOtp(gmail, otp, "registration");
    } catch (error) {
      logger.error("FITLIFE registration email delivery failed", {
        code: error.code || "SMTP_ERROR",
      });
      throw new HttpError(503, "The verification email could not be sent. Please try again.");
    }
    res.status(202).json({
      message: "A 6-digit verification code was sent to your Gmail. It expires in 5 minutes.",
      gmail,
    });
  }));

  router.post("/register/verify-otp", asyncRoute(async (req, res) => {
    const gmail = normalizeGmail(req.body.gmail);
    if (!gmail || !isOtp(req.body.otp)) {
      throw new HttpError(400, "Enter the Gmail address and 6-digit verification code.");
    }

    const verification = await inTransaction(pool, async (connection) => {
      const [pendingRows] = await connection.execute(
        `SELECT gmail, full_name, phone, password_hash
         FROM pending_registrations
         WHERE gmail = ? AND expires_at > UTC_TIMESTAMP()
         LIMIT 1 FOR UPDATE`,
        [gmail],
      );
      const [otpRows] = await connection.execute(
        `SELECT id, otp_hash, failed_attempts
         FROM email_otps
         WHERE gmail = ? AND purpose = 'registration'
           AND consumed_at IS NULL AND expires_at > UTC_TIMESTAMP()
           AND failed_attempts < ?
         ORDER BY id DESC LIMIT 1 FOR UPDATE`,
        [gmail, OTP_MAX_ATTEMPTS],
      );
      if (pendingRows.length === 0 || otpRows.length === 0) {
        return { valid: false };
      }
      const codeMatches = await bcrypt.compare(req.body.otp, otpRows[0].otp_hash);
      if (!codeMatches) {
        await connection.execute(
          `UPDATE email_otps
           SET consumed_at = IF(failed_attempts + 1 >= ?, UTC_TIMESTAMP(), consumed_at),
               failed_attempts = failed_attempts + 1
           WHERE id = ?`,
          [OTP_MAX_ATTEMPTS, otpRows[0].id],
        );
        return { valid: false };
      }

      const pending = pendingRows[0];
      const [insertResult] = await connection.execute(
        `INSERT INTO clients (full_name, gmail, phone, password_hash, gmail_verified_at)
         VALUES (?, ?, ?, ?, UTC_TIMESTAMP())`,
        [pending.full_name, pending.gmail, pending.phone, pending.password_hash],
      );
      await connection.execute(
        "UPDATE email_otps SET consumed_at = UTC_TIMESTAMP() WHERE id = ?",
        [otpRows[0].id],
      );
      await connection.execute(
        "DELETE FROM pending_registrations WHERE gmail = ?",
        [gmail],
      );
      return {
        valid: true,
        user: {
          id: insertResult.insertId,
          full_name: pending.full_name,
          gmail: pending.gmail,
          phone: pending.phone,
          gmail_verified_at: new Date(),
          session_version: 0,
        },
      };
    }).catch((error) => {
      if (error.code === "ER_DUP_ENTRY") {
        throw new HttpError(409, "That Gmail address is already registered. Please log in instead.");
      }
      throw error;
    });

    if (!verification.valid) {
      throw new HttpError(400, "That code is invalid or expired. Request a new one and try again.");
    }
    const user = verification.user;
    const csrfToken = await regenerateSession(req, {
      userId: user.id,
      sessionVersion: user.session_version,
    });
    res.status(201).json({
      message: "Your email is verified and your account is ready.",
      user: safeUser(user),
      csrfToken,
    });
  }));

  router.post("/login", asyncRoute(async (req, res) => {
    const gmail = normalizeGmail(req.body.gmail);
    const password = req.body.password;
    if (!gmail || typeof password !== "string" || password.length === 0
      || Buffer.byteLength(password, "utf8") > 72) {
      throw new HttpError(400, "Enter a valid Gmail address and password.");
    }

    const [rows] = await pool.execute(
      `SELECT id, full_name, gmail, phone, password_hash, gmail_verified_at, session_version
       FROM clients WHERE gmail = ? LIMIT 1`,
      [gmail],
    );
    const user = rows[0];
    const passwordMatches = await bcrypt.compare(
      password,
      user ? user.password_hash : DUMMY_PASSWORD_HASH,
    );
    if (!user || !user.gmail_verified_at || !passwordMatches) {
      throw new HttpError(401, "The Gmail address or password is incorrect.");
    }

    const csrfToken = await regenerateSession(req, {
      userId: user.id,
      sessionVersion: Number(user.session_version),
    });
    res.json({ message: "You are signed in.", user: safeUser(user), csrfToken });
  }));

  router.post("/password/request-reset", asyncRoute(async (req, res) => {
    const gmail = normalizeGmail(req.body.gmail);
    if (!gmail) {
      throw new HttpError(400, "Enter a valid Gmail address.");
    }

    const [rows] = await pool.execute(
      "SELECT id FROM clients WHERE gmail = ? AND gmail_verified_at IS NOT NULL LIMIT 1",
      [gmail],
    );
    const genericMessage = "If that verified Gmail address has an account, a reset code has been sent.";
    if (rows.length === 0) {
      res.json({ message: genericMessage });
      return;
    }

    const otp = generateOtp();
    const otpHash = await bcrypt.hash(otp, 10);
    await inTransaction(pool, async (connection) => {
      await connection.execute(
        "DELETE FROM email_otps WHERE gmail = ? AND purpose = 'password_reset' AND consumed_at IS NULL",
        [gmail],
      );
      await connection.execute(
        `INSERT INTO email_otps (gmail, purpose, otp_hash, expires_at)
         VALUES (?, 'password_reset', ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 5 MINUTE))`,
        [gmail, otpHash],
      );
    });

    try {
      await mailer.sendOtp(gmail, otp, "password_reset");
    } catch (error) {
      logger.error("FITLIFE password reset email delivery failed", {
        code: error.code || "SMTP_ERROR",
      });
    }
    res.json({ message: genericMessage });
  }));

  router.post("/password/verify-otp", asyncRoute(async (req, res) => {
    const gmail = normalizeGmail(req.body.gmail);
    if (!gmail || !isOtp(req.body.otp)) {
      throw new HttpError(400, "Enter the Gmail address and 6-digit verification code.");
    }

    const verification = await inTransaction(pool, async (connection) => {
      const [otpRows] = await connection.execute(
        `SELECT id, otp_hash, failed_attempts
         FROM email_otps
         WHERE gmail = ? AND purpose = 'password_reset'
           AND consumed_at IS NULL AND expires_at > UTC_TIMESTAMP()
           AND failed_attempts < ?
         ORDER BY id DESC LIMIT 1 FOR UPDATE`,
        [gmail, OTP_MAX_ATTEMPTS],
      );
      if (otpRows.length === 0) {
        return { valid: false };
      }
      if (!(await bcrypt.compare(req.body.otp, otpRows[0].otp_hash))) {
        await connection.execute(
          `UPDATE email_otps
           SET consumed_at = IF(failed_attempts + 1 >= ?, UTC_TIMESTAMP(), consumed_at),
               failed_attempts = failed_attempts + 1
           WHERE id = ?`,
          [OTP_MAX_ATTEMPTS, otpRows[0].id],
        );
        return { valid: false };
      }
      await connection.execute(
        "UPDATE email_otps SET consumed_at = UTC_TIMESTAMP() WHERE id = ?",
        [otpRows[0].id],
      );
      return { valid: true, otpId: otpRows[0].id };
    });
    if (!verification.valid) {
      throw new HttpError(400, "That code is invalid or expired. Request a new one and try again.");
    }
    req.session.passwordResetGrant = {
      gmail,
      otpId: verification.otpId,
      expiresAt: Date.now() + RESET_GRANT_MAX_AGE_MS,
    };
    await saveSession(req);
    res.json({ message: "Code verified. You can now set a new password." });
  }));

  router.post("/password/reset", asyncRoute(async (req, res) => {
    const grant = req.session.passwordResetGrant;
    if (!grant || grant.expiresAt <= Date.now()) {
      throw new HttpError(401, "Verify a new password reset code before continuing.");
    }
    if (typeof req.body.confirmPassword !== "string"
      || req.body.password !== req.body.confirmPassword) {
      throw new HttpError(400, "The new password and confirmation do not match.");
    }
    const passwordError = validatePassword(req.body.password);
    if (passwordError) {
      throw new HttpError(400, passwordError);
    }

    const passwordHash = await bcrypt.hash(req.body.password, 12);
    const [result] = await pool.execute(
      `UPDATE clients
       SET password_hash = ?, session_version = session_version + 1,
           updated_at = UTC_TIMESTAMP()
       WHERE gmail = ? AND gmail_verified_at IS NOT NULL`,
      [passwordHash, grant.gmail],
    );
    if (result.affectedRows !== 1) {
      throw new HttpError(401, "Verify a new password reset code before continuing.");
    }

    await destroySession(req);
    clearSessionCookie(res, secureCookies);
    res.json({ message: "Your password was reset. Please log in with your new password." });
  }));

  router.post("/logout", asyncRoute(async (req, res) => {
    await destroySession(req);
    clearSessionCookie(res, secureCookies);
    res.json({ message: "You are signed out." });
  }));

  const requireUser = asyncRoute(async (req, res, next) => {
    if (!req.session.userId) {
      res.status(401).json({ error: "Sign in to view your account." });
      return;
    }
    const [rows] = await pool.execute(
      `SELECT id, full_name, gmail, phone, gmail_verified_at, session_version
       FROM clients WHERE id = ? LIMIT 1`,
      [req.session.userId],
    );
    const user = rows[0];
    if (!user || Number(user.session_version) !== Number(req.session.sessionVersion)) {
      await destroySession(req);
      clearSessionCookie(res, secureCookies);
      res.status(401).json({ error: "Your session has expired. Please log in again." });
      return;
    }
    req.authUser = user;
    next();
  });

  router.get("/profile/data", requireUser, asyncRoute(async (req, res) => {
    const [rows] = await pool.execute(
      "SELECT data FROM client_fitness_data WHERE client_id = ? LIMIT 1",
      [req.authUser.id],
    );
    if (rows.length === 0) {
      res.json({
        data: { bodyAnalysis: null, goalTargets: null, nutritionLog: {}, workoutDays: 3 },
        hasSavedData: false,
      });
      return;
    }
    const stored = typeof rows[0].data === "string" ? JSON.parse(rows[0].data) : rows[0].data;
    res.json({ data: validateFitnessData(stored), hasSavedData: true });
  }));

  router.post("/profile/data", requireUser, asyncRoute(async (req, res) => {
    const data = validateFitnessData(req.body.data);
    await pool.execute(
      `INSERT INTO client_fitness_data (client_id, data, updated_at)
       VALUES (?, ?, UTC_TIMESTAMP())
       ON DUPLICATE KEY UPDATE data = VALUES(data), updated_at = UTC_TIMESTAMP()`,
      [req.authUser.id, JSON.stringify(data)],
    );
    res.json({ message: "Fitness data synced to your account.", data });
  }));

  router.get("/session", requireUser, (req, res) => {
    res.json({ user: safeUser(req.authUser) });
  });

  app.use("/api/auth", router);
  app.use((error, req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    if (error instanceof HttpError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    if (error.type === "entity.too.large") {
      res.status(413).json({ error: "Request is too large." });
      return;
    }
    if (error instanceof SyntaxError && Object.hasOwn(error, "body")) {
      res.status(400).json({ error: "Request body must be valid JSON." });
      return;
    }
    logger.error("FITLIFE auth request failed", { code: error.code || "INTERNAL_ERROR" });
    res.status(500).json({ error: "The authentication service could not complete the request." });
  });

  return app;
}

module.exports = { createAuthApp };
