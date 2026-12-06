from django.contrib import admin
from .models import LearningEvent


@admin.register(LearningEvent)
class LearningEventAdmin(admin.ModelAdmin):
    list_display = ("created_at", "event_type", "task_type", "review_status", "project", "entity_ref")
    list_filter = ("event_type", "task_type", "review_status", "created_at")
    search_fields = ("entity_ref", "source_ref", "task_type", "event_id")
    readonly_fields = ("event_id", "created_at", "reviewed_at")
    date_hierarchy = "created_at"
