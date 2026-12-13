"""FITLIFE starter API."""

from flask import Flask, jsonify, request
from flask_cors import CORS

app = Flask(__name__)
CORS(app, resources={r"/api/*": {"origins": "*"}})

ACTIVITY_FACTORS = {
    "sedentary": 1.2,
    "light": 1.375,
    "moderate": 1.55,
    "active": 1.725,
    "very_active": 1.9,
}

WORKOUT_SPLITS = {
    2: ("Full body", ["Full body", "Full body"]),
    3: ("Push, Pull, Legs", ["Push", "Pull", "Legs"]),
    4: ("Upper, Lower, Upper, Lower", ["Upper", "Lower", "Upper", "Lower"]),
    5: ("Push, Pull, Legs, Upper, Lower", ["Push", "Pull", "Legs", "Upper", "Lower"]),
    6: ("Push, Pull, Legs, Push, Pull, Legs", ["Push", "Pull", "Legs", "Push", "Pull", "Legs"]),
}

PHYSIQUE_TYPES = {
    "lean": "Lean build",
    "average": "Average build",
    "athletic": "Athletic build",
    "muscular": "Muscular build",
    "prefer_not_to_say": "Prefer not to say",
}

GOAL_PLANS = {
    "fat_loss": {"calorie_adjustment": -300, "protein": 0.30, "carbs": 0.40, "fats": 0.30},
    "muscle_gain": {"calorie_adjustment": 200, "protein": 0.25, "carbs": 0.50, "fats": 0.25},
    "recomposition": {"calorie_adjustment": 0, "protein": 0.30, "carbs": 0.40, "fats": 0.30},
    "maintain": {"calorie_adjustment": 0, "protein": 0.25, "carbs": 0.50, "fats": 0.25},
}

GOAL_LABELS = {
    "fat_loss": "Lose fat",
    "muscle_gain": "Build muscle",
    "recomposition": "Body recomposition",
    "maintain": "Maintain / general fitness",
}


def bmi_category(bmi):
    if bmi < 18.5:
        return "Below standard range"
    if bmi < 25:
        return "Standard range"
    if bmi < 30:
        return "Above standard range"
    return "High range"


def calculate_body_metrics(data):
    if not isinstance(data, dict):
        return None, "Send the details as a JSON object."

    try:
        age = int(data["age"])
        height_cm = float(data["height_cm"])
        weight_kg = float(data["weight_kg"])
        sex = data["sex"]
        activity_level = data["activity_level"]
    except (KeyError, TypeError, ValueError):
        return None, "Provide valid age, height, weight, sex, and activity level."

    if not 15 <= age <= 100:
        return None, "Age must be between 15 and 100."
    if not 100 <= height_cm <= 250:
        return None, "Height must be between 100 and 250 cm."
    if not 30 <= weight_kg <= 300:
        return None, "Weight must be between 30 and 300 kg."
    if sex not in ("male", "female"):
        return None, "Sex must be male or female for this BMR estimate."
    if activity_level not in ACTIVITY_FACTORS:
        return None, "Choose a valid activity level."

    # Mifflin-St Jeor estimate; this is not a clinical measurement.
    sex_adjustment = 5 if sex == "male" else -161
    bmr = 10 * weight_kg + 6.25 * height_cm - 5 * age + sex_adjustment
    bmi = weight_kg / ((height_cm / 100) ** 2)
    daily_calories = bmr * ACTIVITY_FACTORS[activity_level]
    return {
        "bmi": round(bmi, 1),
        "bmi_category": bmi_category(bmi),
        "bmr_kcal": int(bmr + 0.5),
        "daily_calories_kcal": int(daily_calories + 0.5),
    }, None


@app.get("/api/health")
def health():
    return jsonify({"status": "ok", "service": "FITLIFE API"})


@app.post("/api/body-analysis")
def body_analysis():
    metrics, error = calculate_body_metrics(request.get_json(silent=True))
    if error:
        return jsonify({"error": error}), 400

    return jsonify(
        {
            **metrics,
            "note": "Estimates only; BMI and calorie equations do not replace professional advice.",
        }
    )


@app.post("/api/goal-targets")
def goal_targets():
    data = request.get_json(silent=True)
    metrics, error = calculate_body_metrics(data)
    if error:
        return jsonify({"error": error}), 400

    current_physique = data.get("current_physique")
    target_physique = data.get("target_physique")
    goal_focus = data.get("goal_focus")
    if not isinstance(current_physique, str) or current_physique not in PHYSIQUE_TYPES:
        return jsonify({"error": "Choose a valid current physique description."}), 400
    if not isinstance(target_physique, str) or target_physique not in (
        "lean",
        "athletic",
        "muscular",
        "general_fitness",
    ):
        return jsonify({"error": "Choose a valid target physique."}), 400
    if not isinstance(goal_focus, str) or goal_focus not in (*GOAL_PLANS, "auto"):
        return jsonify({"error": "Choose a valid fitness goal."}), 400

    age = int(data["age"])
    maintenance_calories = metrics["daily_calories_kcal"]
    if goal_focus == "auto":
        if target_physique == "lean":
            selected_goal = "maintain" if current_physique == "lean" else "fat_loss"
        elif target_physique == "muscular":
            selected_goal = "maintain" if current_physique == "muscular" else "muscle_gain"
        elif target_physique == "athletic":
            selected_goal = "maintain" if current_physique == "athletic" else "recomposition"
        else:
            selected_goal = "maintain"
    else:
        selected_goal = goal_focus

    applied_goal = "maintain" if age < 18 else selected_goal
    plan = GOAL_PLANS[applied_goal]
    daily_calories = max(
        metrics["bmr_kcal"],
        maintenance_calories + plan["calorie_adjustment"],
    )
    targets = {
        "protein_g": int((daily_calories * plan["protein"] / 4) + 0.5),
        "carbs_g": int((daily_calories * plan["carbs"] / 4) + 0.5),
        "fats_g": int((daily_calories * plan["fats"] / 9) + 0.5),
        "fiber_g": max(25, int((daily_calories / 1000 * 14) + 0.5)),
    }

    note = (
        "Estimated starting targets only. Adjust based on your needs and consult a qualified "
        "health professional for personalized advice."
    )
    if age < 18:
        note = (
            "For users under 18, only estimated maintenance calories are shown; no weight-change "
            "adjustment is applied. Consult a qualified health professional for guidance."
        )

    return jsonify(
        {
            "current_physique": PHYSIQUE_TYPES[current_physique],
            "target_physique": target_physique.replace("_", " ").title(),
            "goal_focus": applied_goal,
            "goal_focus_label": GOAL_LABELS[applied_goal],
            "maintenance_calories_kcal": maintenance_calories,
            "daily_calories_kcal": daily_calories,
            "daily_targets": targets,
            "note": note,
        }
    )


@app.get("/api/workout-split")
def workout_split():
    try:
        days = int(request.args.get("days", ""))
    except ValueError:
        return jsonify({"error": "Days must be a whole number from 2 to 6."}), 400

    if days not in WORKOUT_SPLITS:
        return jsonify({"error": "Choose 2, 3, 4, 5, or 6 workout days."}), 400

    name, sessions = WORKOUT_SPLITS[days]
    return jsonify({"days": days, "name": name, "sessions": sessions})


if __name__ == "__main__":
    app.run(debug=True)
