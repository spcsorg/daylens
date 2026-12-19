using System.Runtime.InteropServices;

namespace Daylens.Capture.Linux;

/// Xlib, with Window, Atom and XID as C longs (nuint on 64-bit Linux).
internal static unsafe partial class X
{
    const string Lib = "libX11.so.6";
    public const long PropertyChangeMask = 1L << 22;
    public const int PropertyNotify = 28;

    [StructLayout(LayoutKind.Explicit, Size = 192)]
    public struct XEvent
    {
        [FieldOffset(0)] public int Type;
        [FieldOffset(32)] public nuint Window;
        [FieldOffset(40)] public nuint Atom;
    }

    [LibraryImport(Lib)] public static partial nint XOpenDisplay(nint name);
    [LibraryImport(Lib)] public static partial nuint XDefaultRootWindow(nint display);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)] public static partial nuint XInternAtom(nint display, string name, int onlyIfExists);
    [LibraryImport(Lib)] public static partial int XSelectInput(nint display, nuint window, nint mask);
    [LibraryImport(Lib)]
    public static partial int XGetWindowProperty(nint display, nuint window, nuint property, nint offset, nint length, int delete, nuint reqType,
        out nuint actualType, out int actualFormat, out nuint items, out nuint bytesAfter, out nint data);
    [LibraryImport(Lib)] public static partial int XFree(nint data);
    [LibraryImport(Lib)] public static partial int XPending(nint display);
    [LibraryImport(Lib)] public static partial int XNextEvent(nint display, XEvent* ev);
    [LibraryImport(Lib)] public static partial int XConnectionNumber(nint display);
    [LibraryImport(Lib)] public static partial int XFlush(nint display);
    [LibraryImport(Lib)] public static partial nint XSetErrorHandler(delegate* unmanaged<nint, nint, int> handler);
    [LibraryImport(Lib)] public static partial nint XSetIOErrorHandler(delegate* unmanaged<nint, int> handler);
}

/// The X Synchronization extension's counters and alarms, and DPMS, both in libXext.
internal static unsafe partial class Xext
{
    const string Lib = "libXext.so.6";
    public const int AlarmNotify = 1;
    public const int Absolute = 0, NegativeTransition = 1, PositiveComparison = 2;
    public const nuint AllAlarmFields = 0x3F; // counter, value type, value, test type, delta, events

    [StructLayout(LayoutKind.Sequential)]
    public struct SyncValue { public int Hi; public uint Lo; }

    [StructLayout(LayoutKind.Sequential)]
    public struct SystemCounter { public nint Name; public nuint Counter; public SyncValue Resolution; }

    [StructLayout(LayoutKind.Sequential)]
    public struct AlarmAttributes
    {
        public nuint Counter;
        public int ValueType;
        public SyncValue WaitValue;
        public int TestType;
        public SyncValue Delta;
        public int Events;
        public int State;
    }

    [LibraryImport(Lib)] public static partial int XSyncQueryExtension(nint display, out int eventBase, out int errorBase);
    [LibraryImport(Lib)] public static partial int XSyncInitialize(nint display, out int major, out int minor);
    [LibraryImport(Lib)] public static partial SystemCounter* XSyncListSystemCounters(nint display, out int count);
    [LibraryImport(Lib)] public static partial void XSyncFreeSystemCounterList(SystemCounter* list);
    [LibraryImport(Lib)] public static partial int XSyncQueryCounter(nint display, nuint counter, out SyncValue value);
    [LibraryImport(Lib)] public static partial nuint XSyncCreateAlarm(nint display, nuint mask, AlarmAttributes* attrs);
    [LibraryImport(Lib)] public static partial int XSyncChangeAlarm(nint display, nuint alarm, nuint mask, AlarmAttributes* attrs);
    [LibraryImport(Lib)] public static partial int XSyncDestroyAlarm(nint display, nuint alarm);

