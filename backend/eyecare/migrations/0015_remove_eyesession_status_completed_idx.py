from django.db import migrations


class Migration(migrations.Migration):

    dependencies = [
        ("eyecare", "0014_eyeorder_clinic_diagnoses"),
    ]

    operations = [
        migrations.RemoveIndex(
            model_name="eyesession",
            name="eye_sess_status_completed_idx",
        ),
    ]
