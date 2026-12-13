const API_BASE = "http://127.0.0.1:5000/api";
const AUTH_API_BASE = document.querySelector('meta[name="fitlife-auth-api"]').content;
const goalStorageKey = "fitlife-daily-targets-v1";
const nutritionStorageKey = "fitlife-daily-macros-v1";
const dataSyncStatus = document.querySelector("#data-sync-status");

function createEmptyFitnessData() {
  return {
    bodyAnalysis: null,
    goalTargets: null,
    nutritionLog: {},
    workoutDays: 3,
  };
}

let fitnessData = createEmptyFitnessData();
let authenticatedUser = null;
let fitnessDataReady = false;
let fitnessSaveQueue = Promise.resolve();
let workoutSplitRequestId = 0;
let accountActivationId = 0;

function setDataSyncStatus(message, state = "guest") {
  dataSyncStatus.textContent = message;
  dataSyncStatus.classList.toggle("is-synced", state === "synced");
  dataSyncStatus.classList.toggle("is-error", state === "error");
}

function restoreFormValues(form, values) {
  for (const [name, value] of Object.entries(values)) {
    const control = form.elements.namedItem(name);
    if (control) {
      control.value = String(value);
    }
  }
}

async function persistFitnessData() {
  if (!authenticatedUser || !fitnessDataReady) {
    if (!authenticatedUser) {
      setDataSyncStatus("Guest mode: changes are temporary and are not saved. Sign in to sync them.");
    } else {
      setDataSyncStatus("Account data is not ready; this change was not saved.", "error");
    }
    return false;
  }

  const snapshot = JSON.parse(JSON.stringify(fitnessData));
  const ownerId = authenticatedUser.id;
  const ownerGmail = authenticatedUser.gmail;
  const saveRequest = () => {
    if (!authenticatedUser || authenticatedUser.id !== ownerId || !fitnessDataReady) {
      throw new Error("The signed-in account changed before this save started.");
    }
    return authRequest("/profile/data", {
      method: "POST",
      body: { data: snapshot },
    }).then((result) => {
      if (!authenticatedUser || authenticatedUser.id !== ownerId) {
        throw new Error("The signed-in account changed before this save completed.");
      }
      return result;
    });
  };
  const save = fitnessSaveQueue.then(saveRequest, saveRequest);
  fitnessSaveQueue = save;
  setDataSyncStatus("Syncing your fitness data…");
  try {
    await save;
    setDataSyncStatus(`Synced to ${ownerGmail}.`, "synced");
    return true;
  } catch (error) {
    if (!authenticatedUser || authenticatedUser.id !== ownerId) {
      throw error;
    }
    if (error.status === 401) {
      accountActivationId += 1;
      authenticatedUser = null;
      fitnessDataReady = false;
      resetFitnessViews();
      showAuthForms("login");
      setDataSyncStatus("Your session expired. Sign in again to sync data.", "error");
    } else {
      setDataSyncStatus(`Could not sync your data: ${error.message}`, "error");
    }
    throw error;
  }
}

const analysisForm = document.querySelector("#analysis-form");
const analysisMessage = document.querySelector("#analysis-message");
const analysisResults = document.querySelector("#analysis-results");
const pageViews = document.querySelectorAll("[data-page-view]");
const pageButtons = document.querySelectorAll(".side-nav [data-page]");

function showPage(pageId, updateHistory = true) {
  const selectedPage = Array.from(pageViews).find(
    (view) => view.dataset.pageView === pageId,
  );
  if (!selectedPage) {
    return false;
  }

  pageViews.forEach((view) => {
    const isSelected = view === selectedPage;
    view.classList.toggle("is-active", isSelected);
    view.setAttribute("aria-hidden", String(!isSelected));
  });
  pageButtons.forEach((button) => {
    if (button.dataset.page === pageId) {
      button.setAttribute("aria-current", "page");
    } else {
      button.removeAttribute("aria-current");
    }
  });
  selectedPage.scrollTop = 0;

  if (updateHistory && window.location.hash !== `#${pageId}`) {
    window.history.pushState({ pageId }, "", `#${pageId}`);
  }
  return true;
}

document.addEventListener("click", (event) => {
  const pageButton = event.target.closest("[data-page], [data-open-page]");
  if (pageButton) {
    showPage(pageButton.dataset.page || pageButton.dataset.openPage);
    return;
  }

  const pageLink = event.target.closest('a[href^="#"]');
  if (pageLink && showPage(pageLink.hash.slice(1), false)) {
    event.preventDefault();
    window.history.pushState(
      { pageId: pageLink.hash.slice(1) },
      "",
      pageLink.hash,
    );
  }
});

window.addEventListener("popstate", () => {
  showPage(window.location.hash.slice(1) || "home", false);
});
showPage(window.location.hash.slice(1) || "home", false);

analysisForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  analysisMessage.textContent = "";
  analysisMessage.classList.remove("success");
  analysisResults.hidden = true;

  const formData = new FormData(analysisForm);
  const details = Object.fromEntries(formData.entries());
  for (const key of ["age", "height_cm", "weight_kg"]) {
    details[key] = Number(details[key]);
  }

  try {
    const response = await fetch(`${API_BASE}/body-analysis`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(details),
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || "Could not calculate estimates.");
    }

    fitnessData.bodyAnalysis = { input: details, result };
    renderBodyAnalysis(result);
    try {
      const synced = await persistFitnessData();
      if (!synced) {
        analysisMessage.textContent = "Calculated for this page only; sign in to sync it.";
      }
    } catch (error) {
      analysisMessage.classList.remove("success");
      analysisMessage.textContent = `Calculated, but not synced: ${error.message}`;
    }
  } catch (error) {
    analysisMessage.textContent = error.message.includes("Failed to fetch")
      ? "Backend not found. Start the Flask server, then try again."
      : error.message;
  }
});

function renderBodyAnalysis(result) {
  const items = [
    ["BMI", result.bmi, result.bmi_category],
    ["BMR", result.bmr_kcal, "kcal / day"],
    ["Daily energy", result.daily_calories_kcal, "kcal / day"],
  ];
  analysisResults.replaceChildren(
    ...items.map(([label, value, note]) => {
      const item = document.createElement("div");
      item.className = "result-item";
      const title = document.createElement("span");
      title.textContent = label;
      const amount = document.createElement("strong");
      amount.textContent = value.toLocaleString();
      const detail = document.createElement("small");
      detail.textContent = ` ${note}`;
      item.append(title, amount, detail);
      return item;
    }),
  );
  analysisResults.hidden = false;
  analysisMessage.textContent =
    result.note || "These estimates are for informational purposes, not medical advice.";
  analysisMessage.classList.add("success");
}

const goalForm = document.querySelector("#goal-target-form");
const goalFormMessage = document.querySelector("#goal-form-message");
const goalPlaceholder = document.querySelector("#goal-placeholder");
const goalTargetResults = document.querySelector("#goal-target-results");

goalForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  goalFormMessage.textContent = "";
  goalFormMessage.classList.remove("success");
  goalTargetResults.hidden = true;
  goalPlaceholder.hidden = false;

  const formData = new FormData(goalForm);
  const details = Object.fromEntries(formData.entries());
  for (const key of ["age", "height_cm", "weight_kg"]) {
    details[key] = Number(details[key]);
  }

  const submitButton = goalForm.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  try {
    const response = await fetch(`${API_BASE}/goal-targets`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(details),
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || "Could not calculate goal targets.");
    }

    fitnessData.goalTargets = { input: details, result };
    renderGoalTargets(result);
    refreshNutritionProgress();
    try {
      const synced = await persistFitnessData();
      goalFormMessage.textContent = synced
        ? "Daily targets updated and synced to your account."
        : "Targets calculated for this page only; sign in to sync them.";
      goalFormMessage.classList.toggle("success", synced);
    } catch (error) {
      goalFormMessage.textContent = `Targets calculated, but not synced: ${error.message}`;
      goalFormMessage.classList.remove("success");
    }
  } catch (error) {
    goalFormMessage.textContent = error.message.includes("Failed to fetch")
      ? "Backend not found. Start the Flask server, then try again."
      : error.message;
  } finally {
    submitButton.disabled = false;
  }
});

function renderGoalTargets(result) {
  const calorieTarget = document.createElement("div");
  calorieTarget.className = "goal-calorie-target";
  const calorieLabel = document.createElement("span");
  calorieLabel.textContent = "DAILY CALORIE TARGET";
  const calorieValue = document.createElement("strong");
  calorieValue.textContent = result.daily_calories_kcal.toLocaleString();
  const calorieUnit = document.createElement("small");
  calorieUnit.textContent = "kcal / day";
  calorieTarget.append(calorieLabel, calorieValue, calorieUnit);

  const profileSummary = document.createElement("p");
  profileSummary.className = "goal-profile-summary";
  profileSummary.textContent =
    `${result.current_physique} → ${result.target_physique} · ${result.goal_focus_label} · ` +
    `Estimated maintenance: ${result.maintenance_calories_kcal.toLocaleString()} kcal/day`;

  const macroTargets = document.createElement("div");
  macroTargets.className = "goal-macro-targets";
  [
    ["Protein", result.daily_targets.protein_g],
    ["Carbohydrates", result.daily_targets.carbs_g],
    ["Fats", result.daily_targets.fats_g],
    ["Fiber", result.daily_targets.fiber_g],
  ].forEach(([label, amount]) => {
    const target = document.createElement("div");
    target.className = "goal-macro-target";
    const name = document.createElement("span");
    name.textContent = label;
    const value = document.createElement("strong");
    value.textContent = `${amount} g`;
    target.append(name, value);
    macroTargets.append(target);
  });

  const note = document.createElement("p");
  note.className = "goal-target-note";
  note.textContent = result.note;
  goalTargetResults.replaceChildren(calorieTarget, profileSummary, macroTargets, note);
  goalPlaceholder.hidden = true;
  goalTargetResults.hidden = false;
}

const gymDays = document.querySelector("#gym-days");
const splitResult = document.querySelector("#split-result");

async function updateWorkoutSplit({ persist = true } = {}) {
  const button = document.querySelector("#generate-split");
  const requestId = ++workoutSplitRequestId;
  const daysValue = gymDays.value;
  button.disabled = true;
  try {
    const response = await fetch(`${API_BASE}/workout-split?days=${daysValue}`);
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || "Could not load a workout split.");
    }
    if (requestId !== workoutSplitRequestId) {
      return;
    }
    splitResult.replaceChildren();

    const header = document.createElement("div");
    header.className = "split-header";
    const label = document.createElement("span");
    label.textContent = "YOUR STARTER SPLIT";
    const dayLabel = document.createElement("span");
    dayLabel.className = "split-days";
    dayLabel.textContent = `${result.days} DAYS / WEEK`;
    header.append(label, dayLabel);

    const title = document.createElement("h3");
    title.textContent = result.name;
    const days = document.createElement("div");
    days.className = "split-days-list";
    result.sessions.forEach((session, index) => {
      const day = document.createElement("div");
      const number = document.createElement("span");
      number.textContent = String(index + 1).padStart(2, "0");
      day.append(number, document.createTextNode(session));
      days.append(day);
    });
    const note = document.createElement("p");
    note.className = "split-note";
    note.textContent = "A sample split only. Adjust exercises and intensity to your experience and ability.";
    splitResult.append(header, title, days, note);
    if (persist) {
      fitnessData.workoutDays = Number(result.days);
      try {
        await persistFitnessData();
      } catch (error) {
        setDataSyncStatus(`Workout split generated, but not synced: ${error.message}`, "error");
      }
    }
  } catch (error) {
    if (requestId !== workoutSplitRequestId) {
      return;
    }
    splitResult.textContent = error.message.includes("Failed to fetch")
      ? "Backend not found. Start the Flask server to generate your split."
      : error.message;
  } finally {
    if (requestId === workoutSplitRequestId) {
      button.disabled = false;
    }
  }
}

document.querySelector("#generate-split").addEventListener("click", updateWorkoutSplit);

const nutritionForm = document.querySelector("#nutrition-form");
const nutritionDate = document.querySelector("#nutrition-date");
const nutritionMessage = document.querySelector("#nutrition-message");
const macroChart = document.querySelector("#macro-chart");
const chartDescription = document.querySelector("#macro-chart-description");
const chartEmptyMessage = document.querySelector("#chart-empty-message");
const macroFields = ["protein", "carbs", "fats", "fiber"];
const macroSeries = [
  { key: "protein", label: "Protein", className: "protein-bar" },
  { key: "carbs", label: "Carbs", className: "carbs-bar" },
  { key: "fats", label: "Fats", className: "fats-bar" },
  { key: "fiber", label: "Fiber", className: "fiber-bar" },
];

function localDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function validateMacroLog(entries) {
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) {
    throw new Error("Saved intake data has an invalid format.");
  }
  for (const [date, values] of Object.entries(entries)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !values || typeof values !== "object") {
      throw new Error("Saved intake data has an invalid date or entry.");
    }
    for (const field of macroFields) {
      if (!Number.isFinite(values[field]) || values[field] < 0 || values[field] > 1000) {
        throw new Error(`Saved ${field} intake for ${date} is invalid.`);
      }
    }
  }
  return entries;
}

function getRecentDays() {
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(today);
    date.setDate(today.getDate() - (6 - index));
    return { key: localDateKey(date), date };
  });
}

function svgNode(name, attributes, text) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", name);
  Object.entries(attributes).forEach(([key, value]) => node.setAttribute(key, value));
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