    [LibraryImport(Lib)] public static partial int DPMSQueryExtension(nint display, out int eventBase, out int errorBase);
    [LibraryImport(Lib)] public static partial int DPMSCapable(nint display);
    [LibraryImport(Lib)] public static partial int DPMSInfo(nint display, out ushort level, out byte enabled);
}

/// The X-Resource extension: the process behind a window, as the X server sees it on the window's connection.
internal static unsafe partial class XRes
{
    const string Lib = "libXRes.so.1";
    public const uint PidMask = 1 << 1; // XRES_CLIENT_ID_PID_MASK

    [StructLayout(LayoutKind.Sequential)] public struct ClientIdSpec { public nuint Client; public uint Mask; }
    [StructLayout(LayoutKind.Sequential)] public struct ClientIdValue { public ClientIdSpec Spec; public nint Length; public nint Value; }

    [LibraryImport(Lib)] public static partial int XResQueryExtension(nint display, out int eventBase, out int errorBase);
    [LibraryImport(Lib)] public static partial int XResQueryClientIds(nint display, nint specCount, ClientIdSpec* specs, out nint idCount, out ClientIdValue* ids);
    [LibraryImport(Lib)] public static partial int XResGetClientPid(ClientIdValue* value);
    [LibraryImport(Lib)] public static partial void XResClientIdsDestroy(nint idCount, ClientIdValue* ids);
}

internal static unsafe partial class Libc
{
    const string Lib = "libc";
    public const int CLOCK_REALTIME = 0, CLOCK_MONOTONIC = 1, CLOCK_BOOTTIME = 7;
    public const short POLLIN = 1, POLLOUT = 4;
    public const int TFD_TIMER_ABSTIME = 1, TFD_TIMER_CANCEL_ON_SET = 2, ECANCELED = 125, EINTR = 4;

    [StructLayout(LayoutKind.Sequential)] public struct Timespec { public long Sec; public long Nsec; }
    [StructLayout(LayoutKind.Sequential)] public struct ITimerspec { public Timespec Interval; public Timespec Value; }
    [StructLayout(LayoutKind.Sequential)] public struct PollFd { public int Fd; public short Events; public short Revents; }

    [LibraryImport(Lib)] public static partial int clock_gettime(int clock, out Timespec ts);
    [LibraryImport(Lib, SetLastError = true)] public static partial int poll(PollFd* fds, nuint count, int timeoutMs);
    [LibraryImport(Lib, SetLastError = true)] public static partial int pipe(int* fds);
    [LibraryImport(Lib, SetLastError = true)] public static partial nint read(int fd, void* buf, nuint count);
    [LibraryImport(Lib, SetLastError = true)] public static partial nint write(int fd, void* buf, nuint count);
    [LibraryImport(Lib, SetLastError = true)] public static partial int timerfd_create(int clock, int flags);
    [LibraryImport(Lib, SetLastError = true)] public static partial int timerfd_settime(int fd, int flags, ITimerspec* value, ITimerspec* old);
}

/// sd-bus from libsystemd, through calls with fixed arguments only (no varargs).
internal static unsafe partial class SdBus
{
    const string Lib = "libsystemd.so.0";

    [StructLayout(LayoutKind.Sequential)] public struct Error { public nint Name; public nint Message; public int NeedFree; }

