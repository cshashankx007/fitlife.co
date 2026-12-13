const fs = require("node:fs");
const path = require("node:path");
const dotenv = require("dotenv");
const mysql = require("mysql2/promise");

const projectRoot = path.resolve(__dirname, "..", "..");
const envPath = path.join(projectRoot, ".env");
const schemaPath = path.join(__dirname, "schema.sql");

function escapeIdentifier(identifier) {
  if (!/^[A-Za-z0-9_]+$/.test(identifier)) {
    throw new Error("Database and user names may contain only letters, numbers, and underscores.");
  }
  return `\`${identifier}\``;
}

async function setupDatabase() {
  const environment = dotenv.parse(fs.readFileSync(envPath));
  const adminPassword = process.env.FITLIFE_MYSQL_ADMIN_PASSWORD;
  const databaseHost = environment.DB_HOST || "127.0.0.1";
  const databasePort = Number(environment.DB_PORT || "3306");
  const databaseName = environment.DB_NAME || "fitlife";
  const databaseUser = environment.DB_USER || "fitlife_app";
  const databasePassword = environment.DB_PASSWORD;

  if (!adminPassword) {
    throw new Error("Enter the MySQL administrator password in the secure PowerShell prompt.");
  }
  if (!["localhost", "127.0.0.1", "::1"].includes(databaseHost.toLowerCase())) {
    throw new Error("Database setup is restricted to a local MySQL server.");
  }
  if (!databasePassword || databasePassword === "replace-with-your-mysql-password") {
    throw new Error("Set DB_PASSWORD in .env before creating the FITLIFE database user.");
  }

  const quotedDatabase = escapeIdentifier(databaseName);
  const quotedUser = mysql.escape(databaseUser);
  const quotedAppHost = mysql.escape(databaseHost);
  const appAccount = `${quotedUser}@${quotedAppHost}`;
  const connection = await mysql.createConnection({
    host: "localhost",
    port: databasePort,
    user: "root",
    password: adminPassword,
    allowPublicKeyRetrieval: true,
    multipleStatements: true,
  });

  try {
    await connection.query(fs.readFileSync(schemaPath, "utf8"));
    await connection.query(
      `CREATE USER IF NOT EXISTS ${appAccount} IDENTIFIED BY ${mysql.escape(databasePassword)}`,
    );
    await connection.query(
      `ALTER USER ${appAccount} IDENTIFIED BY ${mysql.escape(databasePassword)}`,
    );
    await connection.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ${quotedDatabase}.* TO ${appAccount}`,
    );
  } finally {
    await connection.end();
  }

  const appConnection = await mysql.createConnection({
    host: databaseHost,
    port: databasePort,
    database: databaseName,
    user: databaseUser,
    password: databasePassword,
    allowPublicKeyRetrieval: true,
  });
  try {
    await appConnection.execute("SELECT id FROM clients LIMIT 0");
    await appConnection.execute("SELECT session_id FROM client_sessions LIMIT 0");
    await appConnection.execute("SELECT client_id FROM client_fitness_data LIMIT 0");
  } finally {
    await appConnection.end();
  }
}

setupDatabase().then(
  () => console.log("FITLIFE schema and app database user are ready."),
  (error) => {
    console.error("FITLIFE database setup failed", { code: error.code || "SETUP_ERROR" });
    process.exitCode = 1;
  },
);
