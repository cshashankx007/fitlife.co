import unittest

from app import app


class FitnessApiTests(unittest.TestCase):
    def setUp(self):
        self.client = app.test_client()

    def test_body_analysis_returns_estimates(self):
        response = self.client.post(
            "/api/body-analysis",
            json={
                "age": 25,
                "sex": "male",
                "height_cm": 170,
                "weight_kg": 70,
                "activity_level": "moderate",
            },
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["bmi"], 24.2)
        self.assertEqual(response.json["bmr_kcal"], 1643)
        self.assertGreater(response.json["daily_calories_kcal"], response.json["bmr_kcal"])

    def test_body_analysis_rejects_out_of_range_weight(self):
        response = self.client.post(
            "/api/body-analysis",
            json={
                "age": 25,
                "sex": "male",
                "height_cm": 170,
                "weight_kg": 10,
                "activity_level": "moderate",
            },
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("Weight", response.json["error"])

    def test_goal_targets_use_selected_goal_and_return_macros(self):
        response = self.client.post(
            "/api/goal-targets",
            json={
                "age": 25,
                "sex": "male",
                "height_cm": 170,
                "weight_kg": 70,
                "activity_level": "moderate",
                "current_physique": "average",
                "target_physique": "lean",
                "goal_focus": "fat_loss",
            },
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["daily_calories_kcal"], 2246)
        self.assertEqual(response.json["daily_targets"]["protein_g"], 168)
        self.assertEqual(response.json["daily_targets"]["carbs_g"], 225)
        self.assertEqual(response.json["daily_targets"]["fats_g"], 75)
        self.assertGreaterEqual(response.json["daily_targets"]["fiber_g"], 25)
        self.assertEqual(response.json["target_physique"], "Lean")

    def test_goal_targets_keep_minors_at_maintenance(self):
        response = self.client.post(
            "/api/goal-targets",
            json={
                "age": 16,
                "sex": "female",
                "height_cm": 165,
                "weight_kg": 60,
                "activity_level": "moderate",
                "current_physique": "average",
                "target_physique": "lean",
                "goal_focus": "fat_loss",
            },
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json["daily_calories_kcal"],
            response.json["maintenance_calories_kcal"],
        )
        self.assertIn("under 18", response.json["note"])

    def test_goal_targets_infer_calories_from_target_physique(self):
        response = self.client.post(
            "/api/goal-targets",
            json={
                "age": 25,
                "sex": "male",
                "height_cm": 170,
                "weight_kg": 70,
                "activity_level": "moderate",
                "current_physique": "average",
                "target_physique": "muscular",
                "goal_focus": "auto",
            },
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["daily_calories_kcal"], 2746)
        self.assertEqual(response.json["goal_focus_label"], "Build muscle")

    def test_goal_targets_reject_invalid_physique(self):
        response = self.client.post(
            "/api/goal-targets",
            json={
                "age": 25,
                "sex": "male",
                "height_cm": 170,
                "weight_kg": 70,
                "activity_level": "moderate",
                "current_physique": [],
                "target_physique": "lean",
                "goal_focus": "fat_loss",
            },
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("physique", response.json["error"])

    def test_workout_split_returns_requested_number_of_days(self):
        response = self.client.get("/api/workout-split?days=4")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["name"], "Upper, Lower, Upper, Lower")
        self.assertEqual(len(response.json["sessions"]), 4)

    def test_workout_split_rejects_unsupported_days(self):
        response = self.client.get("/api/workout-split?days=7")
        self.assertEqual(response.status_code, 400)


if __name__ == "__main__":
    unittest.main()
