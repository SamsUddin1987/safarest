# Generated for the SAFAREST Intelligence Engine foundation.
import uuid
from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    initial = True
    dependencies = [
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
        ("home", "0005_rename_meta_sheet_config_data_remove_sheet_data_and_more"),
    ]
    operations = [
        migrations.CreateModel(
            name="LearningEvent",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("event_id", models.UUIDField(default=uuid.uuid4, editable=False, unique=True)),
                ("event_type", models.CharField(choices=[("prediction", "AI prediction"), ("correction", "User correction"), ("approval", "User approval"), ("rejection", "User rejection"), ("calculation", "Calculation record"), ("boq_mapping", "BOQ mapping"), ("progress_update", "Progress update"), ("bill_review", "Bill review")], max_length=24)),
                ("task_type", models.CharField(db_index=True, max_length=64)),
                ("source_ref", models.CharField(blank=True, default="", max_length=255)),
                ("entity_ref", models.CharField(blank=True, db_index=True, default="", max_length=128)),
                ("correlation_id", models.UUIDField(blank=True, db_index=True, null=True)),
                ("review_status", models.CharField(choices=[("pending", "Pending review"), ("accepted", "Accepted"), ("rejected", "Rejected"), ("superseded", "Superseded")], db_index=True, default="pending", max_length=16)),
                ("confidence", models.FloatField(blank=True, null=True)),
                ("payload", models.JSONField(blank=True, default=dict)),
                ("schema_version", models.PositiveSmallIntegerField(default=1)),
                ("created_at", models.DateTimeField(auto_now_add=True, db_index=True)),
                ("reviewed_at", models.DateTimeField(blank=True, null=True)),
                ("created_by", models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name="seie_learning_events", to=settings.AUTH_USER_MODEL)),
                ("project", models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name="seie_learning_events", to="home.project")),
            ],
            options={"ordering": ["-created_at"]},
        ),
        migrations.AddIndex(model_name="learningevent", index=models.Index(fields=["task_type", "event_type", "created_at"], name="seie_task_event_created_idx")),
        migrations.AddIndex(model_name="learningevent", index=models.Index(fields=["review_status", "created_at"], name="seie_review_created_idx")),
    ]
