# Grant Ward Stock and Drug Requests pages to nurse roles.

from django.db import migrations
from django.db.models import F

from permissions.role_permissions import normalize_role_permissions_list

NURSING_STOCK_PAGES = (
    "/nursing/inventory",
    "/nursing/requests",
)


def _merge_pages(existing, additions) -> list:
    pages = normalize_role_permissions_list(existing)
    seen = set(pages)
    for path in additions:
        if path not in seen:
            pages.append(path)
            seen.add(path)
    return pages


def _is_nurse_role(role) -> bool:
    if (role.type or "").lower() == "nurse":
        return True
    name = (role.name or "").strip().lower()
    return "nurse" in name or "nursing" in name


def add_nursing_ward_stock_pages(apps, schema_editor):
    Role = apps.get_model("permissions", "Role")
    UserRole = apps.get_model("permissions", "UserRole")
    User = apps.get_model("accounts", "User")

    changed_role_ids = []
    for role in Role.objects.all().iterator():
        if not _is_nurse_role(role):
            continue
        pages = normalize_role_permissions_list(role.permissions)
        merged = _merge_pages(pages, NURSING_STOCK_PAGES)
        if merged != pages:
            role.permissions = merged
            role.save(update_fields=["permissions"])
            changed_role_ids.append(role.id)

    if changed_role_ids:
        user_ids = list(
            UserRole.objects.filter(role_id__in=changed_role_ids)
            .values_list("user_id", flat=True)
            .distinct()
        )
        if user_ids:
            User.objects.filter(pk__in=user_ids).update(
                permissions_version=F("permissions_version") + 1
            )


class Migration(migrations.Migration):

    dependencies = [
        ("permissions", "0005_remove_retired_radiology_pages"),
        ("accounts", "0010_remove_user_users_clinic__d0f33b_idx_and_more"),
    ]

    operations = [
        migrations.RunPython(add_nursing_ward_stock_pages, migrations.RunPython.noop),
    ]
