const assert = require("node:assert/strict");
const { test } = require("node:test");
const bcrypt = require("bcryptjs");
const session = require("express-session");
const { createAuthApp } = require("./auth-app");
const { loadConfig } = require("./config");
const {
  constantTimeEqual,
  generateOtp,
  isOtp,
  normalizeGmail,
  normalizePhone,
  validatePassword,
} = require("./validation");

const FRONTEND_ORIGIN = "http://127.0.0.1:8000";
const SESSION_SECRET = "test-only-session-secret-that-is-long-enough";

function createFakePool(initialClients = []) {
  const state = {
    clients: [...initialClients],
    pending: new Map(),
    otps: [],
    fitnessData: new Map(),
    nextClientId: initialClients.reduce((maximum, client) => Math.max(maximum, client.id), 0) + 1,
    nextOtpId: 1,
  };

  async function execute(query, parameters = []) {
    const sql = query.replace(/\s+/g, " ").trim().toLowerCase();
    if (sql.startsWith("select id, full_name, gmail, phone, password_hash")
      && sql.includes("from clients where gmail = ?")) {
      return [state.clients.filter((client) => client.gmail === parameters[0]), []];
    }
    if (sql.startsWith("select id, full_name, gmail, phone, gmail_verified_at, session_version")
      && sql.includes("from clients where id = ?")) {
      return [state.clients.filter((client) => client.id === parameters[0]), []];
    }
    if (sql.startsWith("select data from client_fitness_data where client_id = ?")) {
      const data = state.fitnessData.get(parameters[0]);
      return [data === undefined ? [] : [{ data }], []];
    }
    if (sql.startsWith("insert into client_fitness_data")) {
      state.fitnessData.set(parameters[0], JSON.parse(parameters[1]));
      return [{ affectedRows: 1 }, []];
    }
    if (sql.startsWith("select id from clients where gmail = ?")) {
      return [state.clients.filter((client) => client.gmail === parameters[0]), []];
    }
    if (sql.startsWith("update clients set password_hash = ?")) {
      const client = state.clients.find((item) => item.gmail === parameters[1]);
      if (!client) {
        return [{ affectedRows: 0 }, []];
      }
      client.password_hash = parameters[0];
      client.session_version += 1;
      return [{ affectedRows: 1 }, []];
    }
    if (sql.startsWith("delete from email_otps")) {
      state.otps = state.otps.filter((otp) => (
        otp.gmail !== parameters[0]
        || !sql.includes(`purpose = '${otp.purpose}'`)
        || otp.consumed
      ));
      return [{ affectedRows: 1 }, []];
    }
    if (sql.startsWith("insert into pending_registrations")) {
      const [gmail, fullName, phone, passwordHash] = parameters;
      state.pending.set(gmail, { gmail, full_name: fullName, phone, password_hash: passwordHash });
      return [{ affectedRows: 1 }, []];
    }
    if (sql.startsWith("insert into email_otps")) {
      const purpose = sql.includes("'registration'") ? "registration" : "password_reset";
      state.otps.push({
        id: state.nextOtpId++,
        gmail: parameters[0],
        purpose,
        otp_hash: parameters[1],
        failed_attempts: 0,
        consumed: false,
      });
      return [{ insertId: state.nextOtpId - 1 }, []];
    }
    if (sql.startsWith("select gmail, full_name, phone, password_hash from pending_registrations")) {
      const pending = state.pending.get(parameters[0]);
      return [pending ? [pending] : [], []];
    }
    if (sql.startsWith("select id, otp_hash, failed_attempts from email_otps")) {
      const purpose = sql.includes("purpose = 'registration'") ? "registration" : "password_reset";
      const otp = [...state.otps].reverse().find((item) => (
        item.gmail === parameters[0]
        && item.purpose === purpose
        && !item.consumed
        && item.failed_attempts < parameters[1]
      ));
      return [otp ? [otp] : [], []];
    }
    if (sql.startsWith("insert into clients")) {
      const [fullName, gmail, phone, passwordHash] = parameters;
      if (state.clients.some((client) => client.gmail === gmail)) {
        const duplicate = new Error("Duplicate Gmail.");
        duplicate.code = "ER_DUP_ENTRY";
        throw duplicate;
      }
      const client = {
        id: state.nextClientId++,
        full_name: fullName,
        gmail,
        phone,
        password_hash: passwordHash,
        gmail_verified_at: new Date(),
        session_version: 0,
      };
      state.clients.push(client);
      return [{ insertId: client.id }, []];
    }
    if (sql.startsWith("update email_otps set consumed_at = if(")) {
      const otp = state.otps.find((item) => item.id === parameters[1]);
      if (otp) {
        otp.failed_attempts += 1;
        if (otp.failed_attempts >= parameters[0]) {
          otp.consumed = true;
        }
      }
      return [{ affectedRows: otp ? 1 : 0 }, []];
    }
    if (sql.startsWith("update email_otps set consumed_at = utc_timestamp()")) {
      const otp = state.otps.find((item) => item.id === parameters[0]);
      if (otp) {
        otp.consumed = true;
      }
      return [{ affectedRows: otp ? 1 : 0 }, []];
    }
    if (sql.startsWith("delete from pending_registrations")) {
      state.pending.delete(parameters[0]);
      return [{ affectedRows: 1 }, []];
    }
    if (sql === "select 1") {
      return [[{ 1: 1 }], []];
    }
    throw new Error(`Unexpected SQL in auth test: ${sql}`);
  }

  const connection = {
    execute,
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
  };
  return {
    state,
    execute,
    async getConnection() {
      return connection;
    },
  };
}