    [LibraryImport(Lib)] public static partial int sd_bus_open_system(nint* bus);
    [LibraryImport(Lib)] public static partial int sd_bus_open_user(nint* bus);
    [LibraryImport(Lib)] public static partial nint sd_bus_flush_close_unref(nint bus);
    [LibraryImport(Lib)] public static partial int sd_bus_set_method_call_timeout(nint bus, ulong usec);
    [LibraryImport(Lib)] public static partial nint sd_bus_slot_unref(nint slot);
    [LibraryImport(Lib)] public static partial int sd_bus_get_fd(nint bus);
    [LibraryImport(Lib)] public static partial int sd_bus_get_events(nint bus);
    [LibraryImport(Lib)] public static partial int sd_bus_get_timeout(nint bus, ulong* usec);
    [LibraryImport(Lib)] public static partial int sd_bus_process(nint bus, nint* message);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)]
    public static partial int sd_bus_match_signal(nint bus, nint* slot, string? sender, string? path, string? iface, string? member,
        delegate* unmanaged<nint, nint, Error*, int> callback, nint userdata);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)]
    public static partial int sd_bus_get_property(nint bus, string destination, string path, string iface, string member, Error* error, nint* reply, string type);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)]
    public static partial int sd_bus_message_new_method_call(nint bus, nint* message, string destination, string path, string iface, string member);
    [LibraryImport(Lib)] public static partial int sd_bus_message_append_basic(nint message, byte type, void* value);
    [LibraryImport(Lib)] public static partial int sd_bus_call(nint bus, nint message, ulong usec, Error* error, nint* reply);
    [LibraryImport(Lib)] public static partial int sd_bus_message_read_basic(nint message, byte type, void* value);
    [LibraryImport(Lib)] public static partial nint sd_bus_message_unref(nint message);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)] public static partial int sd_bus_request_name(nint bus, string name, ulong flags);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)]
    public static partial int sd_bus_add_object(nint bus, nint* slot, string path, delegate* unmanaged<nint, nint, Error*, int> callback, nint userdata);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)] public static partial int sd_bus_message_is_method_call(nint message, string iface, string member);
    [LibraryImport(Lib)] public static partial nint sd_bus_message_get_sender(nint message);
    [LibraryImport(Lib)] public static partial int sd_bus_message_get_expect_reply(nint message);
    [LibraryImport(Lib)] public static partial int sd_bus_message_new_method_return(nint call, nint* reply);
    [LibraryImport(Lib)] public static partial int sd_bus_send(nint bus, nint message, ulong* cookie);
    [LibraryImport(Lib)] public static partial void sd_bus_error_free(Error* error);
}

/// libwayland-client, through its array marshalling (no varargs). Interfaces not in the library are described by hand.
internal static unsafe partial class Wl
{
    const string Lib = "libwayland-client.so.0";
    public const uint MarshalDestroy = 1;

    [StructLayout(LayoutKind.Explicit, Size = 8)]
    public struct Argument
    {
        [FieldOffset(0)] public uint U;
        [FieldOffset(0)] public nint P;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct Message { public nint Name, Signature, Types; }

    [StructLayout(LayoutKind.Sequential)]
    public struct Interface { public nint Name; public int Version, MethodCount; public Message* Methods; public int EventCount; public Message* Events; }

    [LibraryImport(Lib)] public static partial nint wl_display_connect(nint name);
    [LibraryImport(Lib)] public static partial void wl_display_disconnect(nint display);
    [LibraryImport(Lib)] public static partial int wl_display_get_fd(nint display);
    [LibraryImport(Lib)] public static partial int wl_display_roundtrip(nint display);
    [LibraryImport(Lib)] public static partial int wl_display_dispatch_pending(nint display);
    [LibraryImport(Lib)] public static partial int wl_display_prepare_read(nint display);
    [LibraryImport(Lib)] public static partial int wl_display_read_events(nint display);
    [LibraryImport(Lib)] public static partial void wl_display_cancel_read(nint display);
    [LibraryImport(Lib)] public static partial int wl_display_flush(nint display);
    [LibraryImport(Lib)] public static partial nint wl_proxy_marshal_array_flags(nint proxy, uint opcode, Interface* iface, uint version, uint flags, Argument* args);
    [LibraryImport(Lib)] public static partial int wl_proxy_add_listener(nint proxy, nint* implementation, nint data);
    [LibraryImport(Lib)] public static partial uint wl_proxy_get_version(nint proxy);

    public static Interface* Export(string name) => (Interface*)NativeLibrary.GetExport(NativeLibrary.Load(Lib), name);
}
