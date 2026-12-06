# Add an explicit event category for user-confirmed CAD operations.
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("seie", "0001_initial"),
    ]

    operations = [
        migrations.AlterField(
            model_name="learningevent",
            name="event_type",
            field=models.CharField(
                choices=[
                    ("prediction", "AI prediction"),
                    ("operation", "CAD operation"),
                    ("correction", "User correction"),
                    ("approval", "User approval"),
                    ("rejection", "User rejection"),
                    ("calculation", "Calculation record"),
                    ("boq_mapping", "BOQ mapping"),
                    ("progress_update", "Progress update"),
                    ("bill_review", "Bill review"),
                ],
                max_length=24,
            ),
        ),
    ]
