using System.Runtime.InteropServices;

namespace Daylens.Capture.Linux;

/// One D-Bus connection (the system bus for logind, the user's session bus for GNOME and the compositor), run from the main loop.
internal sealed unsafe class Bus
{
    nint _bus;
    readonly List<nint> _slots = [];

    Bus(nint bus) => _bus = bus;

    public static Bus? Open(bool system)
    {
        nint bus;
        try { if ((system ? SdBus.sd_bus_open_system(&bus) : SdBus.sd_bus_open_user(&bus)) < 0) return null; }
        catch (DllNotFoundException) { Diag.Write("sd_bus_unavailable"); return null; }
        // A desktop service that stops answering holds the main loop no longer than this (systemd 240 and later).
        try { SdBus.sd_bus_set_method_call_timeout(bus, 2_000_000); }
        catch (EntryPointNotFoundException) { Diag.Write("sd_bus_timeout_unavailable"); }
        return new Bus(bus);
    }

    public bool Match(string sender, string path, string iface, string member, delegate* unmanaged<nint, nint, SdBus.Error*, int> callback)
    {
        nint slot;
        if (SdBus.sd_bus_match_signal(_bus, &slot, sender, path, iface, member, callback, 0) < 0) return false;
        _slots.Add(slot);
        return true;
    }

    /// Takes a well-known name and serves an object under it; every message to the object goes to callback.
    public bool Serve(string name, string path, delegate* unmanaged<nint, nint, SdBus.Error*, int> callback)
    {
        nint slot;
        if (SdBus.sd_bus_request_name(_bus, name, 0) < 0 || SdBus.sd_bus_add_object(_bus, &slot, path, callback, 0) < 0) return false;
        _slots.Add(slot);
        return true;
    }

    /// An empty reply to a method call, unless its caller asked for none.
    public void Reply(nint call)
    {
        nint reply;
        if (SdBus.sd_bus_message_get_expect_reply(call) <= 0 || SdBus.sd_bus_message_new_method_return(call, &reply) < 0) return;
        SdBus.sd_bus_send(_bus, reply, null);
        SdBus.sd_bus_message_unref(reply);
    }

    public static string? Sender(nint message) => Marshal.PtrToStringUTF8(SdBus.sd_bus_message_get_sender(message));

    /// The process behind a connection, by its unique name, as the bus saw it connect.
    public int? Pid(string sender)
    {
        var pid = 0;
        return Call("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "GetConnectionUnixProcessID", sender, r => ReadInt(r, 'u', out pid)) ? pid : null;
    }

    public void Close()
    {
        foreach (var slot in _slots) SdBus.sd_bus_slot_unref(slot);
        _slots.Clear();
        SdBus.sd_bus_flush_close_unref(_bus);
        _bus = 0;
    }

    public int Fd => SdBus.sd_bus_get_fd(_bus);
    public short Events => (short)SdBus.sd_bus_get_events(_bus);

    /// Milliseconds until sd-bus needs to run again, or -1 for no deadline.
    public int TimeoutMs()
    {
        ulong usec;
        if (SdBus.sd_bus_get_timeout(_bus, &usec) < 0 || usec == ulong.MaxValue) return -1;
        var now = (ulong)Clock.AwakeUs();
        return usec <= now ? 0 : (int)Math.Min((usec - now) / 1000 + 1, int.MaxValue);
    }

    /// Runs what is pending, signal callbacks included; false once the connection is lost.
    public bool Process()
    {
        int r;
        while ((r = SdBus.sd_bus_process(_bus, null)) > 0) { }
        return r >= 0;
    }

    public bool? Bool(string dest, string path, string iface, string name)
    {
        var value = 0;
        return Property(dest, path, iface, name, "b", r => ReadInt(r, 'b', out value)) ? value != 0 : null;
    }

    public int? Int(string dest, string path, string iface, string name)
    {
        var value = 0;
        return Property(dest, path, iface, name, "i", r => ReadInt(r, 'i', out value)) ? value : null;
    }

    public static bool ReadInt(nint message, char type, out int value)
    {
        int v;
        var ok = SdBus.sd_bus_message_read_basic(message, (byte)type, &v) >= 0;
        value = v;
        return ok;
    }

    public static bool ReadU64(nint message, out ulong value)
    {
        ulong v;
        var ok = SdBus.sd_bus_message_read_basic(message, (byte)'t', &v) >= 0;
        value = v;
        return ok;
    }

    public static string? ReadPath(nint message) => ReadText(message, 'o');

    public static string? ReadString(nint message) => ReadText(message, 's');

    static string? ReadText(nint message, char type)
    {
        nint p;
        return SdBus.sd_bus_message_read_basic(message, (byte)type, &p) < 0 ? null : Marshal.PtrToStringUTF8(p);
    }

    bool Property(string dest, string path, string iface, string name, string type, Func<nint, bool> read)
    {
        nint reply = 0;
        var error = new SdBus.Error();
        try { return SdBus.sd_bus_get_property(_bus, dest, path, iface, name, &error, &reply, type) >= 0 && read(reply); }
        finally
        {
            SdBus.sd_bus_error_free(&error);
            if (reply != 0) SdBus.sd_bus_message_unref(reply);
        }
    }

    /// A method call with at most one argument: a string, a uint (D-Bus 'u') or a ulong ('t'); its reply is read with read.
    public bool Call(string dest, string path, string iface, string method, object? arg, Func<nint, bool>? read)
    {
        nint m, reply = 0;
        if (SdBus.sd_bus_message_new_method_call(_bus, &m, dest, path, iface, method) < 0) return false;
        var error = new SdBus.Error();
        try
        {
            if (arg is string s)
            {
                var p = Marshal.StringToCoTaskMemUTF8(s);
                try { if (SdBus.sd_bus_message_append_basic(m, (byte)'s', (void*)p) < 0) return false; }
                finally { Marshal.FreeCoTaskMem(p); }
            }
            else if (arg is uint u && SdBus.sd_bus_message_append_basic(m, (byte)'u', &u) < 0) return false;
            else if (arg is ulong t && SdBus.sd_bus_message_append_basic(m, (byte)'t', &t) < 0) return false;
            if (SdBus.sd_bus_call(_bus, m, 0, &error, &reply) < 0) return false;
            return read is null || read(reply);
        }
        finally
        {
            SdBus.sd_bus_error_free(&error);
            if (reply != 0) SdBus.sd_bus_message_unref(reply);
            SdBus.sd_bus_message_unref(m);
        }
    }
}
