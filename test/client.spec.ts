import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { FrisquetConnectAuth } from "../src/api/auth.js";
import { FrisquetConnectClient } from "../src/api/client.js";
import { BASE_URL, LOGIN_PATH, ORDER_PATH, SITE_PATH } from "../src/api/const.js";
import { ApiError, AuthenticationError, ServiceUnavailableError } from "../src/api/errors.js";
import { RequestPacer } from "../src/api/pacer.js";
import { parseZoneState, siteSchema } from "../src/api/types.js";
import loginFixture from "./fixtures/login.json" with { type: "json" };
import siteFixture from "./fixtures/site.json" with { type: "json" };
import { createTestLogger } from "./helpers.js";
import { server } from "./msw-server.js";

const SITE = "12345678901234";
const LOGIN_URL = `${BASE_URL}${LOGIN_PATH}`;
const SITE_URL = `${BASE_URL}${SITE_PATH(SITE)}`;
const ORDER_URL = `${BASE_URL}${ORDER_PATH(SITE)}`;

const withToken = (token: string) => ({ ...loginFixture, token });

const makeClient = () => {
  const logger = createTestLogger();
  const pacer = new RequestPacer(0);
  const auth = new FrisquetConnectAuth({
    email: "user@example.com",
    password: "secret",
    pacer,
    logger,
  });
  return { client: new FrisquetConnectClient({ auth, pacer, logger }), logger };
};

const zone = () => parseZoneState(siteSchema.parse(siteFixture).zones[0]!);

describe("FrisquetConnectClient.getSite", () => {
  it("sends the token as a query parameter", async () => {
    // The API has no header auth; the token rides on the URL.
    let seen: string | null = null;
    server.use(
      http.post(LOGIN_URL, () => HttpResponse.json(withToken("t".repeat(32)))),
      http.get(SITE_URL, ({ request }) => {
        seen = new URL(request.url).searchParams.get("token");
        return HttpResponse.json(siteFixture);
      }),
    );

    await makeClient().client.getSite(SITE);
    expect(seen).toBe("t".repeat(32));
  });

  it("identifies itself as the iOS app", async () => {
    let agent: string | null = null;
    server.use(
      http.post(LOGIN_URL, () => HttpResponse.json(loginFixture)),
      http.get(SITE_URL, ({ request }) => {
        agent = request.headers.get("user-agent");
        return HttpResponse.json(siteFixture);
      }),
    );

    await makeClient().client.getSite(SITE);
    expect(agent).toMatch(/Frisquet Connect/);
  });

  it("parses the payload into the schema", async () => {
    server.use(
      http.post(LOGIN_URL, () => HttpResponse.json(loginFixture)),
      http.get(SITE_URL, () => HttpResponse.json(siteFixture)),
    );

    const site = await makeClient().client.getSite(SITE);
    expect(site.zones).toHaveLength(2);
  });

  it("signs in again and retries once on a 401", async () => {
    // The token has no advertised lifetime, so expiry is only discovered here.
    let siteCalls = 0;
    const tokens: (string | null)[] = [];
    server.use(
      http.post(LOGIN_URL, () =>
        HttpResponse.json(
          withToken(siteCalls === 0 ? "old".padEnd(32, "0") : "new".padEnd(32, "0")),
        ),
      ),
      http.get(SITE_URL, ({ request }) => {
        tokens.push(new URL(request.url).searchParams.get("token"));
        siteCalls += 1;
        return siteCalls === 1
          ? new HttpResponse(null, { status: 401 })
          : HttpResponse.json(siteFixture);
      }),
    );

    const site = await makeClient().client.getSite(SITE);

    expect(siteCalls).toBe(2);
    expect(site.zones).toHaveLength(2);
    // The retry must carry the freshly-issued token, not the rejected one.
    expect(tokens[0]).not.toBe(tokens[1]);
  });

  it("gives up after a second 401 instead of looping", async () => {
    // 0.x retried forever with a backoff that grew to roughly 24 days.
    let siteCalls = 0;
    server.use(
      http.post(LOGIN_URL, () => HttpResponse.json(loginFixture)),
      http.get(SITE_URL, () => {
        siteCalls += 1;
        return new HttpResponse(null, { status: 401 });
      }),
    );

    await expect(makeClient().client.getSite(SITE)).rejects.toThrow(AuthenticationError);
    expect(siteCalls).toBe(2);
  });

  it("treats 5xx and 429 as transient", async () => {
    server.use(http.post(LOGIN_URL, () => HttpResponse.json(loginFixture)));

    server.use(http.get(SITE_URL, () => new HttpResponse(null, { status: 502 })));
    await expect(makeClient().client.getSite(SITE)).rejects.toThrow(ServiceUnavailableError);

    server.use(http.get(SITE_URL, () => new HttpResponse(null, { status: 429 })));
    await expect(makeClient().client.getSite(SITE)).rejects.toThrow(ServiceUnavailableError);
  });

  it("reports any other non-2xx as an ApiError naming the path", async () => {
    server.use(
      http.post(LOGIN_URL, () => HttpResponse.json(loginFixture)),
      http.get(SITE_URL, () => new HttpResponse("no such site", { status: 404 })),
    );

    await expect(makeClient().client.getSite(SITE)).rejects.toThrow(ApiError);
    await expect(makeClient().client.getSite(SITE)).rejects.toThrow(/sites/);
  });

  it("fails loudly when the response shape changes", async () => {
    server.use(
      http.post(LOGIN_URL, () => HttpResponse.json(loginFixture)),
      http.get(SITE_URL, () => HttpResponse.json({ zones: "not an array" })),
    );

    await expect(makeClient().client.getSite(SITE)).rejects.toThrow(/unexpected response shape/);
  });

  it("reports a non-JSON body rather than throwing a parse error", async () => {
    server.use(
      http.post(LOGIN_URL, () => HttpResponse.json(loginFixture)),
      http.get(SITE_URL, () => new HttpResponse("<html>maintenance</html>", { status: 200 })),
    );

    await expect(makeClient().client.getSite(SITE)).rejects.toThrow(/not valid JSON/);
  });

  it("never writes the token into a log line", async () => {
    // Every logged URL goes through redact(); this is the regression guard.
    server.use(
      http.post(LOGIN_URL, () => HttpResponse.json(withToken("s".repeat(32)))),
      http.get(SITE_URL, () => HttpResponse.json(siteFixture)),
    );

    const { client, logger } = makeClient();
    await client.getSite(SITE);

    expect(logger.messages.join("\n")).not.toContain("s".repeat(32));
    expect(logger.messages.join("\n")).toContain("token=***");
  });
});