function renderMacroChart(entries) {
  const days = getRecentDays();
  const hasEntries = days.some(({ key }) => Object.hasOwn(entries, key));
  const maxValue = Math.max(
    100,
    ...days.flatMap(({ key }) => macroFields.map((field) => entries[key]?.[field] || 0)),
  );
  const axisMaximum = Math.ceil(maxValue / 100) * 100;
  const left = 48;
  const top = 14;
  const plotWidth = 694;
  const plotHeight = 200;
  const bottom = top + plotHeight;
  const groupWidth = plotWidth / days.length;
  const barWidth = 10;
  const barGap = 2;
  const groupBarsWidth = macroSeries.length * barWidth + (macroSeries.length - 1) * barGap;
  const defs = svgNode("defs", {});
  [
    ["protein-gradient", "#a9cf61", "#557d2e"],
    ["carbs-gradient", "#f0bd73", "#c77d32"],
    ["fats-gradient", "#91b5ca", "#537e98"],
    ["fiber-gradient", "#c2a4d1", "#8c679e"],
  ].forEach(([id, start, end]) => {
    const gradient = svgNode("linearGradient", {
      id,
      x1: "0",
      y1: "0",
      x2: "0",
      y2: "1",
    });
    gradient.append(
      svgNode("stop", { offset: "0%", "stop-color": start }),
      svgNode("stop", { offset: "100%", "stop-color": end }),
    );
    defs.append(gradient);
  });
  const chartParts = [defs];
  const todayIndex = days.findIndex(({ key }) => key === localDateKey(new Date()));
  if (todayIndex >= 0) {
    chartParts.push(
      svgNode("rect", {
        x: left + todayIndex * groupWidth + 4,
        y: top,
        width: groupWidth - 8,
        height: plotHeight,
        rx: 6,
        class: "chart-day-highlight",
      }),
    );
  }

  for (let tick = 0; tick <= 4; tick += 1) {
    const value = (axisMaximum / 4) * tick;
    const y = bottom - (plotHeight / 4) * tick;
    chartParts.push(
      svgNode("line", {
        x1: left,
        x2: left + plotWidth,
        y1: y,
        y2: y,
        class: "chart-grid-line",
      }),
      svgNode("text", {
        x: left - 9,
        y: y + 3,
        "text-anchor": "end",
        class: "chart-axis-label",
      }, String(value)),
    );
  }

  days.forEach(({ key, date }, dayIndex) => {
    const values = entries[key] || {};
    const groupStart = left + dayIndex * groupWidth + (groupWidth - groupBarsWidth) / 2;
    macroSeries.forEach((series, seriesIndex) => {
      const value = values[series.key] || 0;
      const height = (value / axisMaximum) * plotHeight;
      const bar = svgNode("rect", {
        x: groupStart + seriesIndex * (barWidth + barGap),
        y: bottom - height,
        width: barWidth,
        height: Math.max(value > 0 ? 1 : 0, height),
        class: `chart-bar ${series.className}`,
        rx: 2,
      });
      bar.append(svgNode("title", {}, `${series.label}: ${value} g`));
      chartParts.push(bar);
    });

    chartParts.push(
      svgNode("text", {
        x: left + dayIndex * groupWidth + groupWidth / 2,
        y: bottom + 17,
        "text-anchor": "middle",
        class: "chart-day-label",
      }, new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(date)),
      svgNode("text", {
        x: left + dayIndex * groupWidth + groupWidth / 2,
        y: bottom + 31,
        "text-anchor": "middle",
        class: "chart-axis-label",
      }, String(date.getDate())),
    );
  });

  macroChart.replaceChildren(...chartParts);
  chartEmptyMessage.hidden = hasEntries;
  chartDescription.textContent = hasEntries
    ? `Daily protein, carbs, fats, and fiber in grams for the last seven days. Logged dates: ${days
        .filter(({ key }) => Object.hasOwn(entries, key))
        .map(({ date }) => new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(date))
        .join(", ")}.`
    : "No daily macro entries have been logged for the last seven days yet.";
}

function readDailyGoal() {
  return fitnessData.goalTargets?.result || null;
}

function formatAmount(value) {
  return Number(value.toFixed(1)).toLocaleString(undefined, {
    maximumFractionDigits: 1,
  });
}

function goalProgressText(intake, target, unit) {
  if (intake >= target) {
    const excess = intake - target;
    return excess === 0
      ? "Goal hit"
      : `Goal hit · ${formatAmount(excess)} ${unit} over`;
  }
  return `${formatAmount(target - intake)} ${unit} remaining`;
}

function refreshNutritionProgress() {
  const emptyPanel = document.querySelector("#daily-goal-empty");
  const emptyMessage = document.querySelector("#daily-goal-empty-message");
  const emptyButton = emptyPanel.querySelector("button");
  const goalContent = document.querySelector("#daily-goal-content");

  let goal;
  try {
    goal = readDailyGoal();
  } catch (error) {
    emptyPanel.hidden = false;
    emptyMessage.textContent = `Could not load daily targets: ${error.message}`;
    emptyButton.hidden = true;
    goalContent.hidden = true;
    return;
  }

  if (!goal) {
    emptyPanel.hidden = false;
    emptyMessage.textContent = "Calculate a goal in Fitness Goals to compare your daily intake here.";
    emptyButton.hidden = false;
    goalContent.hidden = true;
    return;
  }

  emptyPanel.hidden = true;
  goalContent.hidden = false;
  const intake = macroLog[nutritionDate.value] || {
    protein: 0,
    carbs: 0,
    fats: 0,
    fiber: 0,
  };
  const calorieIntake = Math.round(
    intake.protein * 4 + intake.carbs * 4 + intake.fats * 9,
  );
  const calorieTarget = goal.daily_calories_kcal;
  document.querySelector("#calorie-intake-value").textContent =
    calorieIntake.toLocaleString();
  document.querySelector("#calorie-target-value").textContent =
    calorieTarget.toLocaleString();
  document.querySelector("#calorie-goal-progress").value = Math.min(
    100,
    (calorieIntake / calorieTarget) * 100,
  );
  document.querySelector("#calorie-goal-status").textContent =
    goalProgressText(calorieIntake, calorieTarget, "kcal");
  const calorieBadge = document.querySelector("#calorie-goal-badge");
  const calorieHit = calorieIntake >= calorieTarget;
  calorieBadge.textContent = calorieHit ? "GOAL HIT" : "IN PROGRESS";
  calorieBadge.classList.toggle("is-hit", calorieHit);

  document.querySelectorAll(".macro-goal-item").forEach((item) => {
    const field = item.dataset.macroGoal;
    const current = intake[field];
    const target = goal.daily_targets[`${field}_g`];
    item.querySelector("[data-intake]").textContent = `${formatAmount(current)} g`;
    item.querySelector("[data-target]").textContent = `${formatAmount(target)} g`;
    item.querySelector("progress").value = Math.min(100, (current / target) * 100);
    const status = item.querySelector("[data-status]");
    const hit = current >= target;
    status.textContent = goalProgressText(current, target, "g");
    status.classList.toggle("is-hit", hit);
  });

  document.querySelector("#daily-goal-summary").textContent =
    `${goal.current_physique} → ${goal.target_physique} · ${goal.goal_focus_label} · ` +
    `Estimated maintenance: ${goal.maintenance_calories_kcal.toLocaleString()} kcal/day.`;
}

function fillNutritionDate(date) {
  const existing = macroLog[date] || {};
  macroFields.forEach((field) => {
    nutritionForm.elements.namedItem(field).value =
      existing[field] === undefined ? "" : String(existing[field]);
  });
}

const todayKey = localDateKey(new Date());
nutritionDate.max = todayKey;
nutritionDate.value = todayKey;

let macroLog = {};
renderMacroChart(macroLog);
fillNutritionDate(todayKey);

nutritionDate.addEventListener("change", () => {
  fillNutritionDate(nutritionDate.value);
  nutritionMessage.textContent = "";
  nutritionMessage.classList.remove("success");
  refreshNutritionProgress();
});

