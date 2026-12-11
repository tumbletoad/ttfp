#!/usr/bin/env python3
"""What the Linux adapter asks the GNOME session over D-Bus.

  linux.py display         the primary monitor's mode and scale, as JSON
  linux.py windows         for each line of pids on stdin, a JSON line of those processes'
                           windows as their own accessibility tree (AT-SPI) reports them

Needs PyGObject and AT-SPI's introspection data, which a GNOME desktop has.
"""
import json
import sys

import gi
from gi.repository import Gio, GLib

bus = Gio.bus_get_sync(Gio.BusType.SESSION)


def call(name, path, iface, method, args=None, rtype=None):
    return bus.call_sync(name, path, iface, method, args,
                         GLib.VariantType(rtype) if rtype else None,
                         Gio.DBusCallFlags.NONE, 5000, None).unpack()


def primary():
    """The primary logical monitor's connector and scale, and that connector's current mode."""
    _, monitors, logical, _ = call("org.gnome.Mutter.DisplayConfig", "/org/gnome/Mutter/DisplayConfig",
                                   "org.gnome.Mutter.DisplayConfig", "GetCurrentState")
    x, y, scale, _, is_primary, specs, _ = next(lm for lm in logical if lm[4])
    connector = specs[0][0]
    modes = next(m for m in monitors if m[0][0] == connector)[1]
    _, w, h, hz, *_ = next(m for m in modes if m[6].get("is-current"))
    return {"connector": connector, "widthPx": w, "heightPx": h, "scale": scale, "refreshHz": hz}


def windows():
    """Each app's top-level windows: GTK gives a window's size and state to the AT-SPI bus,
    where GNOME gives no client another's windows. Pending bus events are taken in before each
    answer, so an app that started since the last is listed."""
    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi
    context = GLib.MainContext.default()
    for line in sys.stdin:
        while context.iteration(False):
            pass
        pids = {int(p) for p in line.split()}
        out = []
        desktop = Atspi.get_desktop(0)
        for i in range(desktop.get_child_count()):
            app = desktop.get_child_at_index(i)
            try:
                pid = app.get_process_id() if app else None
                if pid not in pids:
                    continue
                for n in range(app.get_child_count()):
                    w = app.get_child_at_index(n)
                    e = w.get_extents(Atspi.CoordType.WINDOW)
                    state = w.get_state_set()
                    out.append({"pid": pid, "n": n, "w": e.width, "h": e.height,
                                "showing": state.contains(Atspi.StateType.SHOWING),
                                "active": state.contains(Atspi.StateType.ACTIVE)})
            except GLib.Error:
                continue
        print(json.dumps(out), flush=True)


if sys.argv[1] == "display":
    print(json.dumps(primary()))
elif sys.argv[1] == "windows":
    windows()
