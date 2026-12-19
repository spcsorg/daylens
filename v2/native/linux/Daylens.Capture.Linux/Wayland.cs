using System.Runtime.InteropServices;

namespace Daylens.Capture.Linux;

/// Idle on other Wayland desktops (KDE, wlroots compositors such as sway): ext-idle-notify-v1. The compositor says when
/// input has stopped for a timeout and when it comes back, never how long the user has been idle.
internal static unsafe class Wayland
{
    public enum Watch { Threshold = 1, AnyInput = 2 }

    static nint _display, _registry, _notifier, _seat, _anyInput;
    static Wl.Interface* _notificationIface, _notifierIface;
    static readonly nint* RegistryListener = (nint*)NativeMemory.Alloc(2, (nuint)sizeof(nint));
    static readonly nint* NotificationListener = (nint*)NativeMemory.Alloc(2, (nuint)sizeof(nint));
    static Action<Watch, bool>? _on;
    static bool _reading;

    /// Under Wayland, DISPLAY is XWayland, which sees only the windows of X apps.
    public static bool IsSession() =>
        Environment.GetEnvironmentVariable("XDG_SESSION_TYPE") == "wayland" || Environment.GetEnvironmentVariable("WAYLAND_DISPLAY") is { Length: > 0 };

    /// False when there is no Wayland display or it has no idle notifier.
    public static bool Open(long thresholdMs, Action<Watch, bool> on)
    {
        _on = on;
        try { _display = Wl.wl_display_connect(0); }
        catch (Exception e) when (e is DllNotFoundException or EntryPointNotFoundException) { Diag.Write("wayland_unavailable"); return false; }
        if (_display == 0) return false;
        DescribeInterfaces();
        RegistryListener[0] = (nint)(delegate* unmanaged<nint, nint, uint, nint, uint, void>)&OnGlobal;
        RegistryListener[1] = (nint)(delegate* unmanaged<nint, nint, uint, void>)&OnGlobalRemove;
        NotificationListener[0] = (nint)(delegate* unmanaged<nint, nint, void>)&OnIdled;
        NotificationListener[1] = (nint)(delegate* unmanaged<nint, nint, void>)&OnResumed;
        var args = stackalloc Wl.Argument[1];
        _registry = Wl.wl_proxy_marshal_array_flags(_display, 1, Wl.Export("wl_registry_interface"), Wl.wl_proxy_get_version(_display), 0, args);
        Wl.wl_proxy_add_listener(_registry, RegistryListener, 0);
        Wl.wl_display_roundtrip(_display);
        if (_notifier == 0 || _seat == 0)
        {
            Wl.wl_display_disconnect(_display);
            _display = 0;
            return false;
        }
        Notification(thresholdMs, Watch.Threshold);
        Wl.wl_display_flush(_display);
        return true;
    }

    // A notification fires idled after timeoutMs without input and resumed on the input after that.
    static nint Notification(long timeoutMs, Watch watch)
    {
        var args = stackalloc Wl.Argument[3];
        args[1].U = (uint)Math.Clamp(timeoutMs, 1, uint.MaxValue);
        args[2].P = _seat;
        var n = Wl.wl_proxy_marshal_array_flags(_notifier, 1, _notificationIface, Wl.wl_proxy_get_version(_notifier), 0, args);
        Wl.wl_proxy_add_listener(n, NotificationListener, (nint)watch);
        return n;
    }

    /// Waits for any input at all, a second without input after which counts (after a resume, before its first input).
    public static void WatchAnyInput(bool on)
    {
        if (on && _anyInput == 0) _anyInput = Notification(1000, Watch.AnyInput);
        else if (!on && _anyInput != 0)
        {
            Wl.wl_proxy_marshal_array_flags(_anyInput, 0, null, Wl.wl_proxy_get_version(_anyInput), Wl.MarshalDestroy, null);
            _anyInput = 0;
        }
        Wl.wl_display_flush(_display);
    }

