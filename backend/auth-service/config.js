const { normalizeGmail } = require("./validation");

const ENV_PLACEHOLDERS = new Set([
  "replace-with-at-least-32-random-characters",
  "replace-with-your-mysql-password",
  "your-account@gmail.com",
  "your-16-character-google-app-password",
]);

function requiredValue(environment, name) {
  const value = environment[name];
  if (typeof value !== "string" || value.trim() === "" || ENV_PLACEHOLDERS.has(value.trim())) {
    throw new Error(`Set ${name} to a real value in the project .env file.`);
  }
  return value.trim();
}

function readPort(value, name) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${name} must be a port number from 1 to 65535.`);
  }
  return port;
}

function loadConfig(environment = process.env) {
  const sessionSecret = requiredValue(environment, "AUTH_SESSION_SECRET");
  if (sessionSecret.length < 32) {
    throw new Error("AUTH_SESSION_SECRET must contain at least 32 characters.");
  }

  const gmailUser = normalizeGmail(requiredValue(environment, "GMAIL_USER"));
  if (!gmailUser) {
    throw new Error("GMAIL_USER must be a valid Gmail address.");
  }

  const frontendOrigin = requiredValue(environment, "FRONTEND_ORIGIN").replace(/\/$/, "");
  let frontendUrl;
  try {
    frontendUrl = new URL(frontendOrigin);
  } catch {
    throw new Error("FRONTEND_ORIGIN must be an absolute http or https URL.");
  }
  if (!["http:", "https:"].includes(frontendUrl.protocol)
    || frontendUrl.origin !== frontendOrigin) {
    throw new Error("FRONTEND_ORIGIN must contain only an origin, without a path.");
  }

  const nodeEnvironment = environment.NODE_ENV || "development";
  if (nodeEnvironment === "production" && frontendUrl.protocol !== "https:") {
    throw new Error("Production requires an https FRONTEND_ORIGIN.");
  }

  const databaseHost = requiredValue(environment, "DB_HOST");
  const localDatabase = ["localhost", "127.0.0.1", "::1"].includes(databaseHost.toLowerCase());
  return {
    authHost: environment.AUTH_HOST || "127.0.0.1",
    authPort: readPort(environment.AUTH_PORT || "5001", "AUTH_PORT"),
    database: {
      host: databaseHost,
      port: readPort(environment.DB_PORT || "3306", "DB_PORT"),
      database: requiredValue(environment, "DB_NAME"),
      user: requiredValue(environment, "DB_USER"),
      password: requiredValue(environment, "DB_PASSWORD"),
      // MySQL's password-key retrieval is permitted only on loopback in development.
      allowPublicKeyRetrieval: nodeEnvironment !== "production" && localDatabase,
      waitForConnections: true,
      connectionLimit: 10,
      queueLimit: 0,
      timezone: "Z",
    },
    frontendOrigin,
    gmailUser,
    gmailAppPassword: requiredValue(environment, "GMAIL_APP_PASSWORD"),
    sessionSecret,
    secureCookies: nodeEnvironment === "production",
  };
}

module.exports = { loadConfig };
