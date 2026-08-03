import { APP_ID, BASE_URL, LOGIN_PATH, REQUEST_TIMEOUT_MS, USER_AGENT } from "./const.js";
import { AuthenticationError, MaintenanceError, ServiceUnavailableError } from "./errors.js";
import type { RequestPacer } from "./pacer.js";
import { loginResponseSchema, type SiteRef } from "./types.js";

export type AuthLogger = {
  debug(message: string): void;
  info(message: string): void;
  warn(message: string): void;
};

export type AuthOptions = {
  email: string;
  password: string;
  pacer: RequestPacer;
  logger: AuthLogger;
  /** Overridable so the probe can pin a different app build if one is needed. */
  appId?: string;
  fetchImpl?: typeof fetch;
};

export type Session = {
  token: string;
  /** The account's boilers, straight off the login response. */
  sites: SiteRef[];
};

/**
 * Session handling.
 *
 * Frisquet auth is one form POST that returns an opaque 32-character token —
 * no OAuth, no refresh token, and no advertised TTL. That shapes two decisions:
 *
 *  - There is no token store. Re-login is a single cheap request, so persisting
 *    a live credential to disk would add an attack surface and buy nothing.
 *  - Expiry is discovered, not predicted: the client retries once on a 401 and
 *    calls `invalidate()` first. Anything beyond that is a real auth failure.
 */
export class FrisquetConnectAuth {
  #session: Session | undefined;
  #inflight: Promise<Session> | undefined;

  readonly #fetch: typeof fetch;

  constructor(private readonly options: AuthOptions) {
    this.#fetch = options.fetchImpl ?? fetch;
  }

  async getToken(): Promise<string> {
    const { token } = await this.getSession();
    return token;
  }

  async getSession(): Promise<Session> {
    if (this.#session) {
      return this.#session;
    }
    // A poll tick and a handful of writes can all discover an expired token at
    // once. Sharing the in-flight login stops that becoming a login storm.
    this.#inflight ??= this.#login().finally(() => {
      this.#inflight = undefined;
    });
    return this.#inflight;
  }

  /** Drop the cached session so the next call logs in again. */
  invalidate(): void {
    this.#session = undefined;
  }

  async #login(): Promise<Session> {
    const url = new URL(`${BASE_URL}${LOGIN_PATH}`);
    url.searchParams.set("app_id", this.options.appId ?? APP_ID);

    this.options.logger.debug(`Signing in as ${maskEmail(this.options.email)}`);

    const body = new URLSearchParams({
      locale: "fr",
      email: this.options.email,
      password: this.options.password,
      type_client: "IOS",
    });

    const response = await this.options.pacer.run(() =>
      this.#fetch(url, {
        method: "POST",
        headers: {
          "user-agent": USER_AGENT,
          accept: "*/*",
          "content-type": "application/x-www-form-urlencoded",
        },
        body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    );

    if (response.status === 401 || response.status === 403) {
      throw new AuthenticationError(
        "Frisquet Connect rejected the credentials — check the email and password in the plugin config.",
      );
    }
    if (response.status >= 500 || response.status === 429) {
      throw new ServiceUnavailableError(response.status);
    }
    if (!response.ok) {
      throw new AuthenticationError(`Sign-in failed with HTTP ${response.status}`);
    }

    const parsed = loginResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
      // A shape change here should read as a clear message, not as `undefined`
      // surfacing three layers away inside an accessory.
      throw new AuthenticationError(
        `Sign-in response did not match the expected shape: ${parsed.error.message}`,
      );
    }
    if (parsed.data.maintenance_en_cours) {
      throw new MaintenanceError();
    }

    const session: Session = {
      token: parsed.data.token,
      sites: parsed.data.utilisateur.sites,
    };
    this.#session = session;
    this.options.logger.debug(`Signed in, ${session.sites.length} site(s) on the account`);
    return session;
  }
}

/**
 * Strip credentials from anything about to be logged.
 *
 * The token travels as a query parameter — the API offers no header auth — so
 * every URL that reaches a log line has to pass through here first.
 */
export const redact = (value: string): string =>
  value.replaceAll(/([?&](?:token|password|app_id)=)[^&\s]*/gi, "$1***");

/** `olivier@example.com` becomes `o******@example.com`. */
export const maskEmail = (email: string): string => {
  const at = email.indexOf("@");
  if (at <= 0) {
    return "***";
  }
  return `${email[0] ?? ""}${"*".repeat(Math.max(1, at - 1))}${email.slice(at)}`;
};
