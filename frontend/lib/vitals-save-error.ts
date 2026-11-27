/**
 * Copy for a failed observation/vitals save.
 *
 * A nurse can act on a lost connection, but not on the API base URL or a port
 * number. Connection and timeout failures therefore get the same honest
 * ("not saved") message with concrete next steps; validation messages from the
 * server are passed through so the entry can be corrected.
 */
const CONNECTION_FAILURE_PATTERN =
  /unable to connect to the api server|failed to fetch|network ?error|api request timed out|load failed/i;

const CONNECTION_FAILURE_MESSAGE =
  'Vitals were not saved — the EMR could not reach the server. Check the network connection, then try again. If it still fails, contact EMR support.';

export function vitalsSaveErrorMessage(error: unknown): string {
  const err = error as { name?: string; message?: string } | null | undefined;
  const message = typeof err?.message === 'string' ? err.message.trim() : '';

  const isConnectionFailure =
    err?.name === 'NetworkError' ||
    err?.name === 'TimeoutError' ||
    CONNECTION_FAILURE_PATTERN.test(message);

  if (isConnectionFailure) {
    return CONNECTION_FAILURE_MESSAGE;
  }

  return `Vitals were not saved${message ? `: ${message}` : ''}`;
}