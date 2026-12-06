from django.urls import path
from . import views

app_name = "seie"

urlpatterns = [
    path("health/", views.intelligence_health, name="health"),
    path("events/", views.learning_events, name="events"),
]