document.addEventListener("click", (event) => {
  const pageButton = event.target.closest("[data-page], [data-open-page]");
  if (
    (pageButton?.dataset.page || pageButton?.dataset.openPage) ===
    "nutrition-tracker"
  ) {
    refreshNutritionProgress();
  }
});
window.addEventListener("popstate", () => {
  if (window.location.hash === "#nutrition-tracker") {
    refreshNutritionProgress();
  }
});
refreshNutritionProgress();

nutritionForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  nutritionMessage.textContent = "";
  nutritionMessage.classList.remove("success");

  const date = nutritionDate.value;
  if (!date || date > todayKey) {
    nutritionMessage.textContent = "Choose today or an earlier date.";
    return;
  }

  const values = {};
  for (const field of macroFields) {
    const rawValue = nutritionForm.elements.namedItem(field).value;
    const value = Number(rawValue);
    if (rawValue.trim() === "" || !Number.isFinite(value) || value < 0 || value > 1000) {
      nutritionMessage.textContent = `Enter a valid ${field} amount from 0 to 1000 grams.`;
      return;
    }
    values[field] = value;
  }

  const updatedLog = { ...macroLog, [date]: values };
  macroLog = updatedLog;
  fitnessData.nutritionLog = updatedLog;
  renderMacroChart(macroLog);
  refreshNutritionProgress();
  try {
    const synced = await persistFitnessData();
    nutritionMessage.textContent = synced
      ? `Synced intake for ${new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
      }).format(new Date(`${date}T12:00:00`))}.`
      : "Entry shown for this page only; sign in to sync it.";
    nutritionMessage.classList.toggle("success", synced);
  } catch (error) {
    nutritionMessage.textContent = `Entry shown, but not synced: ${error.message}`;
  }
});

