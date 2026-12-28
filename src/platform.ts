import type {
  API,
  Characteristic,
  DynamicPlatformPlugin,
  Logging,
  PlatformAccessory,
  PlatformConfig,
  Service,
} from "homebridge";
import type { AuthLogger } from "./api/auth.js";
import { FrisquetConnectAuth } from "./api/auth.js";
import { FrisquetConnectClient } from "./api/client.js";
import { ORDER_SETTLE_MS } from "./api/const.js";
import { RequestPacer } from "./api/pacer.js";
import { parseSiteState, parseZoneState, type Site, type SiteRef } from "./api/types.js";
import { BoostAccessory } from "./accessories/boost-accessory.js";
import { HolidayAccessory } from "./accessories/holiday-accessory.js";
import { HotWaterAccessory } from "./accessories/hot-water-accessory.js";
import { OutsideTemperatureAccessory } from "./accessories/outside-temperature-accessory.js";
import { ThermostatAccessory } from "./accessories/thermostat-accessory.js";
import {
  ConfigError,
  collectDeprecations,
  parseConfig,
  type FrisquetConnectConfig,
} from "./config.js";
import { PLATFORM_NAME, PLUGIN_NAME } from "./settings.js";
import {
  accessoryIdFor,
  boostDeviceId,
  HOLIDAY_DEVICE_ID,
  HOT_WATER_DEVICE_ID,
  OUTSIDE_DEVICE_ID,
  OUTSIDE_DISPLAY_NAME,
} from "./util/identity.js";
import { AccessoryCategory } from "./util/mapping.js";

/**
 * Dynamic platform: discovers every heating zone on the boiler and keeps them
 * in sync with a poll loop.
 *
 * 0.x fetched on every HomeKit read behind a 10 s cache, so opening the Home
 * app fanned out into a request per characteristic. Here one poll fills every
 * accessory and reads are served from memory.
 */
export class FrisquetConnectPlatform implements DynamicPlatformPlugin {
  readonly Service: typeof Service;
  readonly Characteristic: typeof Characteristic;

  readonly #config: FrisquetConnectConfig | undefined;
  readonly #cached = new Map<string, PlatformAccessory>();
  readonly #zones = new Map<string, ThermostatAccessory>();

  readonly #boosts = new Map<string, BoostAccessory>();

  #hotWater: HotWaterAccessory | undefined;
  #holiday: HolidayAccessory | undefined;
  #outside: OutsideTemperatureAccessory | undefined;
  #outsideUuid: string | undefined;
  #client: FrisquetConnectClient | undefined;
  #siteId: string | undefined;
  #pollTimer: NodeJS.Timeout | undefined;
  #settleTimer: NodeJS.Timeout | undefined;
  #shuttingDown = false;

  constructor(
    readonly log: Logging,
    config: PlatformConfig,
    private readonly api: API,
  ) {
    this.Service = api.hap.Service;
    this.Characteristic = api.hap.Characteristic;

    for (const warning of collectDeprecations(config)) {
      this.log.warn(warning);
    }

    try {
      this.#config = parseConfig(config);
    } catch (error) {
      // A misconfigured platform must not take Homebridge down with it; log
      // clearly and stay dormant so the rest of the bridge keeps working.
      this.log.error(
        error instanceof ConfigError ? error.message : `Invalid configuration: ${String(error)}`,
      );
      return;
    }

    this.api.on("didFinishLaunching", () => {
      void this.#start();
    });
    this.api.on("shutdown", () => {
      this.#stop();
    });
  }

  /** Homebridge replays every cached accessory here before launch completes. */
  configureAccessory(accessory: PlatformAccessory): void {
    this.#cached.set(accessory.UUID, accessory);
  }

  get client(): FrisquetConnectClient {
    if (!this.#client) {
      throw new Error("Platform is not initialised");
    }
    return this.#client;
  }

  get options(): FrisquetConnectConfig {
    if (!this.#config) {
      throw new Error("Platform is not configured");
    }
    return this.#config;
  }

  get siteId(): string {
    if (!this.#siteId) {
      throw new Error("Site has not been resolved yet");
    }
    return this.#siteId;
  }

