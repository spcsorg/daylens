using System.Runtime.InteropServices;

namespace Daylens.Capture.Linux;

/// Under Wayland, the window in front as the compositor's own Daylens add-on reports it (GNOME Shell's extension or KWin's
/// script): a Focus(window, app_id, title, pid) call on the user's session bus, taken only from the compositor's process.
/// The add-ons report again every few seconds; one that leaves the bus or falls silent has stopped.
internal static unsafe class Compositor
{
    const string Name = "app.daylens.Capture1", ObjectPath = "/app/daylens/Capture1";
    const int EACCES = 13, EINVAL = 22;
    const long SilentMs = 20_000;

    static Bus? _bus;
    static Action<string, string, string, string, int>? _onFocus;
    static Action? _onGone;
    static string? _reporter;
    static long _lastMs;

    public static Bus? Connection => _bus;

    /// Whether a compositor is reporting: until one has, and once it stops, nothing in front can be seen.
    public static bool Reported => _reporter is not null;

    public static bool Open(Action<string, string, string, string, int> onFocus, Action onGone)
    {
        (_onFocus, _onGone) = (onFocus, onGone);
        _bus = Bus.Open(system: false);
        if (_bus is null) return false;
        if (_bus.Serve(Name, ObjectPath, &OnCall) && _bus.Match("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "NameOwnerChanged", &OnOwner)) return true;
        // Another program may hold the name; it is asked for again on the usual backoff.
        Diag.Write("compositor_name_failed");
        Close();
        return false;
    }

    public static void Close()
    {
        _bus?.Close();
        (_bus, _reporter) = (null, null);
    }

    public static void CheckSilent(long nowMs)
    {
        if (Reported && nowMs - _lastMs > SilentMs) Gone("compositor_reporter_silent");
    }

    static void Gone(string code)
    {
        Diag.Write(code);
        _reporter = null;
        _onGone?.Invoke();
    }

    [UnmanagedCallersOnly]
    static int OnCall(nint message, nint userdata, SdBus.Error* error)
    {
        try
        {
            if (SdBus.sd_bus_message_is_method_call(message, Name, "Focus") <= 0) return 0;
            var sender = Bus.Sender(message);
            if (sender is null || SourceOf(sender) is not { } source)
            {
                Diag.Write("compositor_call_refused");
                return -EACCES;
            }
            if (Bus.ReadString(message) is not { } window || Bus.ReadString(message) is not { } appId || Bus.ReadString(message) is not { } title || !Bus.ReadInt(message, 'i', out var pid))
            {
                Diag.Write("compositor_call_invalid");
                return -EINVAL;
            }
            (_reporter, _lastMs) = (sender, Clock.AwakeUs() / 1000);
            _onFocus?.Invoke(source, window, appId, title, pid);
            _bus?.Reply(message);
            return 1;
        }
        catch
        {
            Diag.Write("compositor_callback_failed");
            return -EINVAL;
        }
    }

    [UnmanagedCallersOnly]
    static int OnOwner(nint message, nint userdata, SdBus.Error* error)
    {
        try
        {
            if (Bus.ReadString(message) is { } name && name == _reporter && Bus.ReadString(message) is not null && Bus.ReadString(message) is "") Gone("compositor_reporter_left");
        }
        catch { Diag.Write("compositor_callback_failed"); }
        return 0;
    }

    static string? SourceOf(string sender)
    {
        if (_bus?.Pid(sender) is not int pid) return null;
        try { return Compositors.Source(File.ReadAllText($"/proc/{pid}/comm")); }
        catch { return null; }
    }
}