async function startTestServer(context, pool, sentOtps = []) {
  const app = createAuthApp({
    pool,
    mailer: { async sendOtp(...args) { sentOtps.push(args); } },
    sessionStore: new session.MemoryStore(),
    sessionSecret: SESSION_SECRET,
    frontendOrigin: FRONTEND_ORIGIN,
  });
  const server = await new Promise((resolve) => {
    const listeningServer = app.listen(0, "127.0.0.1", () => resolve(listeningServer));
  });
  context.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}/api/auth`;
}

async function apiRequest(baseUrl, path, { method = "GET", cookie, csrfToken, body } = {}) {
  const headers = { Origin: FRONTEND_ORIGIN };
  if (cookie) {
    headers.Cookie = cookie;
  }
  if (csrfToken) {
    headers["X-CSRF-Token"] = csrfToken;
  }
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = response.headers.get("set-cookie");
  return {
    response,
    cookie: setCookie ? setCookie.split(";")[0] : cookie,
  };
}

async function createCsrfSession(baseUrl) {
  const { response, cookie } = await apiRequest(baseUrl, "/csrf");
  const { csrfToken } = await response.json();
  return { cookie, csrfToken };
}

test("normalizes Gmail and rejects other email domains", () => {
  assert.equal(normalizeGmail(" Person.Name+fitlife@Gmail.com "), "person.name+fitlife@gmail.com");
  assert.equal(normalizeGmail("person@example.com"), null);
  assert.equal(normalizeGmail("not-an-email"), null);
});

test("validates phone numbers and bcrypt-compatible passwords", () => {
  assert.equal(normalizePhone("+919876543210"), "+919876543210");
  assert.equal(normalizePhone("123"), null);
  assert.equal(validatePassword("long enough password"), null);
  assert.match(validatePassword("short"), /at least 12/);
  assert.match(validatePassword("é".repeat(37)), /72 UTF-8 bytes/);
});

test("generates six-digit OTPs and compares CSRF values safely", () => {
  for (let index = 0; index < 20; index += 1) {
    assert.equal(isOtp(generateOtp()), true);
  }
  assert.equal(isOtp("12345"), false);
  assert.equal(constantTimeEqual("csrf-token", "csrf-token"), true);
  assert.equal(constantTimeEqual("csrf-token", "different"), false);
  assert.equal(constantTimeEqual(undefined, "csrf-token"), false);
});

test("requires real environment secrets and enables secure cookies in production", () => {
  const environment = {
    AUTH_SESSION_SECRET: "a".repeat(48),
    DB_HOST: "127.0.0.1",
    DB_PORT: "3306",
    DB_NAME: "fitlife",
    DB_USER: "fitlife_app",
    DB_PASSWORD: "test-database-password",
    GMAIL_USER: "fitlife.test@gmail.com",
    GMAIL_APP_PASSWORD: "test-app-password",
    FRONTEND_ORIGIN: "https://fitlife.example.com",
    NODE_ENV: "production",
  };
  const productionConfig = loadConfig(environment);
  assert.equal(productionConfig.secureCookies, true);
  assert.equal(productionConfig.database.allowPublicKeyRetrieval, false);

  const localDevelopmentEnvironment = {
    ...environment,
    FRONTEND_ORIGIN: FRONTEND_ORIGIN,
    NODE_ENV: "development",
  };
  const localDevelopmentConfig = loadConfig(localDevelopmentEnvironment);
  assert.equal(localDevelopmentConfig.database.allowPublicKeyRetrieval, true);
  assert.equal(
    loadConfig({ ...localDevelopmentEnvironment, DB_HOST: "mysql.example.com" })
      .database.allowPublicKeyRetrieval,
    false,
  );
  assert.throws(
    () => loadConfig({ ...environment, AUTH_SESSION_SECRET: "replace-with-at-least-32-random-characters" }),
    /AUTH_SESSION_SECRET/,
  );
  assert.throws(
    () => loadConfig({ ...environment, FRONTEND_ORIGIN: "http://fitlife.example.com" }),
    /Production requires an https FRONTEND_ORIGIN/,
  );
});

test("normal login uses bcrypt and does not request or send an OTP", async (context) => {
  const password = "SecureFitlifePassword2026!";
  const user = {
    id: 21,
    full_name: "Test Client",
    gmail: "client@gmail.com",
    phone: "+919876543210",
    password_hash: await bcrypt.hash(password, 4),
    gmail_verified_at: new Date(),
    session_version: 0,
  };
  const sentOtps = [];
  const pool = {
    async execute(query, parameters) {
      if (query.includes("FROM clients WHERE gmail = ?")) {
        assert.deepEqual(parameters, [user.gmail]);
        return [[user], []];
      }
      if (query.includes("FROM clients WHERE id = ?")) {
        assert.deepEqual(parameters, [user.id]);
        return [[user], []];
      }
      throw new Error("Unexpected SQL query in login test.");
    },
  };
  const app = createAuthApp({
    pool,
    mailer: { async sendOtp(...args) { sentOtps.push(args); } },
    sessionStore: new session.MemoryStore(),
    sessionSecret: SESSION_SECRET,
    frontendOrigin: FRONTEND_ORIGIN,
  });
  const server = await new Promise((resolve) => {
    const listeningServer = app.listen(0, "127.0.0.1", () => resolve(listeningServer));
  });
  context.after(() => new Promise((resolve) => server.close(resolve)));
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/auth`;

  const csrfResponse = await fetch(`${baseUrl}/csrf`, {
    headers: { Origin: FRONTEND_ORIGIN },
  });
  assert.equal(csrfResponse.status, 200);
  const { csrfToken } = await csrfResponse.json();
  const initialCookie = csrfResponse.headers.get("set-cookie").split(";")[0];

  const rejectedWithoutCsrf = await fetch(`${baseUrl}/login`, {
    method: "POST",
    headers: {
      Origin: FRONTEND_ORIGIN,
      Cookie: initialCookie,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ gmail: user.gmail, password }),
  });
  assert.equal(rejectedWithoutCsrf.status, 403);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const failedLogin = await fetch(`${baseUrl}/login`, {
      method: "POST",
      headers: {
        Origin: FRONTEND_ORIGIN,
        Cookie: initialCookie,
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({ gmail: user.gmail, password: "incorrect-password" }),
    });
    assert.equal(failedLogin.status, 401);
  }

  const loginResponse = await fetch(`${baseUrl}/login`, {
    method: "POST",
    headers: {
      Origin: FRONTEND_ORIGIN,
      Cookie: initialCookie,
      "Content-Type": "application/json",
      "X-CSRF-Token": csrfToken,
    },
    body: JSON.stringify({ gmail: user.gmail, password }),
  });
  assert.equal(loginResponse.status, 200);
  const loginResult = await loginResponse.json();
  assert.equal(loginResult.user.gmail, user.gmail);
  assert.equal(typeof loginResult.csrfToken, "string");
  assert.equal(sentOtps.length, 0);

  const authenticatedCookie = loginResponse.headers.get("set-cookie").split(";")[0];
  const profileResponse = await fetch(`${baseUrl}/session`, {
    headers: { Origin: FRONTEND_ORIGIN, Cookie: authenticatedCookie },
  });
  assert.equal(profileResponse.status, 200);
  assert.equal((await profileResponse.json()).user.fullName, "Test Client");
});

