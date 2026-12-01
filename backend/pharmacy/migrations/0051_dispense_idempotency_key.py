from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('pharmacy', '0050_prescription_presc_dispensed_idx'),
    ]

    operations = [
        migrations.AddField(
            model_name='dispense',
            name='idempotency_key',
            field=models.CharField(
                blank=True, max_length=64, null=True, unique=True
            ),
        ),
    ]
