import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { FrisquetConnectAuth, maskEmail, redact } from "../src/api/auth.js";
import { BASE_URL, LOGIN_PATH } from "../src/api/const.js";
import {
  AuthenticationError,
  MaintenanceError,
  ServiceUnavailableError,
} from "../src/api/errors.js";
import { RequestPacer } from "../src/api/pacer.js";
import loginFixture from "./fixtures/login.json" with { type: "json" };
import { createTestLogger } from "./helpers.js";
import { server } from "./msw-server.js";

const LOGIN_URL = `${BASE_URL}${LOGIN_PATH}`;

const makeAuth = (overrides: Partial<{ email: string; password: string }> = {}) => {
  const logger = createTestLogger();
  const auth = new FrisquetConnectAuth({
    email: "user@example.com",
    password: "secret",
    pacer: new RequestPacer(0),
    logger,
    ...overrides,
  });
  return { auth, logger };
};

describe("FrisquetConnectAuth", () => {
  it("posts the form the iOS app posts", async () => {
    let body = "";
    let appId: string | null = null;
    server.use(
      http.post(LOGIN_URL, async ({ request }) => {
        body = await request.text();
        appId = new URL(request.url).searchParams.get("app_id");
        return HttpResponse.json(loginFixture);
      }),
    );

    const { auth } = makeAuth();
    await auth.getToken();

    const form = new URLSearchParams(body);
    expect(form.get("email")).toBe("user@example.com");
    expect(form.get("password")).toBe("secret");
    expect(form.get("locale")).toBe("fr");
    expect(form.get("type_client")).toBe("IOS");
    // app_id is a query parameter, not part of the form.
    expect(appId).toBeTruthy();
  });

  it("returns the token and the account's boilers", async () => {
    server.use(http.post(LOGIN_URL, () => HttpResponse.json(loginFixture)));

    const { auth } = makeAuth();
    const session = await auth.getSession();

    expect(session.token).toHaveLength(32);
    expect(session.sites).toHaveLength(1);
  });

  it("caches the session so a second call makes no request", async () => {
    let calls = 0;
    server.use(
      http.post(LOGIN_URL, () => {
        calls += 1;
        return HttpResponse.json(loginFixture);
      }),
    );

    const { auth } = makeAuth();
    await auth.getToken();
    await auth.getToken();

    expect(calls).toBe(1);
  });

  it("de-duplicates concurrent sign-ins", async () => {
    // A poll tick and a handful of writes can all discover an expired token at
    // once; without sharing the in-flight login that becomes a login storm.
    let calls = 0;
    server.use(
      http.post(LOGIN_URL, async () => {
        calls += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return HttpResponse.json(loginFixture);
      }),
    );

    const { auth } = makeAuth();
    await Promise.all([auth.getToken(), auth.getToken(), auth.getToken()]);

    expect(calls).toBe(1);
  });

  it("signs in again after invalidate()", async () => {
    let calls = 0;
    server.use(
      http.post(LOGIN_URL, () => {
        calls += 1;
        return HttpResponse.json(loginFixture);
      }),
    );

    const { auth } = makeAuth();
    await auth.getToken();
    auth.invalidate();
    await auth.getToken();

    expect(calls).toBe(2);
  });

  it("reports rejected credentials as something the user can act on", async () => {
    server.use(http.post(LOGIN_URL, () => new HttpResponse(null, { status: 401 })));

    const { auth } = makeAuth();
    await expect(auth.getToken()).rejects.toThrow(AuthenticationError);
    await expect(auth.getToken()).rejects.toThrow(/email and password/);
  });

  it("treats a 5xx and a 429 as transient", async () => {
    server.use(http.post(LOGIN_URL, () => new HttpResponse(null, { status: 503 })));
    await expect(makeAuth().auth.getToken()).rejects.toThrow(ServiceUnavailableError);

    server.use(http.post(LOGIN_URL, () => new HttpResponse(null, { status: 429 })));
    await expect(makeAuth().auth.getToken()).rejects.toThrow(ServiceUnavailableError);
  });

  it("surfaces a maintenance window as its own error", async () => {
    server.use(
      http.post(LOGIN_URL, () =>
        HttpResponse.json({ ...loginFixture, maintenance_en_cours: true }),
      ),
    );
    await expect(makeAuth().auth.getToken()).rejects.toThrow(MaintenanceError);
  });

  it("fails loudly when the response shape changes", async () => {
    // Better a clear message here than `undefined` surfacing three layers away
    // inside an accessory.
    server.use(http.post(LOGIN_URL, () => HttpResponse.json({ unexpected: true })));
    await expect(makeAuth().auth.getToken()).rejects.toThrow(/shape/);
  });

  it("never writes the password into a log line", async () => {
    server.use(http.post(LOGIN_URL, () => HttpResponse.json(loginFixture)));

    const { auth, logger } = makeAuth({ password: "hunter2" });
    await auth.getToken();

    expect(logger.messages.join("\n")).not.toContain("hunter2");
  });
});

describe("redact", () => {
  it("hides the token, which travels as a query parameter", () => {
    // The API offers no header auth, so every logged URL has to pass through here.
    const url = "https://example.com/api/v1/sites/1?token=abcdef0123456789";
    expect(redact(url)).toBe("https://example.com/api/v1/sites/1?token=***");
  });

  it("hides a password and an app id too", () => {
    expect(redact("https://x/y?password=hunter2&app_id=abc")).toBe(
      "https://x/y?password=***&app_id=***",
    );
  });

  it("leaves everything else alone", () => {
    const url = "https://example.com/api/v1/sites/1?types[]=CHF";
    expect(redact(url)).toBe(url);
  });

  it("redacts a token that is not the first parameter", () => {
    expect(redact("https://x/y?a=1&token=secret&b=2")).toBe("https://x/y?a=1&token=***&b=2");
  });
});

describe("maskEmail", () => {
  it("keeps just enough to recognise the account", () => {
    expect(maskEmail("olivier@example.com")).toBe("o******@example.com");
  });

  it("does not crash on something that is not an address", () => {
    expect(maskEmail("nonsense")).toBe("***");
  });
});