const exerciseCatalog = [
  ["barbell", "chest", "Barbell bench press", "compound", "Set your shoulder blades on the bench, lower the bar to mid-chest, then press up with wrists stacked over elbows.", "Use an empty bar or very light load; ask for a spotter while learning the setup.", "Add a brief pause near the chest or increase load gradually without bouncing."],
  ["barbell", "back", "Bent-over barbell row", "compound", "Hinge at the hips with a neutral spine, pull the bar toward your lower ribs, then lower it under control.", "Use a lighter load and a more upright torso.", "Pause briefly at the top while keeping your torso still."],
  ["barbell", "shoulders", "Standing overhead press", "compound", "Start at shoulder height, brace your trunk, press overhead without arching your lower back, and lower slowly.", "Practice the bar path with a light bar or seated position.", "Use a controlled pause overhead; avoid pushing through back discomfort."],
  ["barbell", "biceps", "Barbell curl", "isolation", "Keep elbows near your sides, curl the bar without swinging, and lower until your arms are nearly straight.", "Use a light bar and a comfortable grip.", "Lower for three seconds while keeping your upper arms still."],
  ["barbell", "triceps", "Close-grip bench press", "compound", "Use a comfortable narrow grip, lower the bar toward the lower chest, and press while keeping elbows angled close to your torso.", "Use a light load and a spotter; do not force a narrow grip that bothers your wrists.", "Use a controlled pause near the chest rather than adding excessive load."],
  ["barbell", "forearms", "Seated barbell wrist curl", "isolation", "Rest your forearms on your thighs with palms up, curl the wrists through a comfortable range, and lower slowly.", "Use a very light bar and short, pain-free motion.", "Add a slow lowering phase; avoid jerking the wrists."],
  ["barbell", "core", "Kneeling barbell rollout", "core", "With the bar secured and knees padded, brace your abdomen, roll forward only as far as you can keep your back steady, then return.", "Use a short range or substitute a stable plank if you cannot control the return.", "Extend the range gradually while keeping your ribs down and hips aligned."],
  ["barbell", "quads", "Barbell back squat", "compound", "Set the bar securely across your upper back, brace, sit between your hips, and stand by pushing through the whole foot.", "Practice bodyweight or goblet squats; use rack safety arms before loading.", "Use a consistent depth and a brief pause without losing torso position."],
  ["barbell", "hamstrings", "Romanian deadlift", "compound", "Hold the bar close, soften your knees, push hips back until hamstrings feel tension, then stand by driving hips forward.", "Use a light bar and stop the descent before your back rounds.", "Lower for three seconds while keeping the bar close to your legs."],
  ["barbell", "glutes", "Barbell hip thrust", "compound", "Rest your upper back on a stable bench, keep chin tucked, drive hips up, and squeeze glutes without overextending your back.", "Start with bodyweight or a padded, light bar.", "Pause at the top for two seconds while keeping ribs down."],
  ["barbell", "calves", "Standing barbell calf raise", "isolation", "Stand on a stable platform with the bar secured, lower heels gently, then rise onto the balls of your feet.", "Use bodyweight or a light load while holding a stable support.", "Pause at the top and use a full, controlled range."],

  ["dumbbell", "chest", "Dumbbell bench press", "compound", "With feet planted, lower dumbbells beside your chest with wrists stacked, then press up without clanking them together.", "Use light dumbbells and a comfortable range of motion.", "Pause briefly near the bottom while keeping shoulders supported."],
  ["dumbbell", "back", "One-arm dumbbell row", "compound", "Support one hand on a bench, keep your back steady, draw the dumbbell toward your hip, and lower fully under control.", "Use a light dumbbell and stable support.", "Pause at the top and resist rotating your torso."],
  ["dumbbell", "shoulders", "Seated dumbbell shoulder press", "compound", "Sit tall, start weights beside your shoulders, press overhead without shrugging, then lower slowly.", "Use a light load and stop before shoulder discomfort.", "Lower for three seconds while maintaining a steady trunk."],
  ["dumbbell", "biceps", "Alternating dumbbell curl", "isolation", "Stand tall, curl one dumbbell without swinging, lower it slowly, then repeat on the other side.", "Use light weights and keep elbows close to your body.", "Use a slow lowering phase and avoid leaning back."],
  ["dumbbell", "triceps", "Overhead dumbbell triceps extension", "isolation", "Hold one dumbbell overhead, bend elbows to lower it behind your head, then extend without flaring your ribs.", "Use a light dumbbell and perform seated if balance is difficult.", "Use a controlled stretch and pause before extending."],
  ["dumbbell", "forearms", "Dumbbell farmer carry", "timed", "Hold weights at your sides, stand tall, brace your trunk, and walk with short controlled steps.", "Use light weights and walk a short, clear path.", "Increase distance or load gradually while keeping shoulders level."],
  ["dumbbell", "core", "Suitcase march", "timed", "Hold one dumbbell at your side, brace against leaning, and march slowly in place; switch hands halfway.", "Use a light weight and practice standing still before marching.", "March more slowly or increase time while keeping hips level."],
  ["dumbbell", "quads", "Goblet squat", "compound", "Hold one dumbbell at your chest, sit between your hips, keep heels grounded, then stand smoothly.", "Use a light dumbbell and a comfortable depth.", "Pause briefly at the bottom while maintaining a stable torso."],
  ["dumbbell", "hamstrings", "Dumbbell Romanian deadlift", "compound", "Hold weights in front of thighs, push hips back with soft knees, then stand while keeping weights close.", "Use light weights and limit range to where your back stays neutral.", "Lower slowly and pause at the point of hamstring tension."],
  ["dumbbell", "glutes", "Dumbbell glute bridge", "compound", "Lie on your back with knees bent, place a dumbbell securely across your hips, lift hips, and lower with control.", "Begin with bodyweight and a short comfortable range.", "Pause at the top without arching your lower back."],
  ["dumbbell", "calves", "Dumbbell standing calf raise", "isolation", "Hold light weights, use a stable support if needed, lower heels gently, then rise onto your toes.", "Start with bodyweight and balance support.", "Pause at the top and lower for two seconds."],

  ["smith", "chest", "Smith machine incline press", "compound", "Set a slight incline and safety stops, lower the bar toward upper chest, then press smoothly.", "Ask a trainer to set the bench and stops; start with the unloaded bar.", "Use a controlled pause near the chest, not a forced rep."],
  ["smith", "back", "Smith machine bent-over row", "compound", "Set the bar at a safe height, hinge with a steady back, row toward your torso, and lower under control.", "Use a higher bar position and light load to learn the hinge.", "Pause at the top without jerking or rotating."],
  ["smith", "shoulders", "Smith machine shoulder press", "compound", "Set the bench and bar path comfortably, brace, press overhead, and lower only through a pain-free range.", "Have a trainer set the bench and safety stops; begin with the unloaded bar.", "Use a smooth pause near shoulder height and avoid arching."],
  ["smith", "triceps", "Smith machine close-grip press", "compound", "Use a comfortable grip, lower toward the lower chest with elbows tucked, and press while keeping wrists straight.", "Use the unloaded bar and safety stops; widen the grip if wrists feel strained.", "Pause briefly near the chest and keep each rep controlled."],
  ["smith", "quads", "Smith machine squat", "compound", "Position feet so the guided bar feels comfortable, brace, squat to a controlled depth, and stand without locking knees hard.", "Use the unloaded bar, set safety stops, and ask a trainer to check foot position.", "Add a brief pause at your controlled depth."],
  ["smith", "hamstrings", "Smith machine Romanian deadlift", "compound", "Stand close to the guided bar, soften knees, hinge hips back, and stand tall while keeping the bar close.", "Use a light load and short range until the hinge is controlled.", "Lower slowly and pause where hamstrings are gently loaded."],
  ["smith", "glutes", "Smith machine hip thrust", "compound", "Use a stable bench and bar pad, guide the bar over hips, drive hips up, and stop before your back arches.", "Set safety stops with a trainer and begin with the unloaded bar.", "Pause at the top while keeping your ribs down."],
  ["smith", "calves", "Smith machine calf raise", "isolation", "Set the bar securely across your upper back, stand on a stable platform, lower heels, then rise smoothly.", "Use the unloaded bar or bodyweight with a stable support.", "Pause at the top and use a full, controlled range."],

  ["cable", "chest", "Standing cable chest fly", "isolation", "Set pulleys around chest height, step forward, bring handles together with soft elbows, and return without letting shoulders roll forward.", "Use light resistance and a short range.", "Pause briefly as hands meet without rounding the shoulders."],
  ["cable", "back", "Lat pulldown", "compound", "Sit securely, grip just outside shoulder width, pull the bar toward upper chest, and return overhead with control.", "Use light resistance and stop the return before shoulders are pulled painfully.", "Pause at the bottom while keeping torso movement minimal."],
  ["cable", "shoulders", "Single-arm cable lateral raise", "isolation", "Stand beside a low pulley, raise the handle out to the side with a soft elbow, and lower slowly.", "Use the lightest setting and raise only to a comfortable height.", "Pause briefly near shoulder height without swinging."],
  ["cable", "biceps", "Cable biceps curl", "isolation", "Face the low pulley, keep elbows near your sides, curl the handle, then extend arms slowly.", "Use light resistance and avoid leaning back.", "Use a three-second lowering phase."],
  ["cable", "triceps", "Rope triceps pushdown", "isolation", "Keep elbows by your sides, press the rope down until arms are straight, then return without moving upper arms.", "Use light resistance and keep shoulders relaxed.", "Pause at the bottom and return slowly."],
  ["cable", "forearms", "Cable wrist curl", "isolation", "Attach a light handle low, rest forearms on your thighs, curl wrists toward you, and lower slowly.", "Use minimal resistance and a comfortable wrist range.", "Add a controlled pause at the top; stop if wrists hurt."],
  ["cable", "core", "Pallof press", "core", "Stand side-on to a chest-height cable, hold the handle at your chest, press forward, resist rotation, and return.", "Stand closer to the stack and use light resistance.", "Step farther from the stack or extend the hold while staying square."],
  ["cable", "quads", "Cable belt squat", "compound", "Use a proper belt-squat attachment at a low pulley, brace, squat between your hips, and stand while keeping knees aligned.", "Ask a trainer to check the belt and attachment; use light resistance.", "Add a short pause at the bottom without collapsing inward."],
  ["cable", "hamstrings", "Cable pull-through", "compound", "Face away from a low pulley with rope between your legs, hinge hips back, then stand by squeezing glutes and hamstrings.", "Use a light load and practice the hip hinge first.", "Pause briefly at full hip extension without leaning back."],
  ["cable", "glutes", "Cable glute kickback", "isolation", "Attach an ankle cuff, hold the machine for balance, extend one leg back without arching, and return slowly.", "Use very light resistance and a small range.", "Pause at the top while keeping hips square."],

  ["machine", "chest", "Selectorized chest press", "compound", "Adjust the seat so handles align with mid-chest, press forward smoothly, and return until you feel a gentle stretch.", "Ask a trainer to adjust the seat and start with light resistance.", "Pause briefly before returning without letting the stack slam."],
  ["machine", "back", "Seated machine row", "compound", "Sit tall, grasp the handles, pull elbows toward your sides, and return slowly without rounding your back.", "Use a light setting and avoid leaning back.", "Pause at the contracted position while keeping your torso steady."],
  ["machine", "shoulders", "Machine shoulder press", "compound", "Set the seat so handles start near shoulder level, press up smoothly, and lower within a comfortable range.", "Ask a trainer to adjust the seat; begin with low resistance.", "Use a slow return and stop before shoulder discomfort."],
  ["machine", "biceps", "Preacher curl machine", "isolation", "Adjust the seat so upper arms rest on the pad, curl the handles, then lower without locking elbows.", "Use light resistance and a comfortable elbow range.", "Lower slowly and pause before the next curl."],
  ["machine", "triceps", "Machine triceps extension", "isolation", "Adjust the seat and pads, extend elbows against resistance, then return slowly while upper arms stay supported.", "Use a light setting and ask for help with setup.", "Pause at extension without snapping elbows straight."],
  ["machine", "quads", "Leg press", "compound", "Set the seat so hips stay supported, lower the platform under control, and press through the whole foot without locking knees.", "Use a shallow comfortable range and light resistance; do not let hips curl off the pad.", "Increase range only while your lower back remains supported."],
  ["machine", "hamstrings", "Seated leg curl", "isolation", "Align the knee joint with the machine pivot, curl heels down and back, then return slowly.", "Ask a trainer to align pads and start with light resistance.", "Pause briefly at the curl without lifting hips from the seat."],
  ["machine", "glutes", "Glute drive machine", "compound", "Set the pad across your hips, brace, drive hips forward, and return slowly without arching your back.", "Ask a trainer to adjust the pad and start with light resistance.", "Pause at full hip extension while keeping ribs down."],
  ["machine", "calves", "Seated calf raise", "isolation", "Place forefeet on the platform, release the safety catch, lower heels gently, and raise them through a controlled range.", "Use a light load and learn the machine lock before starting.", "Pause at the top and lower for two seconds."],
  ["machine", "core", "Abdominal crunch machine", "core", "Set the seat and pads, brace your trunk, curl ribs toward hips, and return slowly without pulling with your arms.", "Use light resistance and a short controlled range.", "Pause in the contracted position; avoid pulling your neck."],
];