describe("FrisquetConnectClient.sendZoneOrder", () => {
  it("posts the documented body", async () => {
    let body: unknown;
    server.use(
      http.post(LOGIN_URL, () => HttpResponse.json(loginFixture)),
      http.post(ORDER_URL, async ({ request }) => {
        body = await request.json();
        return new HttpResponse(null, { status: 200 });
      }),
    );

    await makeClient().client.sendZoneOrder(SITE, zone(), { comfortSetpoint: 205 });

    expect(body).toEqual([{ cle: "CONS_CONF_Z1", valeur: "205" }]);
  });

  it("sends JSON", async () => {
    let contentType: string | null = null;
    server.use(
      http.post(LOGIN_URL, () => HttpResponse.json(loginFixture)),
      http.post(ORDER_URL, ({ request }) => {
        contentType = request.headers.get("content-type");
        return new HttpResponse(null, { status: 204 });
      }),
    );

    await makeClient().client.sendZoneOrder(SITE, zone(), { selector: 6 });
    expect(contentType).toBe("application/json");
  });

  it("accepts an empty 204 without complaining", async () => {
    server.use(
      http.post(LOGIN_URL, () => HttpResponse.json(loginFixture)),
      http.post(ORDER_URL, () => new HttpResponse(null, { status: 204 })),
    );

    await expect(
      makeClient().client.sendZoneOrder(SITE, zone(), { selector: 6 }),
    ).resolves.toBeUndefined();
  });

  it("propagates a rejected order", async () => {
    server.use(
      http.post(LOGIN_URL, () => HttpResponse.json(loginFixture)),
      http.post(ORDER_URL, () => new HttpResponse("bad key", { status: 400 })),
    );

    await expect(makeClient().client.sendZoneOrder(SITE, zone(), { selector: 6 })).rejects.toThrow(
      ApiError,
    );
  });
});
