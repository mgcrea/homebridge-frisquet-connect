import type { CharacteristicValue, PlatformAccessory, Service } from "homebridge";
import {
  MAX_TARGET_TEMPERATURE_C,
  MIN_TARGET_TEMPERATURE_C,
  TARGET_TEMPERATURE_STEP_C,
} from "../api/const.js";
import { applyZoneOrder, isNoopOrder, type ZoneOrder } from "../api/orders.js";
import {
  parseSiteState,
  parseZoneState,
  type Site,
  type SiteState,
  type Zone,
  type ZoneState,
} from "../api/types.js";
import type { FrisquetConnectPlatform } from "../platform.js";
import { MANUFACTURER } from "../settings.js";
import { WriteCoalescer } from "../util/coalesce.js";
import { serialNumberFor } from "../util/identity.js";
import {
  activeMode,
  describeZoneMode,
  quantizeTargetTemperature,
  selectorForTargetState,
  setpointFieldForMode,
  TargetHeatingCoolingState,
  TemperatureDisplayUnits,
  toCurrentHeatingCoolingState,
  toDecidegrees,
  toTargetHeatingCoolingState,
  withActiveSetpoint,
} from "../util/mapping.js";

/**
 * One heating zone as a HomeKit thermostat.
 *
 * Reads are served from the last poll rather than fetched, so the Home app is
 * instant. Writes are optimistic: local state moves immediately, the order is
 * merged into the next flush, and the following poll reconciles whatever the
 * boiler actually did.
 */
export class ThermostatAccessory {
  readonly #service: Service;
  readonly #writer: WriteCoalescer<ZoneOrder>;

  #site: SiteState;
  /** What HomeKit shows: moves optimistically as soon as a control is touched. */
  #zone: ZoneState;
  /** What the boiler holds, as far as we know: last poll plus accepted orders. */
  #reported: ZoneState;

