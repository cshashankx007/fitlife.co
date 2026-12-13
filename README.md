# FITLIFE

FITLIFE is a fitness and nutrition website with a Python/Flask fitness API and a Node.js authentication service. The frontend, fitness API, and authentication service are kept separate.

## Project layout

```text
backend/
  app.py             Flask API and fitness calculations
  requirements.txt   Python dependencies
  test_app.py        API tests
  auth-service/
    server.js        MySQL-backed registration, login, and password recovery
    auth-app.js      Auth routes, OTP verification, and secure sessions
    schema.sql       MySQL clients, pending registrations, OTPs, sessions, and fitness data
    auth.test.js     Auth flow tests using an in-memory test database/session
    set-db-password.ps1  Securely save the MySQL app-user password to .env
    setup-mysql.ps1  Prompt for the local administrator password and initialize MySQL
frontend/
  index.html         Website layout and feature columns
  styles.css         Responsive visual styles
  app.js             Frontend interactions and API requests
.env.example         Environment variable template; copy to .env and configure
```

## Configure MySQL and Gmail

Requirements: MySQL 8+, Node.js 20+, Python, and a Gmail account with a Google App Password enabled. Do not use your regular Gmail password. From the project root, create a private environment file:

```powershell
Copy-Item .env.example .env
node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
```

Put the generated value in `AUTH_SESSION_SECRET` in `.env`, then set the MySQL and Gmail values there. Keep `.env` private; it is ignored by Git. Start the local MySQL service, then run these from the project root:

```powershell
.\backend\auth-service\set-db-password.ps1
.\backend\auth-service\setup-mysql.ps1
```

The first script prompts for the `fitlife_app` password with masked input and saves it only in the Git-ignored `.env`. The second prompts for the local MySQL administrator password, applies `schema.sql`, creates or updates the restricted `fitlife_app` user to match `.env`, grants its database permissions, and verifies the app connection. Neither script displays passwords. Configure `GMAIL_USER` and `GMAIL_APP_PASSWORD` in `.env` using your Gmail address and its App Password.

If upgrading an existing local database to add account fitness syncing, rerun `.\backend\auth-service\setup-mysql.ps1` before restarting the authentication service so the new `client_fitness_data` table is created.

## Run the application

Start each service in its own terminal from the project root:

**1. Flask fitness API**

```powershell
py -m venv .venv
.\.venv\Scripts\Activate.ps1
py -m pip install -r backend\requirements.txt
py backend\app.py
```

Runs at `http://127.0.0.1:5000`.

**2. Node authentication service**

```powershell
Set-Location backend\auth-service
npm install
npm start
```

Runs at `http://127.0.0.1:5001`. Startup checks the MySQL connection and required tables. Registration and password reset send Gmail codes; normal login only checks the password.

**3. Frontend**

```powershell
py -m http.server 8000 --directory frontend
```

Open `http://127.0.0.1:8000`. Keep all three terminals running. The auth API URL is configured by the `fitlife-auth-api` meta tag in `frontend\index.html`; for a deployment, use an HTTPS auth URL or a same-origin HTTPS reverse proxy. Set `FRONTEND_ORIGIN` to the exact frontend origin.

## Authentication behavior

- Registration checks for an existing Gmail, stores a bcrypt password hash in a pending record, and sends a 6-digit email code. The account is created only after the code is verified.
- Normal login uses Gmail and password with bcrypt. It sends no OTP and has no failed-login limit or automatic account lockout.
- Password recovery sends a 6-digit code, verifies it before accepting a new password, and increments a server-side session version to invalidate existing sessions. Registration and reset codes expire after five minutes; each code is invalidated after five incorrect guesses, without locking the account.
- Sessions are stored in MySQL, use HTTP-only, SameSite cookies and CSRF tokens, and expire after eight hours of inactivity. Production mode requires an HTTPS frontend and sends secure cookies.
- Signed-in clients sync body-analysis inputs/results, fitness-goal inputs/targets, workout-day choices, and nutrition logs to a MySQL row keyed by client ID. Signed-out entries stay in page memory only and disappear on reload; they are never written to browser storage or the server.
- Existing nutrition logs and targets from older browser versions are not uploaded automatically. If an account has no saved fitness data, the account page asks before importing them; declining leaves the legacy browser data untouched.
- Passwords, OTPs, the session secret, and Gmail/MySQL credentials are never included in frontend source. OTPs and passwords are not logged; only OTP hashes and bcrypt password hashes are stored.

## Run tests

```powershell
py -m unittest discover -s backend -v
Set-Location backend\auth-service
npm test
npm audit --omit=dev
```

The Node auth tests use a test-only in-memory database/session and do not send email. To verify the complete flow end-to-end, configure MySQL and Gmail as above, start all three services, then test registration plus code verification, password-only login, and the forgot-password/reset flow using a test Gmail account.

## Current scope

The Flask API provides BMI/BMR/daily energy estimates, goal-based daily calorie and macro estimates, and a workout split for two to six training days. The Fitness Goals view accepts current and target physique preferences plus personal details; the selected target can automatically choose a starting goal focus, which can also be overridden. Users under 18 receive maintenance estimates only. Signed-in users sync body-analysis results, goal inputs and targets, selected workout days, and daily protein, carbohydrate, fat, and fiber totals to their MySQL account. Signed-out calculations and logs stay in memory until the page is reloaded and are not saved. The Nutrition Tracker graphs the last seven days and compares intake with saved targets. Calories are estimated from protein, carbs, and fats using 4/4/9 kcal per gram. The Indian Diet Planner has meal ideas organized by breakfast, lunch, pre-workout, and dinner, with vegetarian and non-vegetarian choices. The Exercise Library includes filterable barbell, dumbbell, Smith machine, cable, and resistance machine exercises for major muscle groups, with general form, set, rep, rest, and level guidance. Personalized meal plans, meal logging, progress charts, and production deployment require additional setup.

The frontend includes a section sidebar that switches between feature views without scrolling the whole page. Sidebar options enlarge slightly on hover; on small screens, the sidebar becomes a horizontally scrollable top navigation.

The calculation results are estimates for general information, not medical advice. The BMR estimate uses the Mifflin-St Jeor equation; BMI is a screening measure and does not determine an individual's health.