const exerciseEquipmentNames = {
  barbell: "Barbell",
  dumbbell: "Dumbbells",
  smith: "Smith machine",
  cable: "Cable machine",
  machine: "Resistance machine",
};
const exerciseMuscleNames = {
  chest: "Chest",
  back: "Back",
  shoulders: "Shoulders",
  biceps: "Biceps",
  triceps: "Triceps",
  forearms: "Forearms",
  core: "Core",
  quads: "Quadriceps",
  hamstrings: "Hamstrings",
  glutes: "Glutes",
  calves: "Calves",
};
const exerciseTrainingGuides = {
  compound: { sets: "3 sets", reps: "8-12 reps", rest: "90-120 sec" },
  isolation: { sets: "3 sets", reps: "10-15 reps", rest: "60-90 sec" },
  core: { sets: "3 sets", reps: "8-15 reps", rest: "45-60 sec" },
  timed: { sets: "3 rounds", reps: "20-40 sec", rest: "60 sec" },
};
const exerciseSearch = document.querySelector("#exercise-search");
const exerciseEquipmentFilter = document.querySelector("#exercise-equipment");
const exerciseMuscleFilter = document.querySelector("#exercise-muscle");
const exerciseResults = document.querySelector("#exercise-results");
const exerciseResultCount = document.querySelector("#exercise-result-count");

function createExerciseText(tagName, className, text) {
  const element = document.createElement(tagName);
  if (className) {
    element.className = className;
  }
  element.textContent = text;
  return element;
}

function renderExerciseCatalog() {
  const query = exerciseSearch.value.trim().toLocaleLowerCase();
  const equipment = exerciseEquipmentFilter.value;
  const muscle = exerciseMuscleFilter.value;
  const filteredExercises = exerciseCatalog.filter((exercise) => {
    const [exerciseEquipment, exerciseMuscle, name] = exercise;
    const matchesEquipment = equipment === "all" || exerciseEquipment === equipment;
    const matchesMuscle = muscle === "all" || exerciseMuscle === muscle;
    const searchableText = [
      name,
      exerciseEquipmentNames[exerciseEquipment],
      exerciseMuscleNames[exerciseMuscle],
    ].join(" ").toLocaleLowerCase();
    return matchesEquipment && matchesMuscle && searchableText.includes(query);
  });

  exerciseResultCount.textContent =
    `Showing ${filteredExercises.length} ${filteredExercises.length === 1 ? "exercise" : "exercises"}.`;
  if (filteredExercises.length === 0) {
    exerciseResults.replaceChildren(
      createExerciseText("p", "exercise-empty", "No exercises match these filters. Try another search or choose a different equipment or muscle group."),
    );
    return;
  }

  exerciseResults.replaceChildren(...filteredExercises.map((exercise) => {
    const [equipmentKey, muscleKey, name, type, instructions, beginner, advanced] = exercise;
    const guide = exerciseTrainingGuides[type];
    const card = createExerciseText("article", "detail-card exercise-card", "");
    const header = createExerciseText(
      "div",
      "exercise-card-header",
      "",
    );
    header.append(
      createExerciseText(
        "span",
        "",
        `${exerciseEquipmentNames[equipmentKey]} / ${exerciseMuscleNames[muscleKey]}`,
      ),
    );
    const title = createExerciseText("h3", "", name);
    const target = createExerciseText(
      "p",
      "exercise-muscle",
      `Primary target: ${exerciseMuscleNames[muscleKey]}`,
    );
    const stats = createExerciseText("div", "exercise-stats", "");
    [
      ["Sets", guide.sets],
      ["Reps / time", guide.reps],
      ["Rest", guide.rest],
    ].forEach(([label, value]) => {
      const stat = createExerciseText("div", "exercise-stat", "");
      stat.append(
        createExerciseText("span", "", label),
        createExerciseText("strong", "", value),
      );
      stats.append(stat);
    });

    const details = createExerciseText("details", "exercise-details", "");
    details.append(createExerciseText("summary", "", "Technique and level options"));
    details.append(createExerciseText("p", "exercise-instructions", instructions));
    const levels = createExerciseText("div", "exercise-levels", "");
    levels.append(
      createExerciseText("p", "", `Beginner: ${beginner}`),
      createExerciseText("p", "", "Intermediate: Use the listed sets and reps with controlled form."),
      createExerciseText("p", "", `Advanced: ${advanced}`),
    );
    details.append(levels);
    card.append(header, title, target, stats, details);
    return card;
  }));
}

[exerciseSearch, exerciseEquipmentFilter, exerciseMuscleFilter].forEach((control) => {
  control.addEventListener("input", renderExerciseCatalog);
  control.addEventListener("change", renderExerciseCatalog);
});
renderExerciseCatalog();

const authFeedback = document.querySelector("#auth-feedback");
const authTabs = document.querySelector("#auth-tabs");
const authAnonymous = document.querySelector("#auth-anonymous");
const authProfile = document.querySelector("#auth-profile");
const authScreens = document.querySelectorAll("[data-auth-screen]");
let authCsrfToken = "";
let registrationGmail = "";
let resetGmail = "";

function setAuthFeedback(message, isSuccess = false) {
  authFeedback.textContent = message;
  authFeedback.classList.toggle("success", isSuccess);
}

function setAuthScreen(screenName) {
  authScreens.forEach((screen) => {
    screen.hidden = screen.dataset.authScreen !== screenName;
  });
  authTabs.hidden = !["login", "register"].includes(screenName);
  authTabs.querySelectorAll("[data-auth-screen-button]").forEach((button) => {
    const isSelected = button.dataset.authScreenButton === screenName;
    button.classList.toggle("is-selected", isSelected);
    button.setAttribute("aria-selected", String(isSelected));
  });
  setAuthFeedback("");
}

async function refreshAuthCsrfToken() {
  const response = await fetch(`${AUTH_API_BASE}/csrf`, {
    credentials: "include",
    headers: { Accept: "application/json" },
  });
  const result = await response.json();
  if (!response.ok) {
    throw new Error(result.error || "Could not start a secure account session.");
  }
  authCsrfToken = result.csrfToken;
}

