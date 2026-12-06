import json
from django.test import TestCase, Client
from .models import LearningEvent


class IntelligenceFoundationTests(TestCase):
    def setUp(self):
        self.client = Client(enforce_csrf_checks=True)

    def test_health_endpoint_reports_collection_only_mode(self):
        response = self.client.get("/api/intelligence/health/")
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertTrue(body["ok"])
        self.assertEqual(body["mode"], "feedback_collection_only")
        self.assertFalse(body["model_training_enabled"])

    def test_event_requires_csrf_token(self):
        payload = {"event_type": "correction", "task_type": "pdf_arc_recognition", "payload": {"label": "ARC"}}
        response = self.client.post("/api/intelligence/events/", data=json.dumps(payload), content_type="application/json")
        self.assertEqual(response.status_code, 403)

    def test_event_is_saved_with_csrf_token(self):
        self.client.get("/api/intelligence/health/")
        token = self.client.cookies["csrftoken"].value
        payload = {
            "event_type": "correction",
            "task_type": "pdf_geometry_recognition",
            "entity_ref": "pdf-page-1-entity-22",
            "confidence": 0.72,
            "payload": {"predicted_class": "polyline", "corrected_class": "arc", "reviewed": True},
        }
        response = self.client.post(
            "/api/intelligence/events/", data=json.dumps(payload),
            content_type="application/json", HTTP_X_CSRFTOKEN=token,
        )
        self.assertEqual(response.status_code, 201)
        self.assertEqual(LearningEvent.objects.count(), 1)
        self.assertEqual(LearningEvent.objects.get().review_status, "pending")


    def test_cad_operation_event_is_saved(self):
        self.client.get("/api/intelligence/health/")
        token = self.client.cookies["csrftoken"].value
        payload = {
            "event_type": "operation",
            "task_type": "cad_move",
            "payload": {
                "operation": "move",
                "source": "cad_workspace",
                "entity_count": 2,
                "entity_types": {"line": 2},
                "metadata": {"dx": 10, "dy": 5, "dz": 0},
            },
        }
        response = self.client.post(
            "/api/intelligence/events/", data=json.dumps(payload),
            content_type="application/json", HTTP_X_CSRFTOKEN=token,
        )
        self.assertEqual(response.status_code, 201)
        event = LearningEvent.objects.get()
        self.assertEqual(event.event_type, "operation")
        self.assertEqual(event.task_type, "cad_move")
        self.assertEqual(event.payload["entity_count"], 2)

    def test_invalid_confidence_is_rejected(self):
        self.client.get("/api/intelligence/health/")
        token = self.client.cookies["csrftoken"].value
        payload = {"event_type": "prediction", "task_type": "symbol", "confidence": 1.5, "payload": {}}
        response = self.client.post(
            "/api/intelligence/events/", data=json.dumps(payload),
            content_type="application/json", HTTP_X_CSRFTOKEN=token,
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(LearningEvent.objects.count(), 0)
