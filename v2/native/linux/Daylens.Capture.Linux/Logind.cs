using System.Runtime.InteropServices;

namespace Daylens.Capture.Linux;

/// The session's lock and the machine's sleep, from logind on the system bus. A lock is logind's LockedHint, which the
/// desktop's screen locker sets on X11 and Wayland alike; the Lock and Unlock signals are only requests to it.
internal static unsafe class Logind
{
    const string Service = "org.freedesktop.login1", Root = "/org/freedesktop/login1", Manager = "org.freedesktop.login1.Manager", Session = "org.freedesktop.login1.Session";

    static Bus? _bus;
    static string? _session;
    static bool _sleepMatched;
    static Action? _onSession;
    static Action<bool>? _onSleep;

    public static Bus? Connection => _bus;

    public static void Init(Action onSession, Action<bool> onSleep) => (_onSession, _onSleep) = (onSession, onSleep);

    /// Sleep and wake: the bus and logind's PrepareForSleep signal.
    public static bool RegisterPower()
    {
        if (!Connect()) return false;
        _sleepMatched = _sleepMatched || _bus!.Match(Service, Root, Manager, "PrepareForSleep", &OnSleep);
        return _sleepMatched;
    }

    /// The lock: this desktop session, and the changes to its properties.
    public static bool RegisterSession()
    {
        if (!Connect()) return false;
        if (_session is not null) return true;
        if (FindSession() is not { } found || !_bus!.Match(Service, found, "org.freedesktop.DBus.Properties", "PropertiesChanged", &OnProperties)) return false;
        _session = found;
        return true;
    }

    static bool Connect() => _bus is not null || (_bus = Bus.Open(system: true)) is not null;

    /// The desktop session this helper runs in: named by XDG_SESSION_ID, else the session of this process.
    static string? FindSession()
    {
        string? path = null;
        if (Environment.GetEnvironmentVariable("XDG_SESSION_ID") is { Length: > 0 } id && _bus!.Call(Service, Root, Manager, "GetSession", id, r => (path = Bus.ReadPath(r)) is not null)) return path;
        return _bus!.Call(Service, Root, Manager, "GetSessionByPID", (uint)Environment.ProcessId, r => (path = Bus.ReadPath(r)) is not null) ? path : null;
    }

    /// The session's lock and whether it is on screen; null when either can't be read.
    public static SessionRead? ReadSession() =>
        _session is null ? null
        : _bus!.Bool(Service, _session, Session, "LockedHint") is bool locked && _bus.Bool(Service, _session, Session, "Active") is bool active ? new SessionRead(locked, active)
        : null;

    /// Runs the bus; false when the connection was lost, which loses both registrations.
    public static bool Process()
    {
        if (_bus is null || _bus.Process()) return true;
        Diag.Write("logind_bus_lost");
        _bus.Close();
        (_bus, _session, _sleepMatched) = (null, null, false);
        return false;
    }

    [UnmanagedCallersOnly]
    static int OnSleep(nint message, nint userdata, SdBus.Error* error)
    {
        try { if (Bus.ReadInt(message, 'b', out var start)) _onSleep?.Invoke(start != 0); }
        catch { Diag.Write("logind_callback_failed"); }
        return 0;
    }

    [UnmanagedCallersOnly]
    static int OnProperties(nint message, nint userdata, SdBus.Error* error)
    {
        try { _onSession?.Invoke(); }
        catch { Diag.Write("logind_callback_failed"); }
        return 0;
    }
}