test("fitness data sync is private to the signed-in client and rejects guest writes", async (context) => {
  const firstClient = {
    id: 41,
    full_name: "First Client",
    gmail: "first.client@gmail.com",
    phone: "+919876543210",
    password_hash: await bcrypt.hash("FirstClientPassword2026!", 4),
    gmail_verified_at: new Date(),
    session_version: 0,
  };
  const secondClient = {
    ...firstClient,
    id: 42,
    full_name: "Second Client",
    gmail: "second.client@gmail.com",
    password_hash: await bcrypt.hash("SecondClientPassword2026!", 4),
  };
  const pool = createFakePool([firstClient, secondClient]);
  const sentOtps = [];
  const baseUrl = await startTestServer(context, pool, sentOtps);
  const fitnessData = {
    bodyAnalysis: {
      input: {
        age: 25,
        sex: "male",
        height_cm: 175,
        weight_kg: 70,
        activity_level: "moderate",
      },
      result: {
        bmi: 22.9,
        bmi_category: "Normal weight",
        bmr_kcal: 1680,
        daily_calories_kcal: 2604,
      },
    },
    goalTargets: {
      input: {
        current_physique: "average",
        target_physique: "athletic",
        goal_focus: "auto",
        age: 25,
        sex: "male",
        height_cm: 175,
        weight_kg: 70,
        activity_level: "moderate",
      },
      result: {
        current_physique: "Average build",
        target_physique: "Athletic",
        goal_focus_label: "Body recomposition",
        maintenance_calories_kcal: 2604,
        daily_calories_kcal: 2604,
        daily_targets: {
          protein_g: 163,
          carbs_g: 293,
          fats_g: 72,
          fiber_g: 36,
        },
        note: "Estimated starting targets only.",
      },
    },
    nutritionLog: {
      "2026-12-13": { protein: 120, carbs: 210, fats: 65, fiber: 28 },
    },
    workoutDays: 4,
  };

  const guestSession = await createCsrfSession(baseUrl);
  const guestRead = await apiRequest(baseUrl, "/profile/data", {
    cookie: guestSession.cookie,
  });
  assert.equal(guestRead.response.status, 401);
  const guestWrite = await apiRequest(baseUrl, "/profile/data", {
    method: "POST",
    ...guestSession,
    body: { data: fitnessData },
  });
  assert.equal(guestWrite.response.status, 401);
  assert.equal(pool.state.fitnessData.size, 0);

  const firstAnonymous = await createCsrfSession(baseUrl);
  const firstLogin = await apiRequest(baseUrl, "/login", {
    method: "POST",
    ...firstAnonymous,
    body: { gmail: firstClient.gmail, password: "FirstClientPassword2026!" },
  });
  const firstLoginBody = await firstLogin.response.json();
  assert.equal(firstLogin.response.status, 200);

  const invalidWrite = await apiRequest(baseUrl, "/profile/data", {
    method: "POST",
    cookie: firstLogin.cookie,
    csrfToken: firstLoginBody.csrfToken,
    body: { data: { ...fitnessData, workoutDays: 7 } },
  });
  assert.equal(invalidWrite.response.status, 400);
  assert.equal(pool.state.fitnessData.size, 0);

  const save = await apiRequest(baseUrl, "/profile/data", {
    method: "POST",
    cookie: firstLogin.cookie,
    csrfToken: firstLoginBody.csrfToken,
    body: { data: fitnessData },
  });
  assert.equal(save.response.status, 200);
  const savedFitnessData = {
    ...fitnessData,
    bodyAnalysis: {
      ...fitnessData.bodyAnalysis,
      result: {
        ...fitnessData.bodyAnalysis.result,
        note: "These estimates are for informational purposes, not medical advice.",
      },
    },
  };
  assert.deepEqual(pool.state.fitnessData.get(firstClient.id), savedFitnessData);

  const firstRead = await apiRequest(baseUrl, "/profile/data", {
    cookie: save.cookie,
  });
  assert.equal(firstRead.response.status, 200);
  assert.deepEqual((await firstRead.response.json()).data, savedFitnessData);

  const secondAnonymous = await createCsrfSession(baseUrl);
  const secondLogin = await apiRequest(baseUrl, "/login", {
    method: "POST",
    ...secondAnonymous,
    body: { gmail: secondClient.gmail, password: "SecondClientPassword2026!" },
  });
  const secondRead = await apiRequest(baseUrl, "/profile/data", {
    cookie: secondLogin.cookie,
  });
  assert.equal(secondRead.response.status, 200);
  const secondData = await secondRead.response.json();
  assert.equal(secondData.hasSavedData, false);
  assert.deepEqual(secondData.data, {
    bodyAnalysis: null,
    goalTargets: null,
    nutritionLog: {},
    workoutDays: 3,
  });
  assert.equal(sentOtps.length, 0);
});

