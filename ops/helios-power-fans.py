#!/usr/bin/python3
"""Sync Ubuntu power profiles with the PH315-54 firmware and fan presets.

Ubuntu's power-profiles-daemon currently controls intel_pstate but its Acer
platform_profile interface disappeared when acer_wmi was replaced by facer.
This bridge owns only the Acer thermal profile and fan preset; CPU policy stays
with power-profiles-daemon.
"""

import subprocess
from pathlib import Path

import dbus
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib


PPD_NAME = "org.freedesktop.UPower.PowerProfiles"
PPD_PATH = "/org/freedesktop/UPower/PowerProfiles"
PPD_IFACE = "org.freedesktop.UPower.PowerProfiles"
THERMAL = Path("/sys/devices/platform/acer-wmi/thermal_profile")
SUPPORTED = Path("/sys/devices/platform/acer-wmi/thermal_profile_supported")
HELPER = Path("/opt/predator-sense/predator-sense-helper")
PRODUCT = Path("/sys/class/dmi/id/product_name")


def supported_indices() -> set[int]:
    mask = int(SUPPORTED.read_text().strip(), 0)
    return {index for index in range(8) if mask & (1 << index)}


def on_battery() -> bool:
    for supply in Path("/sys/class/power_supply").iterdir():
        try:
            if (supply / "type").read_text().strip() == "Mains":
                return (supply / "online").read_text().strip() == "0"
        except OSError:
            continue
    return False


def firmware_index(profile: str, supported: set[int], battery: bool) -> int | None:
    # facer uses Acer's WMI indices: Quiet=0, Balanced=1, Performance=4,
    # Turbo=5, Eco=6. This PH315-54 advertises 0, 1, 4 and 5 on AC.
    choices = {
        "power-saver": (6, 0, 1) if battery else (0, 6, 1),
        "balanced": (1, 0),
        # Turbo first: maximum fans plus Acer's CPU/GPU boost; Performance if Turbo is missing.
        "performance": (5, 4),
    }.get(profile, ())
    return next((index for index in choices if index in supported), None)


def set_fans(mode: str) -> None:
    action = "fan-max" if mode == "max" else "fan-auto"
    subprocess.run([str(HELPER), action], check=True, timeout=15, capture_output=True, text=True)


def set_thermal(index: int | None) -> None:
    if index is None:
        print("No supported Acer firmware index for this power profile", flush=True)
        return
    if int(THERMAL.read_text().strip(), 0) != index:
        THERMAL.write_text(str(index))
    actual = int(THERMAL.read_text().strip(), 0)
    if actual != index:
        raise RuntimeError(f"Acer thermal profile is {actual}, expected {index}")


def apply(profile: str) -> None:
    if profile not in {"power-saver", "balanced", "performance"}:
        return
    try:
        index = firmware_index(profile, supported_indices(), on_battery())
        if profile == "performance":
            set_fans("max")
            set_thermal(index)
        else:
            set_thermal(index)
            set_fans("auto")
        print(f"Ubuntu {profile}: Acer index {index}, fans {'Max' if profile == 'performance' else 'Auto'}", flush=True)
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        print(f"Failed to apply Ubuntu {profile}: {error}", flush=True)


def main() -> None:
    if PRODUCT.read_text().strip() != "Predator PH315-54":
        raise SystemExit("helios-power-fans is configured only for Predator PH315-54")
    DBusGMainLoop(set_as_default=True)
    bus = dbus.SystemBus()

    def current() -> None:
        try:
            properties = dbus.Interface(bus.get_object(PPD_NAME, PPD_PATH), "org.freedesktop.DBus.Properties")
            apply(str(properties.Get(PPD_IFACE, "ActiveProfile")))
        except dbus.DBusException as error:
            print(f"Could not read Ubuntu power profile: {error}", flush=True)

    def changed(interface: str, values: dict, _invalidated: list) -> None:
        if interface == PPD_IFACE and "ActiveProfile" in values:
            apply(str(values["ActiveProfile"]))

    def owner_changed(name: str, _old: str, new: str) -> None:
        if name == PPD_NAME and new:
            current()

    bus.add_signal_receiver(changed, signal_name="PropertiesChanged", dbus_interface="org.freedesktop.DBus.Properties", path=PPD_PATH)
    bus.add_signal_receiver(owner_changed, signal_name="NameOwnerChanged", dbus_interface="org.freedesktop.DBus", arg0=PPD_NAME)
    current()
    GLib.MainLoop().run()


if __name__ == "__main__":
    main()
