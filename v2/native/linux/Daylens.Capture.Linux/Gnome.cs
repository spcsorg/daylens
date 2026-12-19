using System.Runtime.InteropServices;

namespace Daylens.Capture.Linux;

/// GNOME's own interfaces on the user's session bus, for Wayland: idle from Mutter's IdleMonitor, which watches for the
/// threshold and for input itself, and the display's power from Mutter's DisplayConfig.
internal static unsafe class Gnome
{
    const string IdleService = "org.gnome.Mutter.IdleMonitor", IdlePath = "/org/gnome/Mutter/IdleMonitor/Core";
    const string DisplayService = "org.gnome.Mutter.DisplayConfig", DisplayPath = "/org/gnome/Mutter/DisplayConfig";

    static Bus? _bus;
    static uint _watch;
    static Action? _onIdle, _onDisplay;

    public static Bus? Connection => _bus;

    /// False when this is not GNOME: nothing answers for its idle monitor.
    public static bool Open(Action onIdle, Action onDisplay)
    {
        (_onIdle, _onDisplay) = (onIdle, onDisplay);
        _bus = Bus.Open(system: false);
        if (_bus is null) return false;
        if (IdleMs() is null)
        {
            _bus.Close();
            _bus = null;
            return false;
        }
        if (!_bus.Match(IdleService, IdlePath, IdleService, "WatchFired", &OnWatch)) Diag.Write("gnome_idle_match_failed");
        if (!_bus.Match(DisplayService, DisplayPath, "org.freedesktop.DBus.Properties", "PropertiesChanged", &OnDisplay)) Diag.Write("gnome_display_match_failed");
        return true;
    }

    public static void Close()
    {
        _bus?.Close();
        (_bus, _watch) = (null, 0);
    }

    public static long? IdleMs()
    {
        ulong idle = 0;
        return _bus!.Call(IdleService, IdlePath, IdleService, "GetIdletime", null, r => Bus.ReadU64(r, out idle)) ? (long)idle : null;
    }

    /// One watch at a time: idle reaching valueMs, or (falling) the next input.
    public static void Watch(long valueMs, bool rising)
    {
        Unwatch();
        var id = 0;
        var ok = rising
            ? _bus!.Call(IdleService, IdlePath, IdleService, "AddIdleWatch", (ulong)valueMs, r => Bus.ReadInt(r, 'u', out id))
            : _bus!.Call(IdleService, IdlePath, IdleService, "AddUserActiveWatch", null, r => Bus.ReadInt(r, 'u', out id));
        if (!ok) Diag.Write("gnome_idle_watch_failed");
        _watch = ok ? (uint)id : 0;
    }

    public static void Unwatch()
    {
        // A user-active watch removes itself once fired; removing it again only fails.
        if (_watch != 0) _bus!.Call(IdleService, IdlePath, IdleService, "RemoveWatch", _watch, null);
        _watch = 0;
    }

    /// Mutter's PowerSaveMode: 0 on, 1 standby, 2 suspend, 3 off, -1 unknown.
    public static string? Display() => _bus?.Int(DisplayService, DisplayPath, DisplayService, "PowerSaveMode") switch
    {
        0 => "display_on",
        1 or 2 or 3 => "display_off",
        _ => null,
    };

    [UnmanagedCallersOnly]
    static int OnWatch(nint message, nint userdata, SdBus.Error* error)
    {
        try { if (Bus.ReadInt(message, 'u', out var id) && id != 0 && (uint)id == _watch) _onIdle?.Invoke(); }
        catch { Diag.Write("gnome_callback_failed"); }
        return 0;
    }

    [UnmanagedCallersOnly]
    static int OnDisplay(nint message, nint userdata, SdBus.Error* error)
    {
        try { _onDisplay?.Invoke(); }
        catch { Diag.Write("gnome_callback_failed"); }
        return 0;
    }
}
