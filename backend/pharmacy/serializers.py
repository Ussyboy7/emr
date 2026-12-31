"""
Serializers for the Pharmacy app.
"""

from decimal import Decimal

from rest_framework import serializers
from drf_spectacular.utils import extend_schema_field
from drf_spectacular.types import OpenApiTypes
from rest_framework.exceptions import ValidationError
from django.db import models
from .combo_utils import combo_component_names_from_display_name
from .units import infer_dose_unit, resolve_prescription_unit
from .models import (
    GenericMedication,
    Medication,
    MedicationInventory,
    Prescription,
    PrescriptionItem,
    Dispense,
    StockRequest,
    StockRequestItem,
    StockIssue,
    StockIssueLine,
    DispensaryReceiptLine,
    HodStockIssue,
    WardStockUsage,
)


class GenericMedicationSerializer(serializers.ModelSerializer):
    """Serializer for GenericMedication model."""

    def validate_atc_code(self, value):
        if value is None:
            return None
        if isinstance(value, str) and not value.strip():
            return None
        return value

    def validate(self, attrs):
        def infer_route(dosage_form: str) -> str:
            f = (dosage_form or "").strip().lower()
            if any(
                k in f
                for k in [
                    "tablet",
                    "capsule",
                    "syrup",
                    "suspension",
                    "powder",
                    "sachet",
                    "solution",
                ]
            ):
                return "Oral"
            if any(k in f for k in ["injection", "vial", "ampoule", "infusion"]):
                return "IV"
            if any(k in f for k in ["inhaler", "nebul"]):
                return "Inhalation"
            if any(k in f for k in ["cream", "ointment", "gel", "lotion"]):
                return "Topical"
            if "eye" in f or "ophthalmic" in f:
                return "Ophthalmic"
            if "ear" in f or "otic" in f:
                return "Otic"
            if "nasal" in f:
                return "Nasal"
            if "suppository" in f:
                return "Rectal"
            return "Oral"

        # Keep generic records as single variants (one strength, one form, one route).
        for field in ("strength", "dosage_form", "route"):
            raw = attrs.get(field)
            if not isinstance(raw, str):
                continue
            cleaned = " ".join(raw.strip().split())
            attrs[field] = cleaned
            if "," in cleaned:
                raise serializers.ValidationError(
                    {
                        field: f"Use a single {field} value per generic (no comma-separated lists)."
                    }
                )
        form_value = attrs.get("dosage_form")
        route_value = attrs.get("route")
        if isinstance(form_value, str) and form_value.strip():
            if not isinstance(route_value, str) or not route_value.strip():
                attrs["route"] = infer_route(form_value)
        unit_value = attrs.get("unit")
        if isinstance(form_value, str) and form_value.strip():
            if unit_value is None or (isinstance(unit_value, str) and not unit_value.strip()):
                attrs["unit"] = infer_dose_unit(form_value)
            elif (
                isinstance(unit_value, str)
                and unit_value.strip().lower() == "tablet"
                and infer_dose_unit(form_value) == "capsule"
            ):
                attrs["unit"] = "capsule"
        return attrs

    # Annotated by GenericMedicationViewSet.get_queryset(). Read-only so the
    # substitute picker can show which generics are actually dispensable.
    available_stock = serializers.FloatField(read_only=True, default=0)
    brand_count = serializers.IntegerField(read_only=True, default=0)

    class Meta:
        model = GenericMedication
        fields = "__all__"


