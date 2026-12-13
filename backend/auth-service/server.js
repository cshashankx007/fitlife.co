const path = require("node:path");
const dotenv = require("dotenv");
const mysql = require("mysql2/promise");
const createMailer = require("./mailer");
const MysqlSessionStore = require("./mysql-session-store");
const { createAuthApp } = require("./auth-app");
const { loadConfig } = require("./config");

dotenv.config({ path: path.resolve(__dirname, "../../.env") });

async function startAuthService(environment = process.env) {
  const config = loadConfig(environment);
  const pool = mysql.createPool(config.database);
  let server;
  let cleanupTimer;

  try {
    await pool.query("SELECT 1");
    await pool.execute("SELECT id FROM clients LIMIT 0");
    await pool.execute("SELECT gmail FROM pending_registrations LIMIT 0");
    await pool.execute("SELECT id FROM email_otps LIMIT 0");
    await pool.execute("SELECT session_id FROM client_sessions LIMIT 0");
    await pool.execute("SELECT client_id FROM client_fitness_data LIMIT 0");

    const sessionStore = new MysqlSessionStore(pool);
    await sessionStore.pruneExpired();
    cleanupTimer = setInterval(() => {
      sessionStore.pruneExpired().catch((error) => {
        console.error("FITLIFE session cleanup failed", { code: error.code || "MYSQL_ERROR" });
      });
    }, 60 * 60 * 1000);
    cleanupTimer.unref();

    const app = createAuthApp({
      pool,
      mailer: createMailer({
        gmailUser: config.gmailUser,
        gmailAppPassword: config.gmailAppPassword,
      }),
      sessionStore,
      sessionSecret: config.sessionSecret,
      frontendOrigin: config.frontendOrigin,
      secureCookies: config.secureCookies,
    });

    server = await new Promise((resolve, reject) => {
      const listeningServer = app.listen(config.authPort, config.authHost, () => {
        resolve(listeningServer);
      });
      listeningServer.once("error", reject);
    });
    console.log(`FITLIFE auth service listening at http://${config.authHost}:${config.authPort}`);
  } catch (error) {
    if (cleanupTimer) {
      clearInterval(cleanupTimer);
    }
    await pool.end();
    throw error;
  }

  return {
    server,
    async close() {
      if (cleanupTimer) {
        clearInterval(cleanupTimer);
      }
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      await pool.end();
    },
  };
}

if (require.main === module) {
  startAuthService()
    .then(({ close }) => {
      const shutdown = () => {
        close().then(
          () => process.exit(0),
          (error) => {
            console.error("FITLIFE auth service shutdown failed", { code: error.code || "ERROR" });
            process.exit(1);
          },
        );
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    })
    .catch((error) => {
      console.error("FITLIFE auth service could not start", {
        code: error.code || error.message,
      });
      process.exitCode = 1;
    });
}

module.exports = { startAuthService };