    /// Before poll: what is queued is dispatched and a read is reserved; the descriptor to watch, or -1.
    public static int BeforePoll()
    {
        if (_display == 0) return -1;
        while (Wl.wl_display_prepare_read(_display) != 0)
            if (Wl.wl_display_dispatch_pending(_display) < 0) Lost();
        _reading = true;
        Wl.wl_display_flush(_display);
        return Wl.wl_display_get_fd(_display);
    }

    public static void AfterPoll(bool readable)
    {
        if (!_reading) return;
        _reading = false;
        if (!readable) Wl.wl_display_cancel_read(_display);
        else if (Wl.wl_display_read_events(_display) < 0) Lost();
        if (Wl.wl_display_dispatch_pending(_display) < 0) Lost();
    }

    static void Lost()
    {
        Diag.Write("wayland_connection_lost");
        Environment.Exit(3);
    }

    static nint Bind(nint registry, uint name, Wl.Interface* iface, uint version)
    {
        var args = stackalloc Wl.Argument[4];
        args[0].U = name;
        args[1].P = iface->Name;
        args[2].U = version;
        return Wl.wl_proxy_marshal_array_flags(registry, 0, iface, version, 0, args);
    }

    [UnmanagedCallersOnly]
    static void OnGlobal(nint data, nint registry, uint name, nint iface, uint version)
    {
        var n = Marshal.PtrToStringUTF8(iface);
        if (n == "ext_idle_notifier_v1" && _notifier == 0) _notifier = Bind(registry, name, _notifierIface, 1);
        else if (n == "wl_seat" && _seat == 0) _seat = Bind(registry, name, Wl.Export("wl_seat_interface"), 1);
    }

    [UnmanagedCallersOnly]
    static void OnGlobalRemove(nint data, nint registry, uint name) { }

    [UnmanagedCallersOnly]
    static void OnIdled(nint data, nint notification) => Fire((Watch)data, idled: true);

    [UnmanagedCallersOnly]
    static void OnResumed(nint data, nint notification) => Fire((Watch)data, idled: false);

    static void Fire(Watch watch, bool idled)
    {
        try { _on?.Invoke(watch, idled); }
        catch { Diag.Write("wayland_callback_failed"); }
    }

    // ext-idle-notify-v1 version 1, as wayland-scanner would describe it. Allocated once, for the life of the process.
    static void DescribeInterfaces()
    {
        static nint S(string s) => Marshal.StringToCoTaskMemUTF8(s);
        static Wl.Message* Messages(params (string Name, string Signature, nint[] Types)[] list)
        {
            var m = (Wl.Message*)NativeMemory.AllocZeroed((nuint)Math.Max(1, list.Length), (nuint)sizeof(Wl.Message));
            for (var i = 0; i < list.Length; i++)
            {
                var types = (nint*)NativeMemory.AllocZeroed((nuint)Math.Max(1, list[i].Types.Length), (nuint)sizeof(nint));
                for (var j = 0; j < list[i].Types.Length; j++) types[j] = list[i].Types[j];
                m[i] = new Wl.Message { Name = S(list[i].Name), Signature = S(list[i].Signature), Types = (nint)types };
            }
            return m;
        }
        _notificationIface = (Wl.Interface*)NativeMemory.AllocZeroed((nuint)sizeof(Wl.Interface));
        _notifierIface = (Wl.Interface*)NativeMemory.AllocZeroed((nuint)sizeof(Wl.Interface));
        *_notificationIface = new Wl.Interface
        {
            Name = S("ext_idle_notification_v1"), Version = 1,
            MethodCount = 1, Methods = Messages(("destroy", "", [])),
            EventCount = 2, Events = Messages(("idled", "", []), ("resumed", "", [])),
        };
        *_notifierIface = new Wl.Interface
        {
            Name = S("ext_idle_notifier_v1"), Version = 1,
            MethodCount = 2, Methods = Messages(("destroy", "", []), ("get_idle_notification", "nuo", [(nint)_notificationIface, 0, (nint)Wl.Export("wl_seat_interface")])),
            EventCount = 0, Events = Messages(),
        };
    }
}
