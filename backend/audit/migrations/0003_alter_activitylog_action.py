from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('audit', '0002_alter_activitylog_action'),
    ]

    operations = [
        migrations.AlterField(
            model_name='activitylog',
            name='action',
            field=models.CharField(choices=[('create', 'Create'), ('read', 'Read'), ('update', 'Update'), ('delete', 'Delete'), ('login', 'Login'), ('logout', 'Logout'), ('export', 'Export'), ('import', 'Import'), ('verify', 'Verify'), ('approve', 'Approve'), ('reject', 'Reject'), ('merge', 'Merge'), ('promote', 'Promote'), ('convert_to_csr', 'Convert to CSR'), ('convert_to_employee', 'Convert to Employee')], db_index=True, max_length=20),
        ),
    ]
