import uuid
from django.conf import settings
from django.db import models


class LearningEvent(models.Model):
    """Auditable record of an AI proposal, engineer correction, or approval.

    Payload stores structured metadata only. Do not put PDF bytes, credentials,
    or other secrets in this field. Source references should point to an
    existing project file/entity, not contain a public download URL.
    """

    class EventType(models.TextChoices):
        PREDICTION = "prediction", "AI prediction"
        OPERATION = "operation", "CAD operation"
        CORRECTION = "correction", "User correction"
        APPROVAL = "approval", "User approval"
        REJECTION = "rejection", "User rejection"
        CALCULATION = "calculation", "Calculation record"
        BOQ_MAPPING = "boq_mapping", "BOQ mapping"
        PROGRESS_UPDATE = "progress_update", "Progress update"
        BILL_REVIEW = "bill_review", "Bill review"

    class ReviewStatus(models.TextChoices):
        PENDING = "pending", "Pending review"
        ACCEPTED = "accepted", "Accepted"
        REJECTED = "rejected", "Rejected"
        SUPERSEDED = "superseded", "Superseded"

    event_id = models.UUIDField(default=uuid.uuid4, unique=True, editable=False)
    event_type = models.CharField(max_length=24, choices=EventType.choices)
    task_type = models.CharField(max_length=64, db_index=True)
    project = models.ForeignKey(
        "home.Project", on_delete=models.SET_NULL, null=True, blank=True,
        related_name="seie_learning_events",
    )
    source_ref = models.CharField(max_length=255, blank=True, default="")
    entity_ref = models.CharField(max_length=128, blank=True, default="", db_index=True)
    correlation_id = models.UUIDField(null=True, blank=True, db_index=True)
    review_status = models.CharField(
        max_length=16, choices=ReviewStatus.choices,
        default=ReviewStatus.PENDING, db_index=True,
    )
    confidence = models.FloatField(null=True, blank=True)
    payload = models.JSONField(default=dict, blank=True)
    schema_version = models.PositiveSmallIntegerField(default=1)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL,
        null=True, blank=True, related_name="seie_learning_events",
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    reviewed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["task_type", "event_type", "created_at"]),
            models.Index(fields=["review_status", "created_at"]),
        ]

    def __str__(self):
        return f"{self.task_type}: {self.event_type} ({self.event_id})"
