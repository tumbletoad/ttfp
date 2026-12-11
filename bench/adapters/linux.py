#!/usr/bin/env python3
"""What the Linux adapter asks GNOME's compositor (Mutter) over the session bus.

  linux.py display         the primary monitor's mode and scale, as JSON
  linux.py shot OUT.png    a PNG of the primary monitor, through Mutter's ScreenCast

Needs PyGObject, and GStreamer's PipeWire source for `shot`, which a GNOME desktop has.
"""
import glob
import json
import os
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


def shot(out, connector):
    # The first buffers can come before the first whole frame, so the last of six is kept.
    gi.require_version("Gst", "1.0")
    from gi.repository import Gst
    name = "org.gnome.Mutter.ScreenCast"
    session = call(name, "/org/gnome/Mutter/ScreenCast", name, "CreateSession",
                   GLib.Variant("(a{sv})", ({},)), "(o)")[0]
    stream = call(name, session, name + ".Session", "RecordMonitor",
                  GLib.Variant("(sa{sv})", (connector, {"cursor-mode": GLib.Variant("u", 0)})), "(o)")[0]
    loop = GLib.MainLoop()
    node = {}

    def added(conn, sender, path, iface, signal, params, data):
        node["id"] = params.unpack()[0]
        loop.quit()

    bus.signal_subscribe(name, name + ".Stream", "PipeWireStreamAdded", stream, None,
                         Gio.DBusSignalFlags.NONE, added, None)
    call(name, session, name + ".Session", "Start")
    GLib.timeout_add_seconds(5, loop.quit)
    loop.run()
    try:
        if "id" not in node:
            sys.exit("Mutter gave no PipeWire stream")
        Gst.init(None)
        pipe = Gst.parse_launch(f"pipewiresrc path={node['id']} always-copy=true num-buffers=6 ! videoconvert ! "
                                f"pngenc snapshot=false ! multifilesink location={out}.%d")
        pipe.set_state(Gst.State.PLAYING)
        msg = pipe.get_bus().timed_pop_filtered(15 * Gst.SECOND, Gst.MessageType.EOS | Gst.MessageType.ERROR)
        pipe.set_state(Gst.State.NULL)
        if msg is None or msg.type == Gst.MessageType.ERROR:
            sys.exit(f"capture failed: {msg.parse_error() if msg else 'timeout'}")
    finally:
        call(name, session, name + ".Session", "Stop")
    frames = sorted(glob.glob(out + ".*"), key=lambda p: int(p.rsplit(".", 1)[1]))
    os.replace(frames[-1], out)
    for f in frames[:-1]:
        os.remove(f)


if sys.argv[1] == "display":
    print(json.dumps(primary()))
elif sys.argv[1] == "shot":
    shot(sys.argv[2], primary()["connector"])