async function authRequest(path, { method = "GET", body } = {}) {
  if (method === "POST" && !authCsrfToken) {
    await refreshAuthCsrfToken();
  }
  const headers = { Accept: "application/json" };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (method === "POST") {
    headers["X-CSRF-Token"] = authCsrfToken;
  }
  const response = await fetch(`${AUTH_API_BASE}${path}`, {
    method,
    credentials: "include",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error("The authentication service returned an invalid response.");
  }
  if (!response.ok) {
    const error = new Error(result.error || "The account request could not be completed.");
    error.status = response.status;
    throw error;
  }
  if (result.csrfToken) {
    authCsrfToken = result.csrfToken;
  }
  return result;
}

function authErrorMessage(error) {
  return error.message.includes("Failed to fetch")
    ? "Account service unavailable. Start the Node authentication service and check its setup."
    : error.message;
}

function showAuthProfile(user) {
  authAnonymous.hidden = true;
  authProfile.hidden = false;
  document.querySelector("#auth-profile-name").textContent = user.fullName;
  document.querySelector("#auth-profile-gmail").textContent = user.gmail;
  document.querySelector("#auth-profile-phone").textContent = user.phone;
  setAuthFeedback("");
}

function showAuthForms(screenName = "login") {
  authProfile.hidden = true;
  authAnonymous.hidden = false;
  setAuthScreen(screenName);
}

const legacyImportPrompt = document.querySelector("#legacy-import-prompt");
const legacyImportButton = document.querySelector("#legacy-import-confirm");
const legacyImportDismiss = document.querySelector("#legacy-import-dismiss");
let legacyImportDismissedForUserId = null;

function resetFitnessViews() {
  workoutSplitRequestId += 1;
  document.querySelector("#generate-split").disabled = false;
  fitnessData = createEmptyFitnessData();
  macroLog = {};
  analysisForm.reset();
  analysisMessage.textContent = "";
  analysisMessage.classList.remove("success");
  analysisResults.replaceChildren();
  analysisResults.hidden = true;
  goalForm.reset();
  goalFormMessage.textContent = "";
  goalFormMessage.classList.remove("success");
  goalTargetResults.replaceChildren();
  goalTargetResults.hidden = true;
  goalPlaceholder.hidden = false;
  gymDays.value = "3";
  renderMacroChart(macroLog);
  fillNutritionDate(todayKey);
  nutritionMessage.textContent = "";
  nutritionMessage.classList.remove("success");
  refreshNutritionProgress();
  legacyImportPrompt.hidden = true;
}

async function applyAccountFitnessData(data) {
  fitnessData = data;
  macroLog = data.nutritionLog;

  analysisForm.reset();
  if (data.bodyAnalysis) {
    restoreFormValues(analysisForm, data.bodyAnalysis.input);
    renderBodyAnalysis(data.bodyAnalysis.result);
  } else {
    analysisMessage.textContent = "";
    analysisResults.replaceChildren();
    analysisResults.hidden = true;
  }

  goalForm.reset();
  if (data.goalTargets) {
    if (data.goalTargets.input) {
      restoreFormValues(goalForm, data.goalTargets.input);
    }
    renderGoalTargets(data.goalTargets.result);
  } else {
    goalTargetResults.replaceChildren();
    goalTargetResults.hidden = true;
    goalPlaceholder.hidden = false;
  }

  gymDays.value = String(data.workoutDays);
  renderMacroChart(macroLog);
  fillNutritionDate(nutritionDate.value || todayKey);
  refreshNutritionProgress();
  await updateWorkoutSplit({ persist: false });
}

function hasLegacyBrowserData() {
  return window.localStorage.getItem(goalStorageKey) !== null
    || window.localStorage.getItem(nutritionStorageKey) !== null;
}

function readLegacyBrowserData() {
  const savedMacros = window.localStorage.getItem(nutritionStorageKey);
  const savedGoal = window.localStorage.getItem(goalStorageKey);
  const legacyData = { nutritionLog: {}, goalTargets: null };

  if (savedMacros !== null) {
    try {
      legacyData.nutritionLog = validateMacroLog(JSON.parse(savedMacros));
    } catch (error) {
      throw new Error(`The old nutrition log could not be imported: ${error.message}`);
    }
  }

  if (savedGoal !== null) {
    let goal;
    try {
      goal = JSON.parse(savedGoal);
    } catch {
      throw new Error("The old daily targets are unreadable and could not be imported.");
    }
    if (
      !goal ||
      typeof goal !== "object" ||
      typeof goal.current_physique !== "string" ||
      typeof goal.target_physique !== "string" ||
      typeof goal.goal_focus_label !== "string" ||
      !Number.isFinite(goal.daily_calories_kcal) ||
      goal.daily_calories_kcal <= 0 ||
      !Number.isFinite(goal.maintenance_calories_kcal) ||
      !goal.daily_targets ||
      typeof goal.daily_targets !== "object"
    ) {
      throw new Error("The old daily targets have an invalid format and could not be imported.");
    }
    for (const field of macroFields) {
      if (!Number.isFinite(goal.daily_targets[`${field}_g`]) || goal.daily_targets[`${field}_g`] <= 0) {
        throw new Error("The old macro targets are invalid and could not be imported.");
      }
    }
    legacyData.goalTargets = {
      input: null,
      result: {
        ...goal,
        note: "Imported from this browser's previous FITLIFE data.",
      },
    };
  }
  return legacyData;
}

async function activateAccount(user) {
  const activationId = ++accountActivationId;
  authenticatedUser = user;
  fitnessDataReady = false;
  resetFitnessViews();
  showAuthProfile(user);
  setDataSyncStatus(`Loading account data for ${user.gmail}…`);
  try {
    const result = await authRequest("/profile/data");
    if (activationId !== accountActivationId || !authenticatedUser || authenticatedUser.id !== user.id) {
      return;
    }
    await applyAccountFitnessData(result.data);
    if (activationId !== accountActivationId || !authenticatedUser || authenticatedUser.id !== user.id) {
      return;
    }
    fitnessDataReady = true;
    if (!result.hasSavedData && legacyImportDismissedForUserId !== user.id) {
      try {
        legacyImportPrompt.hidden = !hasLegacyBrowserData();
      } catch (error) {
        setDataSyncStatus(`Could not check old browser data: ${error.message}`, "error");
        return;
      }
    }
    setDataSyncStatus(
      legacyImportPrompt.hidden
        ? `Account data loaded for ${user.gmail}; new changes will sync.`
        : "Old browser-only data found. Choose whether to import it into this account.",
      legacyImportPrompt.hidden ? "synced" : "guest",
    );
  } catch (error) {
    if (activationId !== accountActivationId || !authenticatedUser || authenticatedUser.id !== user.id) {
      return;
    }
    setDataSyncStatus(`Could not load account data: ${error.message}`, "error");
    setAuthFeedback("Signed in, but account data could not be loaded. Please try again.", false);
  }
}

legacyImportButton.addEventListener("click", async () => {
  if (!authenticatedUser || !fitnessDataReady) {
    setDataSyncStatus("Sign in and load account data before importing.", "error");
    return;
  }
  const ownerId = authenticatedUser.id;
  const activationId = accountActivationId;
  legacyImportButton.disabled = true;
  setDataSyncStatus("Importing old browser data…");
  try {
    const legacyData = readLegacyBrowserData();
    fitnessData.nutritionLog = legacyData.nutritionLog;
    fitnessData.goalTargets = legacyData.goalTargets;
    await applyAccountFitnessData(fitnessData);
    if (
      !authenticatedUser ||
      authenticatedUser.id !== ownerId ||
      activationId !== accountActivationId ||
      !fitnessDataReady
    ) {
      throw new Error("The signed-in account changed before the import completed.");
    }
    const synced = await persistFitnessData();
    if (!synced) {
      throw new Error("Sign in again before importing this data.");
    }
    legacyImportPrompt.hidden = true;
    legacyImportDismissedForUserId = authenticatedUser.id;
    setAuthFeedback("Previous browser data was imported to this account.", true);
  } catch (error) {
    setDataSyncStatus(`Could not import old browser data: ${error.message}`, "error");
  } finally {
    legacyImportButton.disabled = false;
  }
});

legacyImportDismiss.addEventListener("click", () => {
  legacyImportPrompt.hidden = true;
  legacyImportDismissedForUserId = authenticatedUser.id;
  setDataSyncStatus("Old browser data was left untouched and was not imported.");
});

document.querySelectorAll("[data-auth-screen-button]").forEach((button) => {
  button.addEventListener("click", () => setAuthScreen(button.dataset.authScreenButton));
});

document.querySelector("#auth-forgot-open").addEventListener("click", () => {
  document.querySelector("#auth-forgot-gmail").value =
    document.querySelector("#auth-login-gmail").value.trim();
  setAuthScreen("forgot");
});
document.querySelectorAll("[data-auth-back-to-login]").forEach((button) => {
  button.addEventListener("click", () => setAuthScreen("login"));
});
document.querySelector("#auth-reset-resend").addEventListener("click", () => {
  document.querySelector("#auth-forgot-gmail").value = resetGmail;
  setAuthScreen("forgot");
});
document.querySelector("#auth-register-back").addEventListener("click", () => {
  setAuthScreen("register");
});

document.querySelector("#auth-register-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submitButton = form.querySelector('button[type="submit"]');
  const values = Object.fromEntries(new FormData(form).entries());
  submitButton.disabled = true;
  setAuthFeedback("");
  try {
    const result = await authRequest("/register/request-otp", {
      method: "POST",
      body: values,
    });
    registrationGmail = result.gmail;
    document.querySelector("#auth-register-otp-hint").textContent =
      `Enter the code sent to ${registrationGmail}. It expires in 5 minutes.`;
    document.querySelector("#auth-register-password").value = "";
    document.querySelector("#auth-register-otp").value = "";
    setAuthScreen("register-otp");
    setAuthFeedback(result.message, true);
  } catch (error) {
    setAuthFeedback(authErrorMessage(error));
  } finally {
    submitButton.disabled = false;
  }
});