class MedicationSerializer(serializers.ModelSerializer):
    """Serializer for Medication model."""

    generic = GenericMedicationSerializer(read_only=True)
    generic_id = serializers.PrimaryKeyRelatedField(
        queryset=GenericMedication.objects.all(),
        source="generic",
        write_only=True,
        required=False,
    )

    def validate(self, attrs):
        generic = attrs.get("generic") or getattr(self.instance, "generic", None)
        if not generic and not self.instance:
            raise serializers.ValidationError(
                {"detail": "generic_id is required for brand medications"}
            )
        # Enforce unique brand per generic gracefully
        name = attrs.get("name") or (self.instance and self.instance.name)
        if name and generic:
            qs = Medication.objects.filter(name=name, generic=generic)
            if self.instance:
                qs = qs.exclude(pk=self.instance.pk)
            if qs.exists():
                raise serializers.ValidationError(
                    {"detail": "Brand name must be unique per generic."}
                )
        # Enforce unique code gracefully
        code = attrs.get("code") or (self.instance and self.instance.code)
        if code:
            qs_code = Medication.objects.filter(code=code)
            if self.instance:
                qs_code = qs_code.exclude(pk=self.instance.pk)
            if qs_code.exists():
                raise serializers.ValidationError(
                    {"detail": "Medication code must be unique."}
                )
        # Keep units lowercase (including supply units such as piece, roll, or syringe).
        if "unit" in attrs:
            raw = (attrs.get("unit") or "").strip().lower()
            attrs["unit"] = raw or "tablet"
        return attrs

    class Meta:
        model = Medication
        fields = [
            "id",
            "name",
            "generic",
            "generic_id",
            "code",
            "unit",
            "strength",
            "form",
            "category",
            "manufacturer",
            "pack_size",
            "dispense_mode",
            "min_stock_level",
            "prescription_required",
            "description",
            "is_active",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["created_at", "updated_at"]


class StoreMedicationStockRowSerializer(MedicationSerializer):
    """Medication row with central-store aggregates (annotation fields)."""

    store_quantity = serializers.DecimalField(
        max_digits=14, decimal_places=2, read_only=True, coerce_to_string=False
    )
    nearest_expiry = serializers.DateField(read_only=True, allow_null=True)
    batch_count = serializers.IntegerField(read_only=True)

    class Meta(MedicationSerializer.Meta):
        fields = list(MedicationSerializer.Meta.fields) + [
            "store_quantity",
            "nearest_expiry",
            "batch_count",
        ]


class WardMedicationStockRowSerializer(StoreMedicationStockRowSerializer):
    """Ward medication row with stock totals across all batches at one location."""

    location_min_stock = serializers.DecimalField(
        max_digits=14, decimal_places=2, read_only=True, coerce_to_string=False
    )

    class Meta(StoreMedicationStockRowSerializer.Meta):
        fields = list(StoreMedicationStockRowSerializer.Meta.fields) + [
            "location_min_stock",
        ]


class MedicationInventorySerializer(serializers.ModelSerializer):
    """Serializer for MedicationInventory model."""

    medication_name = serializers.CharField(source="medication.name", read_only=True)
    received_by_name = serializers.SerializerMethodField()
    is_low_stock = serializers.BooleanField(read_only=True)
    is_expired = serializers.BooleanField(read_only=True)
    medication = MedicationSerializer(read_only=True)
    # Accept medication id for writes (required for creating inventory rows).
    medication_id = serializers.PrimaryKeyRelatedField(
        queryset=Medication.objects.all(),
        source="medication",
        write_only=True,
        required=True,
    )
    source_from_central_store = serializers.SerializerMethodField()

    @extend_schema_field(OpenApiTypes.STR)
    def get_received_by_name(self, obj):
        user = getattr(obj, "received_by", None)
        if not user:
            return None
        full = getattr(user, "get_full_name", lambda: "")() or ""
        return full.strip() or getattr(user, "username", None)

    @extend_schema_field(OpenApiTypes.STR)
    def get_source_from_central_store(self, obj):
        """When batch was received from Central Store, return request/issue info."""
        from .models import StockIssueLine

        line = (
            StockIssueLine.objects.filter(destination_inventory_item=obj)
            .select_related("issue", "issue__request")
            .first()
        )
        if not line or not line.issue:
            return None
        req = line.issue.request
        return {
            "request_id": req.request_id if req else None,
            "issue_id": line.issue.issue_id,
            "issued_at": line.issue.issued_at.isoformat()
            if line.issue.issued_at
            else None,
        }

    class Meta:
        model = MedicationInventory
        fields = [
            "id",
            "medication",
            "medication_id",
            "medication_name",
            "batch_number",
            "expiry_date",
            "quantity",
            "unit",
            "min_stock_level",
            "max_stock_level",
            "location",
            "supplier",
            "purchase_price",
            "received_at",
            "received_by",
            "received_by_name",
            "created_at",
            "updated_at",
            "is_low_stock",
            "is_expired",
            "source_from_central_store",
        ]
        read_only_fields = ["created_at", "updated_at", "received_by", "received_by_name"]


class DispensaryReceiptLineSerializer(serializers.ModelSerializer):
    """
    Serializer for Dispensary receipt lines, outputting a shape compatible with inventory list
    (so frontend can use the same transform). quantity is quantity_remaining.
    """

    medication = MedicationSerializer(read_only=True)
    medication_name = serializers.CharField(source="medication.name", read_only=True)
    received_by_name = serializers.SerializerMethodField()
    source_from_central_store = serializers.SerializerMethodField()
    supplier = serializers.SerializerMethodField()
    location_clinic_name = serializers.SerializerMethodField()

    @extend_schema_field(OpenApiTypes.STR)
    def get_location_clinic_name(self, obj):
        clinic = getattr(obj, 'location_clinic', None)
        if clinic:
            return clinic.name
        req = getattr(obj, 'request', None)
        req_clinic = getattr(req, 'location_clinic', None) if req else None
        return req_clinic.name if req_clinic else None

    @extend_schema_field(OpenApiTypes.STR)
    def get_received_by_name(self, obj):
        issue = getattr(obj, "issue", None)
        if not issue:
            return None
        user = getattr(issue, "issued_by", None)
        if not user:
            return None
        full = getattr(user, "get_full_name", lambda: "")() or ""
        return full.strip() or getattr(user, "username", None)

    @staticmethod
    def _resolve_source_location(obj):
        if obj.request and obj.request.from_location:
            return obj.request.from_location
        if obj.issue and obj.issue.request and obj.issue.request.from_location:
            return obj.issue.request.from_location
        return None

    @extend_schema_field(OpenApiTypes.STR)
    def get_source_from_central_store(self, obj):
        if not obj.issue:
            return None
        req = obj.request
        from_location = self._resolve_source_location(obj)
        return {
            "request_id": req.request_id if req else None,
            "issue_id": obj.issue.issue_id,
            "issued_at": obj.issue.issued_at.isoformat()
            if obj.issue.issued_at
            else None,
            "from_location": from_location,
        }

    @extend_schema_field(OpenApiTypes.STR)
    def get_supplier(self, obj):
        source_location = self._resolve_source_location(obj)
        if source_location:
            return source_location
        if obj.stock_issue_line and obj.stock_issue_line.source_inventory_item:
            return obj.stock_issue_line.source_inventory_item.supplier or ""
        return ""

    class Meta:
        model = DispensaryReceiptLine
        fields = [
            "id",
            "medication",
            "medication_name",
            "batch_number",
            "expiry_date",
            "quantity",
            "quantity_remaining",
            "received_at",
            "received_by_name",
            "request",
            "issue",
            "supplier",
            "source_from_central_store",
            "location_clinic_name",
        ]
        read_only_fields = [
            "quantity",
            "quantity_remaining",
            "received_at",
            "request",
            "issue",
        ]

    def to_representation(self, instance):
        data = super().to_representation(instance)
        # Expose quantity_remaining as quantity for inventory list compatibility
        data["quantity"] = float(instance.quantity_remaining)
        # Add unit and min_stock_level from medication for frontend
        med = instance.medication
        data["unit"] = getattr(med, "unit", "") or ""
        data["min_stock_level"] = float(getattr(med, "min_stock_level", 0) or 0)
        data["created_at"] = (
            instance.received_at.isoformat() if instance.received_at else None
        )
        data["updated_at"] = (
            instance.received_at.isoformat() if instance.received_at else None
        )
        return data


class PrescriptionItemSerializer(serializers.ModelSerializer):
    """Serializer for PrescriptionItem model."""

    medication_name = serializers.SerializerMethodField()
    medication_code = serializers.SerializerMethodField()
    medication_details = serializers.SerializerMethodField()
    dosage = serializers.SerializerMethodField()  # Legacy read alias for dose
    stock_dispensed_quantity = serializers.SerializerMethodField()
    stock_dispensed_unit = serializers.SerializerMethodField()
    can_split_combo = serializers.SerializerMethodField()
    combo_components = serializers.SerializerMethodField()
    prescribing_record_only = serializers.SerializerMethodField()
    substituted_by_name = serializers.SerializerMethodField()
    prescription = serializers.PrimaryKeyRelatedField(
        read_only=True
    )  # Make prescription read-only for nested writes

    generic = serializers.PrimaryKeyRelatedField(
        queryset=GenericMedication.objects.all(), required=True
    )
    medication = serializers.PrimaryKeyRelatedField(
        queryset=Medication.objects.all(), required=False, allow_null=True
    )

    def to_internal_value(self, data):
        # Backward compatibility: accept legacy 'dosage' input and map to 'dose'
        if isinstance(data, dict) and "dose" not in data and "dosage" in data:
            data = dict(data)
            data["dose"] = data.get("dosage")
        return super().to_internal_value(data)

    def validate(self, attrs):
        generic = attrs.get("generic") or getattr(self.instance, "generic", None)
        medication = (
            attrs.get("medication")
            if "medication" in attrs
            else getattr(self.instance, "medication", None)
        )

        # Generic is required
        if not generic:
            raise serializers.ValidationError("Generic medication is required.")

        # If a brand medication is provided, it must belong to the selected generic
        if medication and medication.generic_id != generic.id:
            raise serializers.ValidationError(
                {"medication": "Selected brand does not belong to selected generic."}
            )

        # Auto-fill metadata from selected medication/generic when omitted
        def _is_blank(value):
            return value is None or (isinstance(value, str) and not value.strip())

        if _is_blank(attrs.get("unit")):
            attrs["unit"] = resolve_prescription_unit(
                unit=None,
                dosage_form=attrs.get("dosage_form")
                or getattr(generic, "dosage_form", None)
                or getattr(medication, "form", None),
                generic_unit=getattr(generic, "unit", None),
                medication_unit=getattr(medication, "unit", None),
            )
        else:
            attrs["unit"] = resolve_prescription_unit(
                unit=attrs.get("unit"),
                dosage_form=attrs.get("dosage_form")
                or getattr(generic, "dosage_form", None)
                or getattr(medication, "form", None),
                generic_unit=getattr(generic, "unit", None),
                medication_unit=getattr(medication, "unit", None),
            )
        if _is_blank(attrs.get("dosage_form")):
            attrs["dosage_form"] = (
                getattr(medication, "form", None)
                or getattr(generic, "dosage_form", None)
                or ""
            )
        if _is_blank(attrs.get("strength")):
            attrs["strength"] = (
                getattr(medication, "strength", None)
                or getattr(generic, "strength", None)
                or ""
            )
        if _is_blank(attrs.get("route")):
            attrs["route"] = getattr(generic, "route", None) or ""

        return attrs

    @extend_schema_field(OpenApiTypes.STR)
    def get_medication_name(self, obj):
        """Get medication name safely (Brand or Generic)."""
        try:
            if obj.medication:
                return obj.medication.name
            if obj.generic:
                return obj.generic.name
            return None
        except (AttributeError, TypeError):
            return None

    @extend_schema_field(OpenApiTypes.STR)
    def get_medication_code(self, obj):
        """Get medication code safely."""
        try:
            if obj.medication:
                return obj.medication.code
            # Generics don't have a stock code, but maybe ATC?
            if obj.generic:
                return obj.generic.atc_code
            return None
        except (AttributeError, TypeError):
            return None

    @extend_schema_field(OpenApiTypes.STR)
    def get_medication_details(self, obj):
        """Get medication details including current stock (from dispensary)."""
        try:
            if obj.medication:
                medication = obj.medication
                from .models import DispensaryReceiptLine
                from django.db.models import Sum

                dispensary_stock = (
                    DispensaryReceiptLine.objects.filter(
                        medication=medication
                    ).aggregate(total=Sum("quantity_remaining"))["total"]
                    or 0
                )

                return {
                    "id": getattr(medication, "id", None),
                    "name": getattr(medication, "name", None),
                    "code": getattr(medication, "code", None),
                    "current_stock": float(dispensary_stock),
                    "unit": getattr(medication, "unit", None),
                    "strength": getattr(medication, "strength", None),
                    "form": getattr(medication, "form", None),
                    "pack_size": getattr(medication, "pack_size", None),
                    "dispense_mode": getattr(medication, "dispense_mode", None),
                    "type": "brand",
                    "medication_id": getattr(
                        medication, "id", None
                    ),  # Include medication_id for reference
                }
            elif obj.generic:
                generic = obj.generic
                return {
                    "id": generic.id,
                    "name": generic.name,
                    "code": generic.atc_code,
                    "unit": generic.dosage_form,  # Approximate
                    "strength": generic.strength,
                    "form": generic.dosage_form,
                    "type": "generic",
                    "generic_id": generic.id,  # Include generic_id for frontend detection
                }
            return None
        except (AttributeError, TypeError, ValueError):
            return None

    @extend_schema_field(OpenApiTypes.STR)
    def get_dosage(self, obj):
        return getattr(obj, "dose", "") or ""

    @extend_schema_field(OpenApiTypes.STR)
    def get_stock_dispensed_quantity(self, obj):
        try:
            total = 0.0
            for d in obj.dispenses.all():
                total += float(getattr(d, "quantity", 0) or 0)
            return total
        except (AttributeError, TypeError, ValueError):
            return 0.0

    @extend_schema_field(OpenApiTypes.STR)
    def get_stock_dispensed_unit(self, obj):
        try:
            if obj.medication and getattr(obj.medication, "unit", None):
                return obj.medication.unit
            first = obj.dispenses.all().first()
            if first and getattr(first, "unit", None):
                return first.unit
            return obj.unit
        except (AttributeError, TypeError, ValueError):
            return obj.unit if getattr(obj, "unit", None) else ""

    def _combo_components_from_name(self, name: str):
        return combo_component_names_from_display_name(name)

    @extend_schema_field(OpenApiTypes.STR)
    def get_combo_components(self, obj):
        generic_name = getattr(getattr(obj, "generic", None), "name", "") or ""
        components = self._combo_components_from_name(generic_name)
        return components if len(components) > 1 else []

    @extend_schema_field(OpenApiTypes.STR)
    def get_can_split_combo(self, obj):
        if getattr(obj, "superseded_at", None):
            return False
        if getattr(obj, "substituted_at", None):
            # The dispensed product is no longer the combination.
            return False
        if obj.medication_id and obj.generic_id:
            medication_generic_id = getattr(obj.medication, "generic_id", None)
            if medication_generic_id and medication_generic_id != obj.generic_id:
                return False
        if getattr(obj, "is_dispensed", False):
            return False
        if float(getattr(obj, "dispensed_quantity", 0) or 0) > 0:
            return False
        return len(self.get_combo_components(obj)) > 1

    @extend_schema_field(OpenApiTypes.STR)
    def get_prescribing_record_only(self, obj):
        return bool(getattr(obj, "superseded_at", None))

    @extend_schema_field(OpenApiTypes.STR)
    def get_substituted_by_name(self, obj):
        user = getattr(obj, "substituted_by", None)
        if not user:
            return ""
        return user.get_full_name() or user.username

    class Meta:
        model = PrescriptionItem
        fields = [
            "id",
            "prescription",
            "medication",
            "generic",
            "medication_name",
            "medication_code",
            "medication_details",
            "quantity",
            "unit",
            "dosage_form",
            "strength",
            "dose",
            "dosage",
            "frequency",
            "duration",
            "route",
            "instructions",
            "dispensed_quantity",
            "stock_dispensed_quantity",
            "stock_dispensed_unit",
            "is_dispensed",
            "can_split_combo",
            "combo_components",
            "superseded_at",
            "superseded_split_into_ids",
            "prescribing_record_only",
            "substituted_from_name",
            "substituted_from_generic",
            "substitution_reason",
            "substitution_notes",
            "substituted_at",
            "substituted_by_name",
        ]
        read_only_fields = [
            "prescription",
            "superseded_at",
            "superseded_split_into_ids",
            "substituted_from_name",
            "substituted_from_generic",
            "substitution_reason",
            "substitution_notes",
            "substituted_at",
        ]


class PrescriptionSerializer(serializers.ModelSerializer):
    """Serializer for Prescription model."""

    patient_name = serializers.SerializerMethodField()
    patient_details = serializers.SerializerMethodField()
    visit_details = serializers.SerializerMethodField()
    doctor_name = serializers.SerializerMethodField()
    medications = PrescriptionItemSerializer(many=True, read_only=True)
    # Allow medications to be written during creation
    items = PrescriptionItemSerializer(many=True, write_only=True, required=False)
    icd10_diagnoses = serializers.SerializerMethodField()
    dispensed_by_name = serializers.SerializerMethodField()
    location_clinic_name = serializers.SerializerMethodField()
    dispense_lock = serializers.SerializerMethodField()
    merged_into_existing = serializers.BooleanField(read_only=True, required=False)

    @extend_schema_field(OpenApiTypes.STR)
    def get_location_clinic_name(self, obj):
        from common.order_location import order_location_clinic_name

        return order_location_clinic_name(obj)

    @extend_schema_field(OpenApiTypes.OBJECT)
    def get_dispense_lock(self, obj):
        from pharmacy.dispense_lock import lock_info

        request = self.context.get("request")
        user = getattr(request, "user", None) if request else None
        return lock_info(obj, request_user=user)

    @extend_schema_field(OpenApiTypes.STR)
    def get_dispensed_by_name(self, obj):
        latest_dispense = obj.dispenses.order_by("-dispensed_at").first()
        if latest_dispense and latest_dispense.dispensed_by:
            return latest_dispense.dispensed_by.get_full_name()
        return None

    @extend_schema_field(OpenApiTypes.STR)
    def get_patient_name(self, obj):
        """Get patient full name."""
        return obj.patient.get_full_name() if obj.patient else "Unknown Patient"

    @extend_schema_field(OpenApiTypes.STR)
    def get_patient_details(self, obj):
        """Get detailed patient information."""
        if not obj.patient:
            return {
                "id": None,
                "name": "Unknown Patient",
                "patient_id": "N/A",
                "age": None,
                "date_of_birth": None,
                "gender": "Unknown",
                "phone": None,
                "phone_number": None,
                "allergies": [],
            }

        patient = obj.patient

        # Parse allergies from text field (comma or newline separated)
        allergies_text = patient.allergies or ""
        allergies_list = [
            a.strip() for a in allergies_text.replace("\n", ",").split(",") if a.strip()
        ]

        return {
            "id": patient.id,
            "name": patient.get_full_name(),
            "patient_id": patient.patient_id,
            "age": patient.age,
            "age_display": patient.age_display,
            "date_of_birth": patient.date_of_birth,
            "gender": patient.gender,
            "phone": patient.phone,
            "phone_number": patient.phone,  # Alias for compatibility
            "division": patient.division,
            "employee_type": patient.employee_type,
            "location": patient.location,
            "photo": patient.photo.url if patient.photo else None,
            "allergies": allergies_list,
        }

    @extend_schema_field(OpenApiTypes.STR)
    def get_visit_details(self, obj):
        """Get visit details including clinic and location."""
        if not obj.visit:
            return None

        visit = obj.visit
        return {
            "id": visit.id,
            "visit_id": visit.visit_id,
            "visit_type": visit.visit_type,
            "clinic": visit.clinic,
            "location": visit.location,
            "visit_date": visit.created_at.date() if visit.created_at else None,
        }

    @extend_schema_field(OpenApiTypes.STR)
    def get_doctor_name(self, obj):
        """Get doctor full name."""
        return obj.doctor.get_full_name() if obj.doctor else None

    @extend_schema_field(OpenApiTypes.STR)
    def get_icd10_diagnoses(self, obj):
        from common.diagnosis_serialization import serialize_icd10_diagnoses_for_order

        return serialize_icd10_diagnoses_for_order(
            consultation_session=obj.consultation_session
            if getattr(obj, "consultation_session_id", None)
            else None,
            visit=obj.visit if getattr(obj, "visit_id", None) else None,
            patient=obj.patient,
        )

    def create(self, validated_data):
        """Create prescription with nested items, or append to an open pending RX."""
        from pharmacy.dispense_lock import find_mergeable_prescription
        from pharmacy.models import PrescriptionItem

        items_data = validated_data.pop("items", [])

        if not items_data:
            raise ValidationError(
                "At least one medication item is required for a prescription."
            )

        medication_ids = [
            item.get("medication") for item in items_data if item.get("medication")
        ]
        if len(medication_ids) != len(set(medication_ids)):
            raise ValidationError(
                "Duplicate medications are not allowed in the same prescription."
            )

        for item_data in items_data:
            medication_id = item_data.get("medication")
            quantity = item_data.get("quantity", 0)

            if medication_id and quantity > 0:
                from pharmacy.models import DispensaryReceiptLine

                available_stock = (
                    DispensaryReceiptLine.objects.filter(
                        medication_id=medication_id
                    ).aggregate(total=models.Sum("quantity_remaining"))["total"]
                    or 0
                )

                if available_stock < quantity:
                    raise ValidationError(
                        f"Insufficient inventory for medication {medication_id}. Available: {available_stock}, Requested: {quantity}"
                    )

        from common.order_location import apply_order_location_clinic

        request = self.context.get("request")
        user = getattr(request, "user", None) if request else None
        validated_data = apply_order_location_clinic(validated_data, user=user)

        patient = validated_data.get("patient")
        visit = validated_data.get("visit")
        session = validated_data.get("consultation_session")
        admission = validated_data.get("admission")
        merge_target = None
        if patient is not None:
            merge_target = find_mergeable_prescription(
                patient_id=getattr(patient, "pk", patient),
                visit_id=getattr(visit, "pk", visit) if visit else None,
                consultation_session_id=getattr(session, "pk", session) if session else None,
                admission_id=getattr(admission, "pk", admission) if admission else None,
            )

        if merge_target is not None:
            notes = (validated_data.get("notes") or "").strip()
            diagnosis = (validated_data.get("diagnosis") or "").strip()
            update_fields = []
            if notes:
                merge_target.notes = (
                    f"{merge_target.notes}\n{notes}".strip()
                    if merge_target.notes
                    else notes
                )
                update_fields.append("notes")
            if diagnosis and not merge_target.diagnosis:
                merge_target.diagnosis = diagnosis
                update_fields.append("diagnosis")
            if update_fields:
                merge_target.save(update_fields=update_fields)

            PrescriptionItem.objects.bulk_create(
                [
                    PrescriptionItem(prescription=merge_target, **item_data)
                    for item_data in items_data
                ]
            )
            merge_target.recalculate_status()
            merge_target.merged_into_existing = True
            return merge_target

        prescription = Prescription.objects.create(**validated_data)
        PrescriptionItem.objects.bulk_create(
            [
                PrescriptionItem(prescription=prescription, **item_data)
                for item_data in items_data
            ]
        )
        prescription.merged_into_existing = False
        return prescription

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["merged_into_existing"] = bool(
            getattr(instance, "merged_into_existing", False)
        )
        return data

    class Meta:
        model = Prescription
        fields = "__all__"
        read_only_fields = ["prescription_id", "prescribed_at", "created_at"]


class DispenseSerializer(serializers.ModelSerializer):
    """Serializer for Dispense model."""

    medication_name = serializers.CharField(source="medication.name", read_only=True)
    patient_name = serializers.CharField(
        source="prescription.patient.get_full_name", read_only=True
    )
    dispensed_by_name = serializers.CharField(
        source="dispensed_by.get_full_name", read_only=True, allow_null=True
    )
    prescription_details = PrescriptionSerializer(source="prescription", read_only=True)
    location_clinic_name = serializers.SerializerMethodField()
    prescribed_generic_name = serializers.SerializerMethodField()
    prescribed_medication_name = serializers.SerializerMethodField()
    prescribed_unit = serializers.SerializerMethodField()
    dispense_context = serializers.SerializerMethodField()
    medication_pack_size = serializers.SerializerMethodField(read_only=True)

    @extend_schema_field(OpenApiTypes.INT)
    def get_medication_pack_size(self, obj):
        if not obj.medication_id:
            return None
        return getattr(obj.medication, "pack_size", None)

    @extend_schema_field(OpenApiTypes.STR)
    def get_location_clinic_name(self, obj):
        from common.order_location import location_clinic_name, order_location_clinic_name

        name = location_clinic_name(obj)
        if name:
            return name
        if obj.prescription_id:
            return order_location_clinic_name(obj.prescription)
        return None

    @extend_schema_field(OpenApiTypes.STR)
    def get_prescribed_generic_name(self, obj):
        # No fallback: use immutable dispense-time snapshot only.
        return getattr(obj, "prescribed_generic_name_snapshot", "") or ""

    @extend_schema_field(OpenApiTypes.STR)
    def get_prescribed_medication_name(self, obj):
        # No fallback: use immutable dispense-time snapshot only.
        return getattr(obj, "prescribed_medication_name_snapshot", "") or ""

    @extend_schema_field(OpenApiTypes.STR)
    def get_prescribed_unit(self, obj):
        # No fallback: use immutable dispense-time snapshot only.
        return getattr(obj, "prescribed_unit_snapshot", "") or ""

    @extend_schema_field(OpenApiTypes.STR)
    def get_dispense_context(self, obj):
        """
        as_selected_brand: dispensed brand equals prescribed brand on item
        brand_selected_from_generic: item prescribed as generic, brand selected at dispense
        substituted: dispensed brand differs from prescribed brand on item
        """
        # No fallback inference from mutable prescription state.
        # Return exactly what was snapshotted at dispense-time.
        return getattr(obj, "dispense_context_snapshot", "") or ""

    class Meta:
        model = Dispense
        fields = "__all__"
        read_only_fields = ["dispense_id", "dispensed_at"]


class DispenseHistoryLineSerializer(serializers.ModelSerializer):
    """One dispensed medication line inside a grouped history record."""

    medication_name = serializers.CharField(source="medication.name", read_only=True)
    prescribed_generic_name = serializers.CharField(
        source="prescribed_generic_name_snapshot", read_only=True
    )
    prescribed_medication_name = serializers.CharField(
        source="prescribed_medication_name_snapshot", read_only=True
    )
    prescribed_unit = serializers.CharField(
        source="prescribed_unit_snapshot", read_only=True
    )
    dispense_context = serializers.CharField(
        source="dispense_context_snapshot", read_only=True
    )
    medication_pack_size = serializers.SerializerMethodField(read_only=True)

    @extend_schema_field(OpenApiTypes.INT)
    def get_medication_pack_size(self, obj):
        if not obj.medication_id:
            return None
        return getattr(obj.medication, "pack_size", None)

    class Meta:
        model = Dispense
        fields = [
            "id",
            "dispense_id",
            "medication_name",
            "prescribed_generic_name",
            "prescribed_medication_name",
            "prescribed_unit",
            "dispense_context",
            "quantity",
            "unit",
            "quantity_entry_mode",
            "medication_pack_size",
            "dispensed_at",
        ]


class DispenseHistoryPrescriptionLineSerializer(serializers.ModelSerializer):
    """Prescription line with its current issued quantity and dispense rows."""

    medication_name = serializers.SerializerMethodField()
    status = serializers.SerializerMethodField()
    dispenses = DispenseHistoryLineSerializer(
        source="history_dispenses", many=True, read_only=True
    )

    @extend_schema_field(OpenApiTypes.STR)
    def get_medication_name(self, obj):
        if obj.medication_id:
            return obj.medication.name
        if obj.generic_id:
            return obj.generic.name
        return "Medication"

    @extend_schema_field(OpenApiTypes.STR)
    def get_status(self, obj):
        if obj.superseded_at:
            return "Superseded"
        if obj.dispensed_quantity >= obj.quantity:
            return "Dispensed"
        if obj.dispensed_quantity > 0:
            return "Partially dispensed"
        return "Not dispensed"

    class Meta:
        model = PrescriptionItem
        fields = [
            "id",
            "medication_name",
            "quantity",
            "unit",
            "dispensed_quantity",
            "status",
            "superseded_at",
            "dispenses",
        ]


class StockRequestItemSerializer(serializers.ModelSerializer):
    medication_name = serializers.SerializerMethodField(read_only=True)
    generic_name = serializers.SerializerMethodField(read_only=True)
    medication_pack_size = serializers.SerializerMethodField(read_only=True)
    issued_lines = serializers.SerializerMethodField(read_only=True)

    @extend_schema_field(OpenApiTypes.STR)
    def get_medication_name(self, obj):
        if obj.medication:
            return obj.medication.name or ""
        return obj.medication_name_snapshot or ""

    @extend_schema_field(OpenApiTypes.STR)
    def get_generic_name(self, obj):
        if obj.generic:
            return obj.generic.name or ""
        med = obj.medication
        if med:
            return getattr(med.generic, "name", "") or med.generic_name or med.name or ""
        return obj.generic_name_snapshot or ""

    @extend_schema_field(OpenApiTypes.STR)
    def get_medication_pack_size(self, obj):
        return getattr(obj.medication, "pack_size", None) if obj.medication else None

    @extend_schema_field(OpenApiTypes.OBJECT)
    def get_issued_lines(self, obj):
        rows = []
        for line in obj.issue_lines.all():
            inv = line.source_inventory_item
            rows.append({
                "id": line.id,
                "medication": line.medication_id,
                "medication_name": line.medication.name if line.medication else "",
                "batch_number": inv.batch_number if inv else "",
                "expiry_date": inv.expiry_date.isoformat() if inv and inv.expiry_date else None,
                "quantity": float(line.quantity),
            })
        return rows

    class Meta:
        model = StockRequestItem
        fields = [
            "id",
            "request",
            "medication",
            "generic",
            "quantity",
            "fulfilled_quantity",
            "notes",
            "medication_name",
            "generic_name",
            "medication_pack_size",
            "issued_lines",
        ]
        read_only_fields = ["request"]

    def validate(self, attrs):
        generic = attrs.get("generic", getattr(self.instance, "generic", None))
        medication = attrs.get("medication", getattr(self.instance, "medication", None))
        if not generic and not medication:
            raise serializers.ValidationError(
                {"detail": "Select a generic medication or a medication brand."}
            )
        return attrs


class StockRequestSerializer(serializers.ModelSerializer):
    items = StockRequestItemSerializer(many=True)
    requested_by_name = serializers.SerializerMethodField(read_only=True)
    confirmed_by_name = serializers.SerializerMethodField(read_only=True)
    clinic_name = serializers.SerializerMethodField(read_only=True)

    @extend_schema_field(OpenApiTypes.STR)
    def get_requested_by_name(self, obj):
        return obj.requested_by.get_full_name() if obj.requested_by else ""

    @extend_schema_field(OpenApiTypes.STR)
    def get_confirmed_by_name(self, obj):
        return obj.confirmed_by.get_full_name() if obj.confirmed_by else ""

    @extend_schema_field(OpenApiTypes.STR)
    def get_clinic_name(self, obj):
        if obj.location_clinic_id:
            return obj.location_clinic.name
        return None

    class Meta:
        model = StockRequest
        fields = "__all__"
        read_only_fields = ["request_id", "created_at", "updated_at", "requested_by"]

    def create(self, validated_data):
        items_data = validated_data.pop("items", [])
        # Assign requester from context if available
        if "request" in self.context and self.context["request"].user.is_authenticated:
            validated_data["requested_by"] = self.context["request"].user

        request = StockRequest.objects.create(**validated_data)
        for item_data in items_data:
            StockRequestItem.objects.create(request=request, **item_data)
        return request


class StockIssueLineSerializer(serializers.ModelSerializer):
    medication_name = serializers.CharField(source="medication.name", read_only=True)
    medication_pack_size = serializers.SerializerMethodField(read_only=True)

    @extend_schema_field(OpenApiTypes.STR)
    def get_medication_pack_size(self, obj):
        return getattr(obj.medication, "pack_size", None) if obj.medication else None

    class Meta:
        model = StockIssueLine
        fields = [
            "id",
            "issue",
            "medication",
            "medication_name",
            "medication_pack_size",
            "source_inventory_item",
            "destination_inventory_item",
            "quantity",
        ]


class StockIssueSerializer(serializers.ModelSerializer):
    lines = StockIssueLineSerializer(many=True, read_only=True)
    issued_by_name = serializers.CharField(
        source="issued_by.get_full_name", read_only=True
    )
    request_id = serializers.SerializerMethodField(read_only=True)

    @extend_schema_field(OpenApiTypes.STR)
    def get_request_id(self, obj):
        return obj.request.request_id if obj.request else None

    class Meta:
        model = StockIssue
        fields = [
            "id",
            "issue_id",
            "request",
            "request_id",
            "issued_by",
            "issued_by_name",
            "issued_at",
            "notes",
            "lines",
        ]
        read_only_fields = ["issue_id", "issued_at", "issued_by"]


class WardStockUsageSerializer(serializers.ModelSerializer):
    """Saved ward stock usage record (read only)."""

    medication_name = serializers.CharField(source="medication.name", read_only=True)
    patient_name = serializers.CharField(
        source="patient.get_full_name", read_only=True
    )
    patient_patient_id = serializers.CharField(
        source="patient.patient_id", read_only=True
    )
    procedure_code = serializers.CharField(
        source="procedure.procedure_id", read_only=True, allow_null=True
    )
    nursing_order_code = serializers.CharField(
        source="nursing_order.order_id", read_only=True, allow_null=True
    )
    administered_by_name = serializers.SerializerMethodField()
    reversed_by_name = serializers.SerializerMethodField()
    is_reversed = serializers.SerializerMethodField()

    @extend_schema_field(OpenApiTypes.STR)
    def get_administered_by_name(self, obj):
        user = getattr(obj, "administered_by", None)
        if not user:
            return None
        full = getattr(user, "get_full_name", lambda: "")() or ""
        return full.strip() or getattr(user, "username", None)

    @extend_schema_field(OpenApiTypes.STR)
    def get_reversed_by_name(self, obj):
        user = getattr(obj, "reversed_by", None)
        if not user:
            return None
        full = getattr(user, "get_full_name", lambda: "")() or ""
        return full.strip() or getattr(user, "username", None)

    @extend_schema_field(OpenApiTypes.BOOL)
    def get_is_reversed(self, obj):
        return bool(getattr(obj, "reversed_at", None))

    class Meta:
        model = WardStockUsage
        fields = [
            "id",
            "usage_id",
            "medication",
            "medication_name",
            "inventory_item",
            "batch_number",
            "patient",
            "patient_name",
            "patient_patient_id",
            "procedure",
            "procedure_code",
            "nursing_order",
            "nursing_order_code",
            "location",
            "location_clinic",
            "quantity",
            "wasted_quantity",
            "wastage_reason",
            "unit",
            "administered_by",
            "administered_by_name",
            "administered_at",
            "notes",
            "reversed_at",
            "reversed_by",
            "reversed_by_name",
            "is_reversed",
        ]
        read_only_fields = fields


class WardStockUsageUpdateSerializer(serializers.Serializer):
    """Editable fields for a saved ward stock usage record."""

    quantity = serializers.DecimalField(
        max_digits=10, decimal_places=2, min_value=Decimal("0.01"), required=False
    )
    wasted_quantity = serializers.DecimalField(
        max_digits=10, decimal_places=2, min_value=Decimal("0"), required=False
    )
    wastage_reason = serializers.CharField(
        required=False, allow_blank=True, max_length=200
    )
    notes = serializers.CharField(required=False, allow_blank=True)


class HodStockIssueSerializer(serializers.ModelSerializer):
    medication_name = serializers.CharField(source="medication.name", read_only=True)
    issued_by_name = serializers.CharField(source="issued_by.get_full_name", read_only=True)
    medication_details = MedicationSerializer(source="medication", read_only=True)
    medication_pack_size = serializers.IntegerField(source="medication.pack_size", read_only=True)
    inventory_item_id = serializers.PrimaryKeyRelatedField(
        queryset=MedicationInventory.objects.all(),
        source="inventory_item",
        write_only=True,
        required=False,
        allow_null=True,
    )

    class Meta:
        model = HodStockIssue
        fields = [
            "id",
            "issue_id",
            "medication",
            "medication_name",
            "medication_details",
            "inventory_item",
            "inventory_item_id",
            "quantity",
            "quantity_entry_mode",
            "unit",
            "batch_number",
            "patient_name",
            "patient_mrn",
            "reason",
            "notes",
            "issued_by",
            "issued_by_name",
            "issued_at",
            "location_clinic",
            "medication_pack_size",
        ]
        read_only_fields = [
            "issue_id",
            "issued_at",
            "issued_by",
            "inventory_item",
            "batch_number",
            "unit",
            "medication_pack_size",
        ]

    def validate(self, attrs):
        medication = attrs.get("medication") or getattr(self.instance, "medication", None)
        quantity = attrs.get("quantity")
        if medication is not None and quantity is not None:
            from django.core.exceptions import ValidationError as DjangoValidationError

            from pharmacy.dispense_units import validate_inventory_units

            try:
                validate_inventory_units(
                    medication,
                    quantity,
                    attrs.get("quantity_entry_mode"),
                )
            except DjangoValidationError as exc:
                raise serializers.ValidationError({"quantity": exc.messages})
        return attrs