  constructor(
    private readonly platform: FrisquetConnectPlatform,
    private readonly accessory: PlatformAccessory,
    site: Site,
    zone: Zone,
  ) {
    this.#site = parseSiteState(site);
    this.#zone = withActiveSetpoint(parseZoneState(zone), this.#site.onHoliday);
    this.#reported = this.#zone;

    const { Service, Characteristic } = this.platform;

    const information =
      this.accessory.getService(Service.AccessoryInformation) ??
      this.accessory.addService(Service.AccessoryInformation);
    information
      .setCharacteristic(Characteristic.Manufacturer, MANUFACTURER)
      .setCharacteristic(Characteristic.Model, this.#site.model)
      .setCharacteristic(
        Characteristic.SerialNumber,
        serialNumberFor(this.platform.siteId, this.#zone.identifier),
      );
    if (this.#site.firmware) {
      information.setCharacteristic(Characteristic.FirmwareRevision, this.#site.firmware);
    }

    this.#service =
      this.accessory.getService(Service.Thermostat) ??
      this.accessory.addService(Service.Thermostat, this.#zone.name);
    this.#service.setPrimaryService(true);

    this.#writer = new WriteCoalescer<ZoneOrder>(
      this.platform.options.writeDebounceMs,
      (order) => this.#send(order),
      (error) => {
        this.platform.log.error(`Failed to control ${this.#zone.name}: ${describe(error)}`);
      },
    );

    this.#configureThermostat();
    this.#pushToHomeKit();
  }

  get name(): string {
    return this.#zone.name;
  }

  update(site: Site, zone: Zone): void {
    this.#site = parseSiteState(site);
    this.#zone = withActiveSetpoint(parseZoneState(zone), this.#site.onHoliday);
    this.#reported = this.#zone;
    this.#pushToHomeKit();
  }

  dispose(): void {
    this.#writer.dispose();
  }

  #configureThermostat(): void {
    const { Characteristic } = this.platform;

    // A Frisquet zone heats or it does not; there is no cooling to offer.
    this.#service
      .getCharacteristic(Characteristic.CurrentHeatingCoolingState)
      .setProps({
        validValues: [TargetHeatingCoolingState.OFF, TargetHeatingCoolingState.HEAT],
      })
      .onGet(() => toCurrentHeatingCoolingState(this.#zone, this.#site));

    this.#service
      .getCharacteristic(Characteristic.TargetHeatingCoolingState)
      .setProps({
        // AUTO is the boiler's own schedule — the selector's default position.
        validValues: [
          TargetHeatingCoolingState.OFF,
          TargetHeatingCoolingState.HEAT,
          TargetHeatingCoolingState.AUTO,
        ],
      })
      .onGet(() => toTargetHeatingCoolingState(this.#zone))
      .onSet((value: CharacteristicValue) => {
        const selector = selectorForTargetState(Number(value));
        if (selector === undefined) {
          return;
        }
        this.#zone = withActiveSetpoint({ ...this.#zone, selector }, this.#site.onHoliday);
        this.platform.log.info(`Setting ${this.#zone.name} to ${describeZoneMode(selector)}`);
        this.#writer.submit({ selector });
        this.#pushToHomeKit();
      });

    this.#service
      .getCharacteristic(Characteristic.CurrentTemperature)
      .setProps({ minValue: -50, maxValue: 100, minStep: 0.1 })
      .onGet(() => this.#zone.ambientTemperature ?? 0);

    this.#service
      .getCharacteristic(Characteristic.TargetTemperature)
      // Unset in 0.x, so HomeKit offered HAP's default 10-38 C at 0.1 steps —
      // a range no boiler zone will honour.
      .setProps({
        minValue: MIN_TARGET_TEMPERATURE_C,
        maxValue: MAX_TARGET_TEMPERATURE_C,
        minStep: TARGET_TEMPERATURE_STEP_C,
      })
      .onGet(() => this.#zone.targetTemperature ?? MIN_TARGET_TEMPERATURE_C)
      .onSet((value: CharacteristicValue) => {
        const celsius = quantizeTargetTemperature(Number(value));
        // Which setpoint this lands on depends on the mode in effect, not the
        // selector: adjusting the dial during a scheduled réduit period should
        // edit the réduit setpoint. CAMB itself is derived and unwritable.
        const field = setpointFieldForMode(activeMode(this.#zone, this.#site.onHoliday));
        this.#zone = { ...this.#zone, targetTemperature: celsius, [field]: celsius };
        this.platform.log.info(`Setting ${this.#zone.name} to ${celsius} °C`);
        this.#writer.submit({ [field]: toDecidegrees(celsius) });
      });

    this.#service
      .getCharacteristic(Characteristic.TemperatureDisplayUnits)
      .setProps({ validValues: [TemperatureDisplayUnits.CELSIUS] })
      .onGet(() => TemperatureDisplayUnits.CELSIUS);
  }

  #pushToHomeKit(): void {
    const { Characteristic } = this.platform;

    this.#service.updateCharacteristic(
      Characteristic.CurrentHeatingCoolingState,
      toCurrentHeatingCoolingState(this.#zone, this.#site),
    );
    this.#service.updateCharacteristic(
      Characteristic.TargetHeatingCoolingState,
      toTargetHeatingCoolingState(this.#zone),
    );
    if (this.#zone.ambientTemperature !== undefined) {
      this.#service.updateCharacteristic(
        Characteristic.CurrentTemperature,
        this.#zone.ambientTemperature,
      );
    }
    if (this.#zone.targetTemperature !== undefined) {
      this.#service.updateCharacteristic(
        Characteristic.TargetTemperature,
        quantizeTargetTemperature(this.#zone.targetTemperature),
      );
    }
  }

  async #send(order: ZoneOrder): Promise<void> {
    // Compare with the boiler's state, not `#zone`: the handlers have already
    // moved that one to the requested value, so every order would look like a no-op.
    if (isNoopOrder(this.#reported, order)) {
      this.platform.log.debug(`Skipping a no-op order for ${this.#zone.name}`);
      return;
    }
    await this.platform.client.sendZoneOrder(this.platform.siteId, this.#zone, order);
    this.#reported = applyZoneOrder(this.#reported, order);
    // Confirm rather than trust: re-read shortly so the boiler's own echo is
    // what HomeKit ends up displaying.
    this.platform.scheduleRefresh();
  }
}

const describe = (error: unknown): string =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error);