test("registration creates an account only after the emailed OTP is verified", async (context) => {
  const pool = createFakePool();
  const sentOtps = [];
  const baseUrl = await startTestServer(context, pool, sentOtps);
  const { cookie, csrfToken } = await createCsrfSession(baseUrl);
  const password = "RegistrationPassword2026!";

  const request = await apiRequest(baseUrl, "/register/request-otp", {
    method: "POST",
    cookie,
    csrfToken,
    body: {
      fullName: "New Client",
      gmail: "new.client@gmail.com",
      phone: "+919876543210",
      password,
    },
  });
  assert.equal(request.response.status, 202);
  const requestBody = await request.response.json();
  assert.equal(requestBody.gmail, "new.client@gmail.com");
  assert.equal("otp" in requestBody, false);
  assert.equal(pool.state.clients.length, 0);
  assert.notEqual(pool.state.pending.get(requestBody.gmail).password_hash, password);
  assert.equal(sentOtps.length, 1);
  assert.equal(sentOtps[0][2], "registration");
  assert.equal(JSON.stringify(requestBody).includes(sentOtps[0][1]), false);
  assert.equal(
    await bcrypt.compare(password, pool.state.pending.get(requestBody.gmail).password_hash),
    true,
  );
  assert.equal(
    await bcrypt.compare(sentOtps[0][1], pool.state.otps[0].otp_hash),
    true,
  );

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const invalidAttempt = await apiRequest(baseUrl, "/register/verify-otp", {
      method: "POST",
      cookie: request.cookie,
      csrfToken,
      body: { gmail: requestBody.gmail, otp: "000000" },
    });
    assert.equal(invalidAttempt.response.status, 400);
  }
  assert.equal(pool.state.clients.length, 0);
  assert.equal(pool.state.otps[0].consumed, true);

  const resend = await apiRequest(baseUrl, "/register/request-otp", {
    method: "POST",
    cookie: request.cookie,
    csrfToken,
    body: {
      fullName: "New Client",
      gmail: requestBody.gmail,
      phone: "+919876543210",
      password,
    },
  });
  assert.equal(resend.response.status, 202);
  assert.equal(sentOtps.length, 2);

  const verify = await apiRequest(baseUrl, "/register/verify-otp", {
    method: "POST",
    cookie: resend.cookie,
    csrfToken,
    body: { gmail: requestBody.gmail, otp: sentOtps[1][1] },
  });
  assert.equal(verify.response.status, 201);
  const verifiedBody = await verify.response.json();
  assert.equal(pool.state.clients.length, 1);
  assert.equal(verifiedBody.user.gmailVerified, true);
  assert.equal(verifiedBody.user.id, pool.state.clients[0].id);
  assert.equal(pool.state.pending.size, 0);
  assert.equal(pool.state.otps[1].consumed, true);

  const profile = await apiRequest(baseUrl, "/session", { cookie: verify.cookie });
  assert.equal(profile.response.status, 200);
  assert.equal((await profile.response.json()).user.fullName, "New Client");
});

