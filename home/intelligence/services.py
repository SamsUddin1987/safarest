"""Small service layer for recording SEIE feedback without training a model."""
from django.utils import timezone
from .models import LearningEvent


def record_learning_event(*, event_type, task_type, payload, **kwargs):
    """Persist one validated learning event. Model training is deliberately separate."""
    event = LearningEvent.objects.create(
        event_type=event_type,
        task_type=task_type,
        payload=payload,
        **kwargs,
    )
    return event


def review_learning_event(event, status, reviewer=None):
    if status not in {
        LearningEvent.ReviewStatus.ACCEPTED,
        LearningEvent.ReviewStatus.REJECTED,
        LearningEvent.ReviewStatus.SUPERSEDED,
    }:
        raise ValueError("Unsupported review status")
    event.review_status = status
    event.reviewed_at = timezone.now()
    if reviewer and reviewer.is_authenticated:
        event.created_by = event.created_by or reviewer
    event.save(update_fields=["review_status", "reviewed_at", "created_by"])
    return event
