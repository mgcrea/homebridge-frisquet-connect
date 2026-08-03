/** Credentials rejected, or a re-login still came back unauthorised. Requires user action. */
export class AuthenticationError extends Error {
  override readonly name = "AuthenticationError";
}

/**
 * The upstream returned 5xx, or 429. Transient — back off and try the next poll.
 *
 * 429 belongs here rather than in `ApiError`: the Frisquet backend rate limits,
 * and treating a throttle as a hard failure would surface it to the user as a
 * broken accessory instead of a slow one.
 */
export class ServiceUnavailableError extends Error {
  override readonly name = "ServiceUnavailableError";
  constructor(readonly status: number) {
    super(`Frisquet Connect is unavailable (HTTP ${status})`);
  }
}

/** Any other non-2xx from the API, or a 2xx whose body did not match the schema. */
export class ApiError extends Error {
  override readonly name = "ApiError";
  constructor(
    readonly status: number,
    readonly path: string,
    body?: string,
  ) {
    super(`${path} failed with HTTP ${status}${body ? `: ${body.slice(0, 200)}` : ""}`);
  }
}

/** The API answered 200 with `maintenance_en_cours: true`. Nothing to do but wait. */
export class MaintenanceError extends Error {
  override readonly name = "MaintenanceError";
  constructor() {
    super("Frisquet Connect is in maintenance");
  }
}