test("verified password reset hashes the new password and invalidates other sessions", async (context) => {
  const oldPassword = "ExistingPassword2026!";
  const client = {
    id: 8,
    full_name: "Existing Client",
    gmail: "existing.client@gmail.com",
    phone: "+919876543210",
    password_hash: await bcrypt.hash(oldPassword, 4),
    gmail_verified_at: new Date(),
    session_version: 0,
  };
  const pool = createFakePool([client]);
  const sentOtps = [];
  const baseUrl = await startTestServer(context, pool, sentOtps);

  const firstAnonymous = await createCsrfSession(baseUrl);
  const firstLogin = await apiRequest(baseUrl, "/login", {
    method: "POST",
    ...firstAnonymous,
    body: { gmail: client.gmail, password: oldPassword },
  });
  const firstLoginBody = await firstLogin.response.json();
  const secondAnonymous = await createCsrfSession(baseUrl);
  const secondLogin = await apiRequest(baseUrl, "/login", {
    method: "POST",
    ...secondAnonymous,
    body: { gmail: client.gmail, password: oldPassword },
  });
  assert.equal(firstLogin.response.status, 200);
  assert.equal(secondLogin.response.status, 200);
  assert.equal(sentOtps.length, 0);

  const resetRequest = await apiRequest(baseUrl, "/password/request-reset", {
    method: "POST",
    cookie: firstLogin.cookie,
    csrfToken: firstLoginBody.csrfToken,
    body: { gmail: client.gmail },
  });
  assert.equal(resetRequest.response.status, 200);
  const resetRequestBody = await resetRequest.response.json();
  assert.equal(sentOtps.length, 1);
  assert.equal(resetRequestBody.message.includes(sentOtps[0][1]), false);
  assert.equal(sentOtps[0][2], "password_reset");

  const verify = await apiRequest(baseUrl, "/password/verify-otp", {
    method: "POST",
    cookie: resetRequest.cookie,
    csrfToken: firstLoginBody.csrfToken,
    body: { gmail: client.gmail, otp: sentOtps[0][1] },
  });
  assert.equal(verify.response.status, 200);

  const newPassword = "NewSecurePassword2026!";
  const reset = await apiRequest(baseUrl, "/password/reset", {
    method: "POST",
    cookie: verify.cookie,
    csrfToken: firstLoginBody.csrfToken,
    body: { password: newPassword, confirmPassword: newPassword },
  });
  assert.equal(reset.response.status, 200);
  assert.equal(await bcrypt.compare(oldPassword, client.password_hash), false);
  assert.equal(await bcrypt.compare(newPassword, client.password_hash), true);
  assert.equal(client.session_version, 1);

  const staleProfile = await apiRequest(baseUrl, "/session", { cookie: secondLogin.cookie });
  assert.equal(staleProfile.response.status, 401);
});