document.querySelector("#auth-register-otp-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submitButton = form.querySelector('button[type="submit"]');
  const otp = new FormData(form).get("otp");
  submitButton.disabled = true;
  setAuthFeedback("");
  try {
    const result = await authRequest("/register/verify-otp", {
      method: "POST",
      body: { gmail: registrationGmail, otp },
    });
    form.reset();
    document.querySelector("#auth-register-form").reset();
    await activateAccount(result.user);
    setAuthFeedback(result.message, true);
  } catch (error) {
    setAuthFeedback(authErrorMessage(error));
  } finally {
    submitButton.disabled = false;
  }
});

document.querySelector("#auth-login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submitButton = form.querySelector('button[type="submit"]');
  const values = Object.fromEntries(new FormData(form).entries());
  submitButton.disabled = true;
  setAuthFeedback("");
  try {
    const result = await authRequest("/login", { method: "POST", body: values });
    form.reset();
    await activateAccount(result.user);
    setAuthFeedback(result.message, true);
  } catch (error) {
    setAuthFeedback(authErrorMessage(error));
  } finally {
    submitButton.disabled = false;
  }
});

document.querySelector("#auth-forgot-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submitButton = form.querySelector('button[type="submit"]');
  resetGmail = String(new FormData(form).get("gmail")).trim().toLowerCase();
  submitButton.disabled = true;
  setAuthFeedback("");
  try {
    const result = await authRequest("/password/request-reset", {
      method: "POST",
      body: { gmail: resetGmail },
    });
    document.querySelector("#auth-reset-otp-hint").textContent =
      `${result.message} Enter the code if you receive one; it expires in 5 minutes.`;
    document.querySelector("#auth-reset-otp").value = "";
    setAuthScreen("reset-otp");
    setAuthFeedback("");
  } catch (error) {
    setAuthFeedback(authErrorMessage(error));
  } finally {
    submitButton.disabled = false;
  }
});

document.querySelector("#auth-reset-otp-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submitButton = form.querySelector('button[type="submit"]');
  const otp = new FormData(form).get("otp");
  submitButton.disabled = true;
  setAuthFeedback("");
  try {
    const result = await authRequest("/password/verify-otp", {
      method: "POST",
      body: { gmail: resetGmail, otp },
    });
    document.querySelector("#auth-reset-password-form").reset();
    setAuthScreen("reset-password");
    setAuthFeedback(result.message, true);
  } catch (error) {
    setAuthFeedback(authErrorMessage(error));
  } finally {
    submitButton.disabled = false;
  }
});

document.querySelector("#auth-reset-password-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submitButton = form.querySelector('button[type="submit"]');
  const values = Object.fromEntries(new FormData(form).entries());
  submitButton.disabled = true;
  setAuthFeedback("");
  if (values.password !== values.confirmPassword) {
    setAuthFeedback("The new password and confirmation do not match.");
    submitButton.disabled = false;
    return;
  }
  try {
    const result = await authRequest("/password/reset", {
      method: "POST",
      body: values,
    });
    authCsrfToken = "";
    form.reset();
    document.querySelector("#auth-login-gmail").value = resetGmail;
    resetGmail = "";
    accountActivationId += 1;
    authenticatedUser = null;
    fitnessDataReady = false;
    resetFitnessViews();
    showAuthForms("login");
    await refreshAuthCsrfToken();
    setDataSyncStatus("Guest mode: changes are temporary and are not saved. Sign in to sync them.");
    setAuthFeedback(result.message, true);
  } catch (error) {
    setAuthFeedback(authErrorMessage(error));
  } finally {
    submitButton.disabled = false;
  }
});

document.querySelector("#auth-logout").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  setAuthFeedback("");
  try {
    const result = await authRequest("/logout", { method: "POST", body: {} });
    authCsrfToken = "";
    accountActivationId += 1;
    authenticatedUser = null;
    fitnessDataReady = false;
    resetFitnessViews();
    showAuthForms("login");
    await refreshAuthCsrfToken();
    setDataSyncStatus("Guest mode: changes are temporary and are not saved. Sign in to sync them.");
    setAuthFeedback(result.message, true);
  } catch (error) {
    setAuthFeedback(authErrorMessage(error));
  } finally {
    button.disabled = false;
  }
});

async function initializeAuth() {
  try {
    await refreshAuthCsrfToken();
    try {
      const result = await authRequest("/session");
      await activateAccount(result.user);
    } catch (error) {
      if (error.status !== 401) {
        throw error;
      }
      accountActivationId += 1;
      authenticatedUser = null;
      fitnessDataReady = false;
      resetFitnessViews();
      showAuthForms("login");
      setDataSyncStatus("Guest mode: changes are temporary and are not saved. Sign in to sync them.");
    }
  } catch (error) {
    setAuthFeedback(authErrorMessage(error));
    setDataSyncStatus(`Account service unavailable: ${error.message}`, "error");
  }
}

initializeAuth();
