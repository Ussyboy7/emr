from django.db import migrations


class Migration(migrations.Migration):

    dependencies = [
        ("physiotherapy", "0019_physioorder_clinic_diagnoses"),
    ]

    operations = [
        migrations.RemoveIndex(
            model_name="physiosession",
            name="physio_sess_status_completed_idx",
        ),
    ]
