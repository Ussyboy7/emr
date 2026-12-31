"""Deduct Ward Care stock and save a usage record for a patient procedure."""
from decimal import Decimal, InvalidOperation

from django.db import transaction

from audit.services import AuditService
from .models import MedicationInventory, WardStockUsage

WARD_CARE_LOCATION = "Ward Care"


class WardStockUsageError(ValueError):
    """A ward stock line cannot be used."""


def to_quantity(value) -> Decimal:
    try:
        qty = Decimal(str(value))
    except (InvalidOperation, TypeError, ValueError):
        raise WardStockUsageError("Enter a valid quantity.")
    if qty <= 0:
        raise WardStockUsageError("Quantity must be more than 0.")
    return qty


def to_wasted_quantity(value) -> Decimal:
    if value in (None, ""):
        return Decimal("0")
    try:
        qty = Decimal(str(value))
    except (InvalidOperation, TypeError, ValueError):
        raise WardStockUsageError("Enter a valid wastage quantity.")
    if qty < 0:
        raise WardStockUsageError("Wastage cannot be less than 0.")
    return qty


def consume_ward_stock(
    *,
    inventory_item_id,
    quantity,
    wasted_quantity=0,
    wastage_reason="",
    user,
    patient,
    procedure=None,
    nursing_order=None,
    notes="",
    request=None,
):
    """Deduct one Ward Care batch and save the usage record.

    The batch loses the used quantity plus the wasted quantity.
    Call inside a transaction so the procedure and the deduction are saved
    together, or let this function open its own transaction.
    """
    qty = to_quantity(quantity)
    wasted = to_wasted_quantity(wasted_quantity)
    total = qty + wasted
    with transaction.atomic():
        try:
            item = (
                MedicationInventory.objects.select_for_update()
                .select_related("medication")
                .get(pk=inventory_item_id)
            )
        except (MedicationInventory.DoesNotExist, ValueError, TypeError):
            raise WardStockUsageError("Ward Care stock batch not found.")

        if (item.location or "").strip().lower() != WARD_CARE_LOCATION.lower():
            raise WardStockUsageError("This batch is not in Ward Care stock.")

        if item.quantity < total:
            raise WardStockUsageError(
                f"Not enough stock for {item.medication.name} batch "
                f"{item.batch_number}. Needed: {total} {item.unit}. "
                f"Available: {item.quantity} {item.unit}."
            )

        qty_before = item.quantity
        item.quantity = qty_before - total
        item.save(update_fields=["quantity", "updated_at"])

        usage = WardStockUsage.objects.create(
            medication=item.medication,
            inventory_item=item,
            patient=patient,
            procedure=procedure,
            nursing_order=nursing_order,
            location=item.location or WARD_CARE_LOCATION,
            location_clinic=item.location_clinic,
            quantity=qty,
            wasted_quantity=wasted,
            wastage_reason=(wastage_reason or "").strip()[:200],
            unit=item.unit or item.medication.unit or "",
            batch_number=item.batch_number,
            administered_by=user if getattr(user, "is_authenticated", False) else None,
            notes=notes or "",
        )

        waste_note = f" Wasted: {wasted} {usage.unit}." if wasted > 0 else ""
        AuditService.log_activity(
            user=user,
            action="update",
            object_type="medication_inventory",
            object_id=str(item.id),
            module="pharmacy",
            object_repr=f"Inventory {item.batch_number} - {item.medication.name}",
            description=(
                f"Ward stock used: {qty} {usage.unit} {item.medication.name} "
                f"(Batch: {item.batch_number}) for {patient.get_full_name()}"
                f"{waste_note}"
                + (
                    f" - Procedure {procedure.procedure_id}"
                    if procedure and procedure.procedure_id
                    else ""
                )
            ),
            old_values={"quantity": float(qty_before)},
            new_values={"quantity": float(item.quantity)},
            metadata={
                "stock_event": "ward_usage",
                "usage_id": usage.usage_id,
                "medication_id": item.medication_id,
                "batch_number": item.batch_number,
                "patient_id": patient.id,
                "procedure_id": procedure.id if procedure else None,
                "nursing_order_id": nursing_order.id if nursing_order else None,
                "quantity_used": float(qty),
                "wasted_quantity": float(wasted),
                "quantity_unit": usage.unit,
            },
            request=request,
        )

    return usage