  /**
   * Re-read sooner than the next poll.
   *
   * Called by an accessory after a successful write so the boiler's echo lands
   * in HomeKit in seconds rather than minutes — otherwise an optimistic value
   * sits unconfirmed for a whole interval.
   */
  scheduleRefresh(delayMs: number = ORDER_SETTLE_MS): void {
    if (this.#shuttingDown || this.#settleTimer) {
      return;
    }
    this.#settleTimer = setTimeout(() => {
      this.#settleTimer = undefined;
      void this.#refresh();
    }, delayMs);
    this.#settleTimer.unref?.();
  }

  async #start(): Promise<void> {
    const config = this.#config;
    if (!config) {
      return;
    }

    const logger = this.#logger(config.debug);
    const pacer = new RequestPacer();
    const auth = new FrisquetConnectAuth({
      email: config.email,
      password: config.password,
      pacer,
      logger,
    });
    this.#client = new FrisquetConnectClient({ auth, pacer, logger });

    try {
      this.#siteId = await this.#resolveSiteId(auth);
      await this.#discover();
    } catch (error) {
      // A boiler that is unreachable at boot must not leave the platform dead:
      // the poll timer below is installed either way, so it recovers by itself.
      this.log.error(`Initial discovery failed: ${describe(error)}`);
      // The message alone rarely says where a HAP registration went wrong.
      if (error instanceof Error && error.stack) {
        this.log.debug(error.stack);
      }
      this.log.info("Will keep retrying on the normal poll interval.");
    }

    this.#pollTimer = setInterval(() => {
      void this.#refresh();
    }, config.pollIntervalMs);
    // Don't hold the event loop open for the sake of a poll timer.
    this.#pollTimer.unref?.();
  }

  #stop(): void {
    this.#shuttingDown = true;
    if (this.#pollTimer) {
      clearInterval(this.#pollTimer);
      this.#pollTimer = undefined;
    }
    if (this.#settleTimer) {
      clearTimeout(this.#settleTimer);
      this.#settleTimer = undefined;
    }
    for (const zone of this.#zones.values()) {
      zone.dispose();
    }
    for (const boost of this.#boosts.values()) {
      boost.dispose();
    }
    this.#hotWater?.dispose();
    this.#outside?.dispose();
  }

  /**
   * Which boiler to drive.
   *
   * 0.x hardcoded the first site and wrote the result back into the config
   * object. The id now lives here, and an account with several boilers is told
   * what to put in `siteId` instead of silently getting the first one.
   */
  async #resolveSiteId(auth: FrisquetConnectAuth): Promise<string> {
    const configured = this.#config?.siteId;
    const { sites } = await auth.getSession();

    if (configured) {
      if (sites.length > 0 && !sites.some((site) => site.identifiant_chaudiere === configured)) {
        this.log.warn(
          `Configured siteId "${configured}" is not on this account. Available: ${describeSites(sites)}`,
        );
      }
      return configured;
    }

    const first = sites[0];
    if (!first) {
      throw new Error("No boiler is associated with this Frisquet Connect account.");
    }
    if (sites.length > 1) {
      this.log.warn(
        `This account has ${sites.length} boilers and no 'siteId' is configured, so the first is used. Available: ${describeSites(sites)}`,
      );
    }
    return first.identifiant_chaudiere;
  }

  /** Reconcile the boiler against the accessories we have registered. */
  async #discover(): Promise<void> {
    const site = await this.client.getSite(this.siteId);
    const siteState = parseSiteState(site);
    const seen = new Set<string>();

    if (site.zones.length === 0) {
      this.log.warn("No heating zones found on this boiler.");
    }

    for (const zone of site.zones) {
      const uuid = this.api.hap.uuid.generate(accessoryIdFor(this.siteId, zone.identifiant));
      seen.add(uuid);
      this.#registerZone(uuid, site, zone.identifiant);
    }

    // The outside probe is optional hardware; absent T_EXT means no sensor.
    if (this.options.exposeOutsideTemperature && siteState.outsideTemperature !== undefined) {
      const uuid = this.api.hap.uuid.generate(accessoryIdFor(this.siteId, OUTSIDE_DEVICE_ID));
      seen.add(uuid);
      this.#registerOutside(uuid, site);
    }

    this.#registerExtras(site, seen);

    this.#pruneStale(seen);
  }

  #registerZone(uuid: string, site: Site, identifier: string): void {
    const zone = site.zones.find((candidate) => candidate.identifiant === identifier);
    if (!zone) {
      return;
    }

    const existing = this.#zones.get(uuid);
    if (existing) {
      existing.update(site, zone);
      return;
    }

    const state = parseZoneState(zone);
    const cached = this.#cached.get(uuid);
    if (cached) {
      this.log.info(`Restoring zone ${state.name}`);
      this.#stripLegacyServices(cached);
      this.#zones.set(uuid, new ThermostatAccessory(this, cached, site, zone));
      this.api.updatePlatformAccessories([cached]);
      return;
    }

    this.log.info(`Adding zone ${state.name}`);
    const accessory = new this.api.platformAccessory(
      state.name,
      uuid,
      AccessoryCategory.THERMOSTAT,
    );
    this.#zones.set(uuid, new ThermostatAccessory(this, accessory, site, zone));
    this.#publish(accessory);
    this.#cached.set(uuid, accessory);
  }

  /**
   * The opt-in accessories: boost, hot water and holiday mode.
   *
   * Once registered, one stays for as long as its option is on, even if the
   * boiler briefly stops reporting the feature. Pruning on a single odd poll
   * would cost the user its room, scenes and automations.
   */
  #registerExtras(site: Site, seen: Set<string>): void {
    const { exposeBoost, exposeHotWater, exposeHoliday } = this.options;
    const state = parseSiteState(site);

    for (const zone of exposeBoost ? site.zones : []) {
      const uuid = this.#uuidFor(boostDeviceId(zone.identifiant));
      if (!zone.boost_disponible && !this.#cached.has(uuid)) {
        this.log.debug(`Boost is not available for ${zone.nom ?? zone.identifiant}`);
        continue;
      }
      seen.add(uuid);
      const existing = this.#boosts.get(uuid);
      if (existing) {
        existing.update(zone);
        continue;
      }
      const name = `Boost ${zone.nom ?? zone.identifiant}`;
      this.#attach(uuid, name, AccessoryCategory.SWITCH, (accessory) => {
        this.#boosts.set(uuid, new BoostAccessory(this, accessory, site, zone));
      });
    }

    const hotWaterUuid = this.#uuidFor(HOT_WATER_DEVICE_ID);
    if (exposeHotWater && (state.hotWaterMode !== undefined || this.#cached.has(hotWaterUuid))) {
      seen.add(hotWaterUuid);
      if (this.#hotWater) {
        this.#hotWater.update(state);
      } else if (state.hotWaterModes.length > 0) {
        const modes = state.hotWaterModes.map((mode) => `${mode.id} = ${mode.name}`).join(", ");
        this.log.info(`Hot water modes reported by the boiler: ${modes}`);
        this.#attach(hotWaterUuid, "Eau chaude", AccessoryCategory.SWITCH, (accessory) => {
          this.#hotWater = new HotWaterAccessory(this, accessory, site);
        });
      }
    }

    if (exposeHoliday) {
      const uuid = this.#uuidFor(HOLIDAY_DEVICE_ID);
      seen.add(uuid);
      if (this.#holiday) {
        this.#holiday.update(state);
      } else {
        this.#attach(uuid, "Mode vacances", AccessoryCategory.SENSOR, (accessory) => {
          this.#holiday = new HolidayAccessory(this, accessory, state);
        });
      }
    }
  }

  #uuidFor(deviceId: string): string {
    return this.api.hap.uuid.generate(accessoryIdFor(this.siteId, deviceId));
  }

  /** Reuse the cached accessory or create one, then let `setup` wire it. */
  #attach(
    uuid: string,
    name: string,
    category: number,
    setup: (accessory: PlatformAccessory) => void,
  ): void {
    const cached = this.#cached.get(uuid);
    if (cached) {
      this.log.info(`Restoring ${cached.displayName}`);
      setup(cached);
      this.api.updatePlatformAccessories([cached]);
      return;
    }
    this.log.info(`Adding ${name}`);
    const accessory = new this.api.platformAccessory(name, uuid, category);
    setup(accessory);
    this.#publish(accessory);
    this.#cached.set(uuid, accessory);
  }

  /**
   * Register one accessory with the bridge, tolerating a failure.
   *
   * Discovery registers several accessories in a row, and a single one failing
   * must not cost the user the rest of them — before this was isolated, one
   * rejected zone meant no zones and no sensor at all.
   *
   * The "already bridged" case is called out separately because it is benign:
   * the accessory is live either way, so it is logged as debug rather than
   * surfaced as a failure. Homebridge 2.0.0-beta.71 produced it on every
   * registration — `Server` and `BridgeService` both subscribed to the same
   * `registerPlatformAccessories` event and the former delegated to the latter,
   * so each call ran twice. That is fixed as of 2.3.0-beta.1 and the branch no
   * longer fires, but it stays as a guard: it costs nothing, and being wrong
   * about it once already cost users their accessories.
   */
  #publish(accessory: PlatformAccessory): void {
    try {
      this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
    } catch (error) {
      const message = describe(error);
      if (message.includes("already bridged")) {
        this.log.debug(`${accessory.displayName} was already bridged: ${message}`);
        return;
      }
      this.log.warn(`Could not register ${accessory.displayName}: ${message}`);
    }
  }

  /**
   * Unregister one accessory from the bridge, tolerating a failure.
   *
   * The mirror of `#publish` and there for the same reason: pruning walks
   * several accessories in a row, and hap-nodejs throws outright when asked to
   * remove one the bridge does not hold. Letting that escape would abandon
   * every stale accessory after it — left in the cache, still in HomeKit, and
   * still being written to.
   */
  #unpublish(accessory: PlatformAccessory): void {
    try {
      this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
    } catch (error) {
      const message = describe(error);
      if (message.includes("Cannot find the bridged Accessory")) {
        this.log.debug(`${accessory.displayName} was already unbridged: ${message}`);
        return;
      }
      this.log.warn(`Could not remove ${accessory.displayName}: ${message}`);
    }
  }

  #registerOutside(uuid: string, site: Site): void {
    this.#outsideUuid = uuid;

    if (this.#outside) {
      this.#outside.update(site);
      return;
    }

    const cached = this.#cached.get(uuid);
    if (cached) {
      this.log.info("Restoring the outside temperature sensor");
      this.#stripLegacyServices(cached);
      this.#outside = new OutsideTemperatureAccessory(this, cached, site);
      this.api.updatePlatformAccessories([cached]);
      return;
    }

    this.log.info("Adding the outside temperature sensor");
    const accessory = new this.api.platformAccessory(
      OUTSIDE_DISPLAY_NAME,
      uuid,
      AccessoryCategory.SENSOR,
    );
    this.#outside = new OutsideTemperatureAccessory(this, accessory, site);
    this.#publish(accessory);
    this.#cached.set(uuid, accessory);
  }

  /**
   * Drop the fakegato history service from an accessory restored from <= 0.11.
   *
   * The plugin that backed it is gone, so without this the service lingers in
   * HomeKit forever — visible, inert, and impossible for the user to remove.
   */
  #stripLegacyServices(accessory: PlatformAccessory): void {
    // filter() first: removeService mutates accessory.services, so iterating it
    // live would skip entries.
    const legacy = accessory.services.filter(
      (service) => service.UUID === FAKEGATO_HISTORY_SERVICE_UUID,
    );
    for (const service of legacy) {
      this.log.info(`Removing the obsolete Eve history service from ${accessory.displayName}`);
      accessory.removeService(service);
    }
  }

  #pruneStale(seen: Set<string>): void {
    for (const [uuid, accessory] of this.#cached) {
      if (seen.has(uuid)) {
        continue;
      }
      this.log.info(`Removing stale accessory: ${accessory.displayName}`);
      this.#unpublish(accessory);

      // Local bookkeeping runs whether or not the bridge accepted the removal.
      // If it did not, the accessory is already gone from the bridge's point of
      // view, and keeping our own wrappers alive would only keep writing to it.
      this.#cached.delete(uuid);
      this.#zones.get(uuid)?.dispose();
      this.#zones.delete(uuid);

      // Also drop the live wrapper, or the next poll would keep pushing values
      // into an accessory Homebridge no longer knows about — which is what
      // happens the moment exposeOutsideTemperature is turned off.
      if (uuid === this.#outsideUuid) {
        this.#outside?.dispose();
        this.#outside = undefined;
        this.#outsideUuid = undefined;
      }
    }
  }

  /** Poll tick: re-read everything and push fresh values into HomeKit. */
  async #refresh(): Promise<void> {
    if (this.#shuttingDown || !this.#client) {
      return;
    }
    try {
      // Discovery is idempotent and also picks up a zone added in the app.
      await this.#discover();
    } catch (error) {
      this.log.debug(`Refresh failed: ${describe(error)}`);
    }
  }

  #logger(debug: boolean): AuthLogger {
    return {
      debug: (message) => {
        if (debug) {
          this.log.info(`[debug] ${message}`);
        } else {
          this.log.debug(message);
        }
      },
      info: (message) => this.log.info(message),
      warn: (message) => this.log.warn(message),
    };
  }
}

/** Eve's history service, added by fakegato-history in 0.x. */
const FAKEGATO_HISTORY_SERVICE_UUID = "E863F007-079E-48FF-8F27-9C2605A29F52";

const describe = (error: unknown): string =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error);

const describeSites = (sites: SiteRef[]): string =>
  sites.map((site) => `${site.identifiant_chaudiere} (${site.nom ?? "unnamed"})`).join(", ");
