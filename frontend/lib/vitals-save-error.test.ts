import { describe, expect, it } from 'vitest';
import { vitalsSaveErrorMessage } from './vitals-save-error';

describe('vitalsSaveErrorMessage', () => {
  it('turns a connection failure into actionable copy without infrastructure details', () => {
    const error = new Error(
      'Unable to connect to the API server at /api. Please ensure the backend is running on the correct port.',
    );
    error.name = 'NetworkError';

    const message = vitalsSaveErrorMessage(error);

    expect(message).toContain('Vitals were not saved');
    expect(message).toContain('network connection');
    expect(message).toContain('try again');
    expect(message).toContain('EMR support');
    expect(message).not.toMatch(/\/api|\bport\b|\bbackend\b|localhost|8001/i);
  });

  it('treats timeouts the same way as a lost connection', () => {
    const error = new Error('API request timed out after 60000ms');
    error.name = 'TimeoutError';

    expect(vitalsSaveErrorMessage(error)).toContain('could not reach the server');
  });

  it('keeps a validation message from the server intact', () => {
    const error = new Error('pulse: Ensure this value is less than 300.');

    expect(vitalsSaveErrorMessage(error)).toBe(
      'Vitals were not saved: pulse: Ensure this value is less than 300.',
    );
  });

  it('still says the vitals were not saved when there is no detail', () => {
    expect(vitalsSaveErrorMessage(undefined)).toBe('Vitals were not saved');
  });
});