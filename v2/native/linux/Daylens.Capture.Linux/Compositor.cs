using System.Runtime.InteropServices;

namespace Daylens.Capture.Linux;

/// Under Wayland, the window in front as the compositor's own Daylens add-on reports it (GNOME Shell's extension or KWin's
/// script): a Focus(window, app_id, title, pid) call on the user's session bus, taken only from the compositor's process.
internal static unsafe class Compositor
{
    const string Name = "app.daylens.Capture1", ObjectPath = "/app/daylens/Capture1";
    const int EACCES = 13, EINVAL = 22;

    static Bus? _bus;
    static Action<string, string, string, string, int>? _onFocus;

    public static Bus? Connection => _bus;

    /// Whether the compositor has reported a window since the name was taken: until then nothing in front can be seen.
    public static bool Reported { get; private set; }

    public static bool Open(Action<string, string, string, string, int> onFocus)
    {
        _onFocus = onFocus;
        _bus = Bus.Open(system: false);
        if (_bus is null) return false;
        if (_bus.Serve(Name, ObjectPath, &OnCall)) return true;
        Diag.Write("compositor_name_failed");
        Close();
        return false;
    }

    public static void Close()
    {
        _bus?.Close();
        (_bus, Reported) = (null, false);
    }

    [UnmanagedCallersOnly]
    static int OnCall(nint message, nint userdata, SdBus.Error* error)
    {
        try
        {
            if (SdBus.sd_bus_message_is_method_call(message, Name, "Focus") <= 0) return 0;
            if (SenderSource(message) is not { } source)
            {
                Diag.Write("compositor_call_refused");
                return -EACCES;
            }
            if (Bus.ReadString(message) is not { } window || Bus.ReadString(message) is not { } appId || Bus.ReadString(message) is not { } title || !Bus.ReadInt(message, 'i', out var pid))
                return -EINVAL;
            Reported = true;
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

    static string? SenderSource(nint message)
    {
        if (_bus?.SenderPid(message) is not int pid) return null;
        try { return Compositors.Source(File.ReadAllText($"/proc/{pid}/comm")); }
        catch { return null; }
    }
}