def update_ward_usage(
    usage,
    *,
    user,
    quantity=None,
    wasted_quantity=None,
    wastage_reason=None,
    notes=None,
    request=None,
):
    """Edit a saved usage record and adjust the batch stock to match."""
    from django.utils import timezone

    with transaction.atomic():
        usage = (
            type(usage).objects.select_for_update()
            .select_related("medication", "patient", "inventory_item")
            .get(pk=usage.pk)
        )
        if usage.reversed_at:
            raise WardStockUsageError("This usage record is already undone.")

        old_qty = usage.quantity
        old_wasted = usage.wasted_quantity
        new_qty = to_quantity(quantity) if quantity is not None else old_qty
        new_wasted = (
            to_wasted_quantity(wasted_quantity)
            if wasted_quantity is not None
            else old_wasted
        )
        delta = (new_qty + new_wasted) - (old_qty + old_wasted)

        item = (
            MedicationInventory.objects.select_for_update()
            .select_related("medication")
            .get(pk=usage.inventory_item_id)
        )
        if delta > 0 and item.quantity < delta:
            raise WardStockUsageError(
                f"Not enough stock for {item.medication.name} batch "
                f"{item.batch_number}. Needed: {delta} {item.unit}. "
                f"Available: {item.quantity} {item.unit}."
            )

        qty_before = item.quantity
        if delta != 0:
            item.quantity = qty_before - delta
            item.save(update_fields=["quantity", "updated_at"])

        usage.quantity = new_qty
        usage.wasted_quantity = new_wasted
        if wastage_reason is not None:
            usage.wastage_reason = wastage_reason.strip()[:200]
        if notes is not None:
            usage.notes = notes
        usage.save(
            update_fields=["quantity", "wasted_quantity", "wastage_reason", "notes"]
        )

        AuditService.log_activity(
            user=user,
            action="update",
            object_type="medication_inventory",
            object_id=str(item.id),
            module="pharmacy",
            object_repr=f"Inventory {item.batch_number} - {item.medication.name}",
            description=(
                f"Ward stock usage edited: {usage.usage_id} - "
                f"{item.medication.name} (Batch: {item.batch_number}). "
                f"Used {old_qty} to {new_qty} {usage.unit}; "
                f"wasted {old_wasted} to {new_wasted} {usage.unit}."
            ),
            old_values={"quantity": float(qty_before)},
            new_values={"quantity": float(item.quantity)},
            metadata={
                "stock_event": "ward_usage_edit",
                "usage_id": usage.usage_id,
                "medication_id": item.medication_id,
                "batch_number": item.batch_number,
                "patient_id": usage.patient_id,
                "procedure_id": usage.procedure_id,
                "quantity_unit": usage.unit,
            },
            request=request,
        )

    return usage


def reverse_ward_usage(usage, *, user, request=None):
    """Undo a usage record and return its stock to the batch."""
    from django.utils import timezone

    with transaction.atomic():
        usage = (
            type(usage).objects.select_for_update()
            .select_related("medication", "patient", "inventory_item")
            .get(pk=usage.pk)
        )
        if usage.reversed_at:
            raise WardStockUsageError("This usage record is already undone.")

        return_qty = usage.quantity + usage.wasted_quantity
        item = (
            MedicationInventory.objects.select_for_update()
            .select_related("medication")
            .get(pk=usage.inventory_item_id)
        )
        qty_before = item.quantity
        item.quantity = qty_before + return_qty
        item.save(update_fields=["quantity", "updated_at"])

        usage.reversed_at = timezone.now()
        usage.reversed_by = user if getattr(user, "is_authenticated", False) else None
        usage.save(update_fields=["reversed_at", "reversed_by"])

        AuditService.log_activity(
            user=user,
            action="update",
            object_type="medication_inventory",
            object_id=str(item.id),
            module="pharmacy",
            object_repr=f"Inventory {item.batch_number} - {item.medication.name}",
            description=(
                f"Ward stock usage undone: {usage.usage_id} - "
                f"returned {return_qty} {usage.unit} {item.medication.name} "
                f"(Batch: {item.batch_number})."
            ),
            old_values={"quantity": float(qty_before)},
            new_values={"quantity": float(item.quantity)},
            metadata={
                "stock_event": "ward_usage_undo",
                "usage_id": usage.usage_id,
                "medication_id": item.medication_id,
                "batch_number": item.batch_number,
                "patient_id": usage.patient_id,
                "procedure_id": usage.procedure_id,
                "returned_quantity": float(return_qty),
                "quantity_unit": usage.unit,
            },
            request=request,
        )

    return usage
