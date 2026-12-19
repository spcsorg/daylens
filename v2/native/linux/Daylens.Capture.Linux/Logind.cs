using System.Runtime.InteropServices;

namespace Daylens.Capture.Linux;

/// The session's lock and the machine's sleep, from logind on the system bus. A lock is logind's LockedHint, which the
/// desktop's screen locker sets; the Lock and Unlock signals are only requests to it.
internal static unsafe class Logind
{
    const string Service = "org.freedesktop.login1", Root = "/org/freedesktop/login1", Manager = "org.freedesktop.login1.Manager", Session = "org.freedesktop.login1.Session";

    static nint _bus;
    static string? _session;
    static Action? _onSession;
    static Action<bool>? _onSleep;

    public static bool Connected => _bus != 0;
    public static bool HasSession => _session is not null;

    public static bool Open(Action onSession, Action<bool> onSleep)
    {
        _onSession = onSession;
        _onSleep = onSleep;
        nint bus;
        if (SdBus.sd_bus_open_system(&bus) < 0) return false;
        _bus = bus;
        if (SdBus.sd_bus_match_signal(_bus, null, Service, Root, Manager, "PrepareForSleep", &OnSleep, 0) < 0) Diag.Write("logind_sleep_match_failed");
        _session = FindSession();
        if (_session is not null && SdBus.sd_bus_match_signal(_bus, null, Service, _session, "org.freedesktop.DBus.Properties", "PropertiesChanged", &OnProperties, 0) < 0)
            _session = null;
        if (_session is null) Diag.Write("logind_session_not_found");
        return true;
    }

    /// The desktop session this helper runs in: named by XDG_SESSION_ID, else the session of this process.
    static string? FindSession()
    {
        if (Environment.GetEnvironmentVariable("XDG_SESSION_ID") is { Length: > 0 } id && Call("GetSession", 's', id) is { } byId) return byId;
        return Call("GetSessionByPID", 'u', (uint)Environment.ProcessId);
    }

    static string? Call(string method, char argType, object arg)
    {
        nint m, reply = 0;
        if (SdBus.sd_bus_message_new_method_call(_bus, &m, Service, Root, Manager, method) < 0) return null;
        var error = new SdBus.Error();
        try
        {
            if (argType == 's')
            {
                var s = Marshal.StringToCoTaskMemUTF8((string)arg);
                try { if (SdBus.sd_bus_message_append_basic(m, (byte)'s', (void*)s) < 0) return null; }
                finally { Marshal.FreeCoTaskMem(s); }
            }
            else
            {
                var u = (uint)arg;
                if (SdBus.sd_bus_message_append_basic(m, (byte)'u', &u) < 0) return null;
            }
            if (SdBus.sd_bus_call(_bus, m, 2_000_000, &error, &reply) < 0) return null;
            nint path;
            return SdBus.sd_bus_message_read_basic(reply, (byte)'o', &path) < 0 ? null : Marshal.PtrToStringUTF8(path);
        }
        finally
        {
            SdBus.sd_bus_error_free(&error);
            if (reply != 0) SdBus.sd_bus_message_unref(reply);
            SdBus.sd_bus_message_unref(m);
        }
    }

    static bool? Flag(string name)
    {
        nint reply = 0;
        var error = new SdBus.Error();
        try
        {
            if (SdBus.sd_bus_get_property(_bus, Service, _session!, Session, name, &error, &reply, "b") < 0) return null;
            int value;
            return SdBus.sd_bus_message_read_basic(reply, (byte)'b', &value) < 0 ? null : value != 0;
        }
        finally
        {
            SdBus.sd_bus_error_free(&error);
            if (reply != 0) SdBus.sd_bus_message_unref(reply);
        }
    }

    /// The session's lock and whether it is on screen; null when either can't be read.
    public static SessionRead? ReadSession() =>
        _session is null ? null : Flag("LockedHint") is bool locked && Flag("Active") is bool active ? new SessionRead(locked, active) : null;

    public static int Fd => _bus == 0 ? -1 : SdBus.sd_bus_get_fd(_bus);
    public static short Events => _bus == 0 ? (short)0 : (short)SdBus.sd_bus_get_events(_bus);

    /// Milliseconds until sd-bus needs to run again, or -1 for no deadline.
    public static int TimeoutMs()
    {
        ulong usec;
        if (_bus == 0 || SdBus.sd_bus_get_timeout(_bus, &usec) < 0 || usec == ulong.MaxValue) return -1;
        var now = (ulong)Clock.AwakeUs();
        return usec <= now ? 0 : (int)Math.Min((usec - now) / 1000 + 1, int.MaxValue);
    }

    public static void Process()
    {
        if (_bus == 0) return;
        int r;
        while ((r = SdBus.sd_bus_process(_bus, null)) > 0) { }
        if (r < 0)
        {
            // The bus went away: its states can no longer be read.
            Diag.Write("logind_bus_lost");
            _bus = 0;
            _session = null;
        }
    }

    [UnmanagedCallersOnly]
    static int OnSleep(nint message, nint userdata, SdBus.Error* error)
    {
        int start;
        try { if (SdBus.sd_bus_message_read_basic(message, (byte)'b', &start) >= 0) _onSleep?.Invoke(start != 0); }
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
