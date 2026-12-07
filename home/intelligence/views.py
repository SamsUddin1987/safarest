import json
import uuid
from django.core.exceptions import ValidationError
from django.http import JsonResponse
from django.views.decorators.http import require_GET, require_POST
from django.views.decorators.csrf import csrf_protect, ensure_csrf_cookie
from django.db.models import Count
from .models import LearningEvent
from .services import record_learning_event

MAX_BODY_BYTES = 1_000_000
ALLOWED_EVENT_TYPES = {choice[0] for choice in LearningEvent.EventType.choices}


def _json_error(message, status=400):
    return JsonResponse({"ok": False, "error": message}, status=status)


@require_GET
@ensure_csrf_cookie
def intelligence_health(request):
    counts = LearningEvent.objects.values("event_type").annotate(total=Count("id"))
    return JsonResponse({
        "ok": True,
        "engine": "SAFAREST Intelligence Engine",
        "foundation_version": "0.3.0",
        "mode": "feedback_collection_only",
        "model_training_enabled": False,
        "events_total": LearningEvent.objects.count(),
        "events_by_type": {row["event_type"]: row["total"] for row in counts},
    })


@require_POST
@csrf_protect
def learning_events(request):
    if len(request.body) > MAX_BODY_BYTES:
        return _json_error("Request body exceeds 1 MB limit", 413)
    try:
        data = json.loads(request.body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return _json_error("Request must contain valid JSON")
    if not isinstance(data, dict):
        return _json_error("JSON body must be an object")

    event_type = data.get("event_type")
    task_type = data.get("task_type")
    payload = data.get("payload", {})
    if event_type not in ALLOWED_EVENT_TYPES:
        return _json_error("Unsupported event_type")
    if not isinstance(task_type, str) or not task_type.strip() or len(task_type) > 64:
        return _json_error("task_type must be a non-empty string up to 64 characters")
    if not isinstance(payload, dict):
        return _json_error("payload must be a JSON object")
    confidence = data.get("confidence")
    if confidence is not None:
        if isinstance(confidence, bool) or not isinstance(confidence, (int, float)) or not 0 <= confidence <= 1:
            return _json_error("confidence must be a number between 0 and 1")
    try:
        correlation_id = uuid.UUID(data["correlation_id"]) if data.get("correlation_id") else None
    except (ValueError, TypeError, AttributeError):
        return _json_error("correlation_id must be a valid UUID")

    project = None
    project_id = data.get("project_id")
    if project_id not in (None, ""):
        # Resolve only against the existing Project table; avoid accepting arbitrary objects.
        from home.models import Project
        try:
            project = Project.objects.get(pk=int(project_id))
        except (Project.DoesNotExist, ValueError, TypeError):
            return _json_error("project_id does not identify an existing project")

    user = request.user if getattr(request, "user", None) and request.user.is_authenticated else None
    event = record_learning_event(
        event_type=event_type,
        task_type=task_type.strip(),
        payload=payload,
        project=project,
        source_ref=str(data.get("source_ref", ""))[:255],
        entity_ref=str(data.get("entity_ref", ""))[:128],
        correlation_id=correlation_id,
        confidence=confidence,
        created_by=user,
    )
    return JsonResponse({
        "ok": True,
        "event_id": str(event.event_id),
        "review_status": event.review_status,
        "message": "Learning event stored. It has not trained or changed an AI model.",
    }, status=201)
