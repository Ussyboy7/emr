import { describe, expect, it } from 'vitest';
import { mapDispenseHistoryGroup, type DispenseHistoryGroupPayload } from './dispense-history';

const group: DispenseHistoryGroupPayload = {
  id: 9463,
  prescription: 9463,
  prescription_id: 'RX-20261121-151223-2805',
  patient_name: 'Mr Akinsanya Adeshina Taofeek',
  patient_details: {
    id: 12,
    patient_id: 'PT-0012',
    age: 41,
    gender: 'male',
  },
  doctor_name: 'Sada Muhammed Ahmed',
  dispensed_by_name: 'Idowu Esther Adejoke',
  dispensing_started_at: '2026-11-21T15:16:00Z',
  first_dispensed_at: '2026-11-21T15:24:44Z',
  dispensed_at: '2026-11-21T15:24:44Z',
  status: 'Dispensed',
  substitutions: 1,
  prescription_lines: [
    {
      id: 101,
      medication_name: 'Panadol 500mg',
      quantity: '10.00',
      unit: 'tablet',
      dispensed_quantity: '10.00',
      status: 'Dispensed',
      superseded_at: null,
      dispenses: [
        {
          id: 1,
          dispense_id: 'DISP-20261121-152444-7777',
          medication_name: 'Panadol 500mg',
          prescribed_medication_name: 'Panadol 500mg',
          prescribed_unit: 'tablet',
          dispense_context: 'as_selected_brand',
          quantity: 10,
          unit: 'tablet',
          quantity_entry_mode: 'units',
          medication_pack_size: 10,
          dispensed_at: '2026-11-21T15:24:44Z',
        },
      ],
    },
    {
      id: 102,
      medication_name: 'Amoxil 500mg',
      quantity: '7.00',
      unit: 'capsule',
      dispensed_quantity: '0.00',
      status: 'Not dispensed',
      superseded_at: null,
      dispenses: [],
    },
  ],
  medications: [
    {
      id: 1,
      dispense_id: 'DISP-20261121-152444-7777',
      medication_name: 'Panadol 500mg',
      prescribed_medication_name: 'Panadol 500mg',
      prescribed_unit: 'tablet',
      dispense_context: 'substituted',
      quantity: 30,
      unit: 'tablet',
      quantity_entry_mode: 'units',
      medication_pack_size: 10,
      dispensed_at: '2026-11-21T15:24:44Z',
    },
    {
      id: 2,
      dispense_id: 'DISP-20261121-152444-6073',
      medication_name: 'Amoxil 500mg',
      prescribed_medication_name: 'Amoxil 500mg',
      prescribed_unit: 'capsule',
      dispense_context: 'as_selected_brand',
      quantity: 30,
      unit: 'capsule',
      quantity_entry_mode: 'units',
      medication_pack_size: 10,
      dispensed_at: '2026-11-21T15:24:44Z',
    },
  ],
};

describe('mapDispenseHistoryGroup', () => {
  it('uses the human prescription ID instead of the database primary key', () => {
    const record = mapDispenseHistoryGroup(group);

    expect(record.prescriptionId).toBe('RX-20261121-151223-2805');
    expect(record.prescriptionId).not.toBe('9463');
  });

  it('keeps every medication line in one prescription record', () => {
    const record = mapDispenseHistoryGroup(group);

    expect(record.medications).toHaveLength(2);
    expect(record.medications[0].dispensed).toBe('Panadol 500mg');
    expect(record.medications[1].dispensed).toBe('Amoxil 500mg');
    expect(record.substitutions).toBe(1);
  });

  it('maps prescribed lines with filled and unfilled quantities and states', () => {
    const record = mapDispenseHistoryGroup(group);

    expect(record.prescriptionLines).toHaveLength(2);
    expect(record.prescriptionLines[0]).toMatchObject({
      name: 'Panadol 500mg',
      prescribedQuantity: 10,
      dispensedQuantity: 10,
      status: 'Dispensed',
      dispenses: [{ dispensed: 'Panadol 500mg', quantity: 10 }],
    });
    expect(record.prescriptionLines[1]).toMatchObject({
      name: 'Amoxil 500mg',
      prescribedQuantity: 7,
      dispensedQuantity: 0,
      status: 'Not dispensed',
      dispenses: [],
    });
  });

  it('computes one wait time for the prescription', () => {
    const record = mapDispenseHistoryGroup(group);

    expect(record.waitTime).toBe('8 min');
  });
});
