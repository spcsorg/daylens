// Tells the Daylens capture helper which window is in front, whenever it or its title changes. Spec: v2/protocol/PROTOCOL.md.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

export default class DaylensExtension extends Extension {
    enable() {
        this._tracker = Shell.WindowTracker.get_default();
        this._focusId = global.display.connect('notify::focus-window', () => this._follow());
        // Daylens may start after GNOME, and must know the extension still runs: it hears the window in front as soon as
        // it is on the bus, and again every few seconds.
        this._watchId = Gio.bus_watch_name(Gio.BusType.SESSION, 'app.daylens.Capture1', Gio.BusNameWatcherFlags.NONE, () => this._report(), null);
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 5, () => {
            this._report();
            return GLib.SOURCE_CONTINUE;
        });
        this._follow();
    }

    disable() {
        GLib.source_remove(this._timerId);
        Gio.bus_unwatch_name(this._watchId);
        global.display.disconnect(this._focusId);
        this._unfollow();
        // Nothing in front, so the window last reported stops counting.
        this._report();
        this._tracker = null;
    }

    _follow() {
        this._unfollow();
        this._window = global.display.focus_window;
        this._titleId = this._window?.connect('notify::title', () => this._report());
        this._report();
    }

    _unfollow() {
        if (this._titleId) this._window.disconnect(this._titleId);
        this._window = null;
        this._titleId = 0;
    }

    _report() {
        const window = this._window;
        const app = window ? this._tracker.get_window_app(window) : null;
        const args = window ? [String(window.get_id()), app?.get_id() ?? '', window.get_title() ?? '', Math.max(window.get_pid(), 0)] : ['', '', '', 0];
        // Nobody answers while Daylens isn't running; the report is dropped.
        Gio.DBus.session.call('app.daylens.Capture1', '/app/daylens/Capture1', 'app.daylens.Capture1', 'Focus',
            new GLib.Variant('(sssi)', args), null, Gio.DBusCallFlags.NO_AUTO_START, 1000, null, null);
    }
}
