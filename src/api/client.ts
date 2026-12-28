import type { FrisquetConnectAuth, AuthLogger } from "./auth.js";
import { redact } from "./auth.js";
import { BASE_URL, REQUEST_TIMEOUT_MS, SITE_PATH, USER_AGENT } from "./const.js";
import { ApiError, AuthenticationError, ServiceUnavailableError } from "./errors.js";
import {
  buildHotWaterModeRequest,
  buildZoneOrderRequest,
  type OrderRequest,
  type ZoneOrder,
} from "./orders.js";
import type { RequestPacer } from "./pacer.js";
import { siteSchema, type Site, type ZoneState } from "./types.js";

export type ClientOptions = {
  auth: FrisquetConnectAuth;
  pacer: RequestPacer;
  logger: AuthLogger;
  /** Injection seam for tests and for a scoped TLS agent, should one ever be needed. */
  fetchImpl?: typeof fetch;
};

type RequestInput = {
  method: "GET" | "POST";
  path: string;
  body?: string;
  contentType?: string;
};

export class FrisquetConnectClient {
  readonly #fetch: typeof fetch;

  constructor(private readonly options: ClientOptions) {
    this.#fetch = options.fetchImpl ?? fetch;
  }

  /** Full state for one boiler: zones, setpoints, outside probe, alarms. */
  async getSite(siteId: string): Promise<Site> {
    const path = SITE_PATH(siteId);
    const payload = await this.#request<unknown>({ method: "GET", path });

    const parsed = siteSchema.safeParse(payload);
    if (!parsed.success) {
      throw new ApiError(200, path, `unexpected response shape: ${parsed.error.message}`);
    }
    return parsed.data;
  }

  /** Apply a change to one zone. See api/orders.ts for the wire shape. */
  async sendZoneOrder(siteId: string, zone: ZoneState, order: ZoneOrder): Promise<void> {
    await this.#sendOrder(buildZoneOrderRequest(siteId, zone, order));
  }

  /** Select one of the site's `modes_ecs`. */
  async sendHotWaterMode(siteId: string, mode: number): Promise<void> {
    await this.#sendOrder(buildHotWaterModeRequest(siteId, mode));
  }

  async #sendOrder(request: OrderRequest): Promise<void> {
    await this.#request<unknown>({
      method: request.method,
      path: request.path,
      body: request.body,
      contentType: request.contentType,
    });
  }

  /**
   * One request, with a single re-login retry.
   *
   * The token has no advertised lifetime, so expiry is only ever discovered as
   * a 401. Retrying exactly once — after dropping the cached session — covers
   * that without the unbounded backoff loop 0.x had. A second 401 is a real
   * credential failure and must surface, not spin.
   */
  async #request<T>(input: RequestInput): Promise<T> {
    let response = await this.#send(input);

    if (response.status === 401 || response.status === 403) {
      this.options.logger.debug("Token rejected, signing in again");
      this.options.auth.invalidate();
      response = await this.#send(input);
    }

    if (response.status === 401 || response.status === 403) {
      throw new AuthenticationError(
        "Frisquet Connect rejected the session even after signing in again — check the credentials in the plugin config.",
      );
    }
    if (response.status >= 500 || response.status === 429) {
      throw new ServiceUnavailableError(response.status);
    }
    if (!response.ok) {
      throw new ApiError(response.status, input.path, await safeText(response));
    }
    if (response.status === 204) {
      return undefined as T;
    }

    const text = await response.text();
    if (text.length === 0) {
      return undefined as T;
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new ApiError(response.status, input.path, "response was not valid JSON");
    }
  }

  /**
   * The only place a URL is built, and the only place one is logged.
   *
   * The token is appended here — after awaiting it — so a retry naturally
   * carries the fresh one, and so every logged URL goes through `redact()`.
   */
  async #send(input: RequestInput): Promise<Response> {
    const token = await this.options.auth.getToken();
    const url = new URL(`${BASE_URL}${input.path}`);
    url.searchParams.set("token", token);

    const headers: Record<string, string> = {
      "user-agent": USER_AGENT,
      accept: "*/*",
    };
    if (input.contentType) {
      headers["content-type"] = input.contentType;
    }

    this.options.logger.debug(`${input.method} ${redact(url.toString())}`);

    return this.options.pacer.run(() =>
      this.#fetch(url, {
        method: input.method,
        headers,
        ...(input.body === undefined ? {} : { body: input.body }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    );
  }
}

/** Error bodies are best-effort context; failing to read one must not mask the status. */
const safeText = async (response: Response): Promise<string | undefined> => {
  try {
    return await response.text();
  } catch {
    return undefined;
  }
};
