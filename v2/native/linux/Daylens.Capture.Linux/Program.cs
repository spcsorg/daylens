// Daylens V2 capture helper for Linux. Reports facts as protocol v1 lines on stdout; decides nothing.
// Spec: v2/protocol/PROTOCOL.md. The window in front and idle come from X11; the lock and sleep from logind.

using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using Daylens.Capture.Core;

namespace Daylens.Capture.Linux;

internal static unsafe class Program
{
    const string Version = "2.0.0-dev";

    static Emitter _emitter = null!;
    static readonly Resolver _resolver = new();
    static IdleScheduler _idle = null!;
    static readonly StateWatch _watch = new();
    static readonly ConcurrentQueue<string> _ops = new();
    static volatile bool _shutdownRequested;
    static int _heartbeatS, _idleThresholdS, _reconcileS, _wakeRead, _wakeWrite = -1, _clockFd = -1;
    static long _wallOffsetMs;
    static Stream _stdout = null!;

    // X11: null when there is no X server to read (a Wayland session, or no display).
    static nint _x;
    static nuint _root, _active, _alarm, _idleCounter;
    static nuint _netActiveWindow, _netWmName, _wmName, _utf8String, _wmClientMachine, _wmClass;
    static int _syncEventBase = -1;
    static bool _dpms, _xres;
    // Window managers clear the active window for a moment while switching; nothing in front is reported once it lasts.
    const long NoneSettleMs = 300;
    static long _noneDueMs = long.MaxValue;

    // What was last reported.
    static AppInfo? _app;
    static WindowInfo? _window;
    static SessionRead? _session;
    static bool _locked, _asleep;

    static int Main(string[] args)
    {
        if (args.Contains("--ordering-point"))
        {
            var boot = Clock.BootId();
            using var writer = new System.Text.Json.Utf8JsonWriter(Console.OpenStandardOutput());
            writer.WriteStartObject();
            writer.WriteString("boot", boot);
            writer.WriteNumber("mono_us", Clock.MonoUs());
            writer.WriteString("boot_identity", BootIdentity.IsFromKernel(boot) ? "kernel" : "clock");
            writer.WriteEndObject();
            writer.Flush();
            return 0;
        }
        _heartbeatS = IntArg(args, "--heartbeat-s", 15, 3600);
        _idleThresholdS = IntArg(args, "--idle-threshold-s", 120, 86400);
        _reconcileS = IntArg(args, "--reconcile-s", 60, 86400);
        _stdout = Console.OpenStandardOutput();
        var bootId = Clock.BootId();
        _emitter = new Emitter(Guid.NewGuid().ToString(), bootId, "linux", WriteStdout);
        _idle = new IdleScheduler(_idleThresholdS);
        Emit("hello", "helper", Obs.Hello(Clock.AwakeUs(), "daylens-capture-linux", Version, Environment.ProcessId, RuntimeInformation.OSDescription, _heartbeatS, _idleThresholdS, _reconcileS, BootIdentity.IsFromKernel(bootId)));

        OpenX();
        try { Logind.Open(SessionChanged, Sleep); }
        catch (DllNotFoundException) { Diag.Write("logind_unavailable"); }
        _session = Logind.ReadSession();
        _locked = _session?.Locked == true;
        OpenClockWatch();
        var fds = stackalloc int[2];
        if (Libc.pipe(fds) != 0) { Diag.Write("pipe_failed"); return 2; }
        (_wakeRead, _wakeWrite) = (fds[0], fds[1]);
        new Thread(ReadControl) { IsBackground = true, Name = "daylens.capture.stdin" }.Start();

        Snapshot();
        Diag.Write("started");
        Run();
        return 0;
    }

    static int IntArg(string[] args, string name, int fallback, int max)
    {
        var i = Array.IndexOf(args, name);
        return i >= 0 && i + 1 < args.Length && int.TryParse(args[i + 1], out var v) && v > 0 && v <= max ? v : fallback;
    }

    static void WriteStdout(byte[] line)
    {
        try
        {
            _stdout.Write(line);
            _stdout.Flush();
        }
        catch (IOException) { Environment.Exit(0); } // the reader is gone
    }

    static void Emit(string kind, string source, Action<System.Text.Json.Utf8JsonWriter> obs, EventTime? time = null) =>
        _emitter.Emit(kind, source, time ?? Clock.Now(), obs, kind is "focus" or "input" ? Emitter.Priority.Normal : Emitter.Priority.Critical);

    static Registrations Registered => new(Focus: _x != 0, Session: Logind.HasSession, Power: Logind.Connected);

    // --- the main loop: X events, logind, control lines, clock changes and timers, all on this thread -------------

    static void Run()
    {
        var awake = Clock.AwakeUs() / 1000;
        long nextHeartbeat = awake + _heartbeatS * 1000L, nextReconcile = awake + _reconcileS * 1000L;
        var fds = stackalloc Libc.PollFd[4];
        while (true)
        {
            if (_x != 0) DrainX();
            var now = Clock.AwakeUs() / 1000;
            if (now >= nextHeartbeat)
            {
                Emit("heartbeat", "helper", Obs.Heartbeat(Clock.AwakeUs(), Registered, ChannelState.Ok, 0, _emitter.Dropped));
                nextHeartbeat = now + _heartbeatS * 1000L;
            }
            if (now >= nextReconcile)
            {
                Reconcile();
                nextReconcile = now + _reconcileS * 1000L;
            }
            if (now >= _noneDueMs)
            {
                _noneDueMs = long.MaxValue;
                Focus(null, settled: true);
            }
            var timeout = (int)Math.Max(0, Math.Min(Math.Min(nextHeartbeat, nextReconcile), _noneDueMs) - now);
            if (Logind.TimeoutMs() is >= 0 and var t) timeout = Math.Min(timeout, t);
            var n = 0;
            fds[n++] = new Libc.PollFd { Fd = _wakeRead, Events = Libc.POLLIN };
            fds[n++] = new Libc.PollFd { Fd = _x == 0 ? -1 : X.XConnectionNumber(_x), Events = Libc.POLLIN };
            fds[n++] = new Libc.PollFd { Fd = Logind.Fd, Events = Logind.Events };
            fds[n++] = new Libc.PollFd { Fd = _clockFd, Events = Libc.POLLIN };
            if (_x != 0 && X.XPending(_x) > 0) timeout = 0;
            if (Libc.poll(fds, (nuint)n, timeout) < 0 && Marshal.GetLastPInvokeError() != Libc.EINTR) { Diag.Write("poll_failed"); Thread.Sleep(100); }
            if ((fds[0].Revents & Libc.POLLIN) != 0) DrainControl();
            Logind.Process();
            if ((fds[3].Revents & Libc.POLLIN) != 0) ClockChanged();
        }
    }

    static void DrainControl()
    {
        var buf = stackalloc byte[64];
        Libc.read(_wakeRead, buf, 64);
        while (_ops.TryDequeue(out var op))
        {
            if (op == "shutdown")
            {
                Emit("bye", "helper", Obs.Bye("shutdown"));
                _emitter.Flush(TimeSpan.FromSeconds(1));
                Environment.Exit(0);
            }
            if (op == "snapshot") Snapshot();
        }
    }

    static void ReadControl()
    {
        using var stdin = new StreamReader(Console.OpenStandardInput());
        string? line;
        while ((line = stdin.ReadLine()) is not null)
        {
            var op = line.Replace(" ", "");
            if (op.Contains("\"op\":\"shutdown\""))
            {
                _shutdownRequested = true;
                Post("shutdown");
            }
            else if (op.Contains("\"op\":\"snapshot\"")) Post("snapshot");
        }
        // The capture service is gone. A requested shutdown gets a moment to write bye first.
        if (_shutdownRequested) Thread.Sleep(2000);
        Environment.Exit(0);
    }

    static void Post(string op)
    {
        _ops.Enqueue(op);
        byte b = 1;
        Libc.write(_wakeWrite, &b, 1);
    }

    // --- snapshot and reconcile -----------------------------------------------------------------------------------

    static void Snapshot()
    {
        Emit("power", "dpms", Obs.Power(_watch.SnapshotDisplay(DisplayState()), snapshot: true));
        _session = Logind.ReadSession();
        var state = Sessions.State(_session);
        _watch.NoteLock(state);
        SetLocked(_session?.Locked == true);
        Emit("session", "logind", Obs.Session(state, true));
        if (_x == 0) return;
        Focus(FocusTrigger.Snapshot);
        CheckIdle(snapshot: true);
    }

    // A notice can be missed while the machine stays awake, so the display, the lock and the window are read again.
    static void Reconcile()
    {
        if (Clock.RefreshTimeZone()) Emit("clock", "reconcile", Obs.Clock("timezone_changed"));
        if (_watch.ReadDisplay(DisplayState()) is { } display) Emit("power", "reconcile", Obs.Power(display, snapshot: true));
        var read = Logind.ReadSession();
        if (_watch.ReadLock(Sessions.State(read)) is { } state)
        {
            _session = read;
            SetLocked(read?.Locked == true);
            Emit("session", "reconcile", Obs.Session(state, true));
        }
        if (_x != 0) Focus(FocusTrigger.Reconcile);
    }

    // --- logind ---------------------------------------------------------------------------------------------------

    static void SessionChanged()
    {
        var read = Logind.ReadSession();
        var time = Clock.Now();
        if (read is { } now && _session is { } before) foreach (var change in Sessions.Changes(before, now)) Emit("session", "logind", Obs.Session(change, false), time);
        else if (_watch.Lock != Sessions.State(read)) Emit("session", "logind", Obs.Session(Sessions.State(read), read is null), time);
        _session = read;
        _watch.NoteLock(Sessions.State(read));
        SetLocked(read?.Locked == true);
    }

    static void Sleep(bool start)
    {
        Emit("power", "logind", Obs.Power(start ? "sleep" : "resume"));
        _asleep = start;
        if (start) ArmIdle();
        else
        {
            _idle.MarkResume(Clock.MonoUs());
            CheckIdle();
        }
    }

    // While the screen is locked or the machine asleep, idle is not watched; the first check after reports it.
    static void SetLocked(bool locked)
    {
        if (_locked == locked) return;
        _locked = locked;
        if (!locked) CheckIdle(); else ArmIdle();
    }

    // --- clock changes --------------------------------------------------------------------------------------------

    // A timer set far ahead on the wall clock, cancelled by the kernel whenever the wall clock is set, and on every
    // resume, which moves the wall clock and the boot clock together.
    static void OpenClockWatch()
    {
        _clockFd = Libc.timerfd_create(Libc.CLOCK_REALTIME, 0);
        if (_clockFd < 0) { Diag.Write("clock_watch_failed"); return; }
        _wallOffsetMs = WallClock.Offset(Clock.WallMs(), Clock.MonoUs());
        ArmClockWatch();
    }

    static void ArmClockWatch()
    {
        var spec = new Libc.ITimerspec { Value = new Libc.Timespec { Sec = long.MaxValue / 2 } };
        Libc.timerfd_settime(_clockFd, Libc.TFD_TIMER_ABSTIME | Libc.TFD_TIMER_CANCEL_ON_SET, &spec, null);
    }

    static void ClockChanged()
    {
        ulong expirations;
        if (Libc.read(_clockFd, &expirations, 8) < 0 && Marshal.GetLastPInvokeError() == Libc.ECANCELED)
        {
            var offset = WallClock.Offset(Clock.WallMs(), Clock.MonoUs());
            if (WallClock.WasSet(_wallOffsetMs, offset)) Emit("clock", "timerfd", Obs.Clock("time_changed"));
            _wallOffsetMs = offset;
        }
        ArmClockWatch();
    }

    // --- X11: the window in front ---------------------------------------------------------------------------------

    static void OpenX()
    {
        // Under Wayland, DISPLAY is XWayland, which sees only the windows of X apps.
        if (Environment.GetEnvironmentVariable("XDG_SESSION_TYPE") == "wayland" || Environment.GetEnvironmentVariable("WAYLAND_DISPLAY") is { Length: > 0 }) { Diag.Write("wayland_session"); return; }
        try { _x = X.XOpenDisplay(0); }
        catch (DllNotFoundException) { Diag.Write("x11_unavailable"); return; }
        if (_x == 0) { Diag.Write("x11_open_failed"); return; }
        X.XSetErrorHandler(&OnXError);
        X.XSetIOErrorHandler(&OnXIOError);
        _root = X.XDefaultRootWindow(_x);
        _netActiveWindow = X.XInternAtom(_x, "_NET_ACTIVE_WINDOW", 0);
        _netWmName = X.XInternAtom(_x, "_NET_WM_NAME", 0);
        _wmName = X.XInternAtom(_x, "WM_NAME", 0);
        _utf8String = X.XInternAtom(_x, "UTF8_STRING", 0);
        _wmClientMachine = X.XInternAtom(_x, "WM_CLIENT_MACHINE", 0);
        _wmClass = X.XInternAtom(_x, "WM_CLASS", 0);
        X.XSelectInput(_x, _root, (nint)X.PropertyChangeMask);
        try { _xres = XRes.XResQueryExtension(_x, out _, out _) != 0; }
        catch (DllNotFoundException) { }
        if (!_xres) Diag.Write("xres_unavailable");
        try
        {
            _dpms = Xext.DPMSQueryExtension(_x, out _, out _) != 0;
            OpenIdle();
        }
        catch (DllNotFoundException) { Diag.Write("xext_unavailable"); }
    }

    // A window can close between its event and its read; that read fails and the next event corrects it.
    [UnmanagedCallersOnly]
    static int OnXError(nint display, nint error) => 0;

    [UnmanagedCallersOnly]
    static int OnXIOError(nint display)
    {
        Diag.Write("x11_connection_lost");
        Environment.Exit(3);
        return 0;
    }

    static void DrainX()
    {
        X.XEvent ev;
        while (X.XPending(_x) > 0)
        {
            X.XNextEvent(_x, &ev);
            if (ev.Type == X.PropertyNotify)
            {
                if (ev.Window == _root && ev.Atom == _netActiveWindow) Focus(null);
                else if (ev.Window == _active && (ev.Atom == _netWmName || ev.Atom == _wmName)) Focus(null);
            }
            else if (_syncEventBase >= 0 && ev.Type == _syncEventBase + Xext.AlarmNotify) CheckIdle();
        }
    }

    static byte[]? Property(nuint window, nuint property, out nuint type, out int format)
    {
        type = 0;
        format = 0;
        if (X.XGetWindowProperty(_x, window, property, 0, 4096, 0, 0, out type, out format, out var items, out _, out var data) != 0 || data == 0) return null;
        try
        {
            var unit = format switch { 8 => 1, 16 => 2, 32 => sizeof(nint), _ => 0 };
            var bytes = new byte[(int)items * unit];
            Marshal.Copy(data, bytes, 0, bytes.Length);
            return bytes;
        }
        finally { X.XFree(data); }
    }

    static long? Cardinal(nuint window, nuint property) =>
        Property(window, property, out _, out var format) is { Length: >= 8 } b && format == 32 ? BitConverter.ToInt64(b) : null;

    static string? Text(nuint window, nuint property) =>
        Property(window, property, out var type, out var format) is { } b && format == 8 ? Titles.Decode(b, utf8: type == _utf8String) : null;

    static string? Title(nuint window) => Text(window, _netWmName) ?? Text(window, _wmName);

    static void Focus(FocusTrigger? asked, bool settled = false)
    {
        var time = Clock.Now();
        var active = Cardinal(_root, _netActiveWindow) is long w ? (nuint)w : 0;
        if (active == 0 && asked is not FocusTrigger.Snapshot && !settled && _app is { IdentityState: not IdentityState.None })
        {
            if (_noneDueMs == long.MaxValue) _noneDueMs = Clock.AwakeUs() / 1000 + NoneSettleMs;
            return;
        }
        if (active != 0) _noneDueMs = long.MaxValue;
        if (active != _active)
        {
            _active = active;
            if (active != 0) X.XSelectInput(_x, active, (nint)X.PropertyChangeMask);
        }
        AppInfo app;
        WindowInfo window;
        if (active == 0)
        {
            app = AppInfo.NoneInFront;
            window = new WindowInfo(null, null, TitleState.NoWindow);
        }
        else
        {
            // WM_CLASS is the instance name and the class name, each ending in a NUL.
            var cls = Property(active, _wmClass, out _, out _) is { } c ? System.Text.Encoding.Latin1.GetString(c).Split('\0') : [];
            static string? Part(string[] parts, int i) => i < parts.Length && parts[i].Length > 0 ? parts[i] : null;
            app = _resolver.Resolve(Pid(active), Text(active, _wmClientMachine), Part(cls, 1), Part(cls, 0));
            window = WindowInfo.Read($"0x{active:x}", Title(active));
        }
        FocusTrigger? trigger = asked switch
        {
            FocusTrigger.Snapshot => FocusTrigger.Snapshot,
            // Any change to the app, its link handling and engine included, since privacy is decided from them.
            _ when app != _app => asked ?? FocusTrigger.AppChanged,
            _ when window.Window != _window?.Window => asked ?? FocusTrigger.WindowChanged,
            _ when window.Title != _window?.Title || window.TitleState != _window?.TitleState => asked ?? FocusTrigger.TitleChanged,
            _ => null,
        };
        if (trigger is not { } t) return;
        _app = app;
        _window = window;
        Emit("focus", t == FocusTrigger.Reconcile ? "reconcile" : "x11", Obs.Focus(t, app, window), time);
    }

    // Not _NET_WM_PID, which a sandboxed app (Flatpak) sets from inside its own process namespace.
    static int? Pid(nuint window)
    {
        if (!_xres) return null;
        var spec = new XRes.ClientIdSpec { Client = window, Mask = XRes.PidMask };
        if (XRes.XResQueryClientIds(_x, 1, &spec, out var count, out var ids) != 0) return null; // Success is 0
        try
        {
            for (var i = 0; i < count; i++)
                if (ids[i].Spec.Mask == XRes.PidMask && XRes.XResGetClientPid(&ids[i]) is > 0 and var pid) return pid;
            return null;
        }
        finally { XRes.XResClientIdsDestroy(count, ids); }
    }

    static string? DisplayState()
    {
        if (_x == 0) return null;
        if (!_dpms || Xext.DPMSCapable(_x) == 0) return Displays.State(false, false, 0);
        return Xext.DPMSInfo(_x, out var level, out var enabled) != 0 ? Displays.State(true, enabled != 0, level) : null;
    }

    // --- X11: idle, from the server's IDLETIME counter and an alarm on it ----------------------------------------

    static void OpenIdle()
    {
        if (Xext.XSyncQueryExtension(_x, out var eventBase, out _) == 0 || Xext.XSyncInitialize(_x, out _, out _) == 0) { Diag.Write("xsync_unavailable"); return; }
        var list = Xext.XSyncListSystemCounters(_x, out var count);
        for (var i = 0; i < count; i++)
            if (Marshal.PtrToStringAnsi(list[i].Name) == "IDLETIME") _idleCounter = list[i].Counter;
        if (list != null) Xext.XSyncFreeSystemCounterList(list);
        if (_idleCounter == 0) { Diag.Write("idletime_unavailable"); return; }
        _syncEventBase = eventBase;
    }

    static long IdleMs() => Xext.XSyncQueryCounter(_x, _idleCounter, out var v) != 0 ? ((long)v.Hi << 32) | v.Lo : 0;

    static void CheckIdle(bool snapshot = false)
    {
        if (_idleCounter == 0) return;
        var time = Clock.Now();
        var idleMs = IdleMs();
        var d = _idle.Evaluate(idleMs / 1000.0, time.MonoUs);
        var report = d.Emit ?? (snapshot || d.Returned ? _idle.Idle : null);
        if (report is bool idle) Emit("input", "xsync", Obs.Input(idle, time.WallMs - idleMs, _idleThresholdS, snapshot && !d.Returned), time);
        ArmIdle(idleMs);
    }

    static void ArmIdle(long? idleMs = null)
    {
        if (_idleCounter == 0) return;
        if (_locked || _asleep)
        {
            if (_alarm != 0) Xext.XSyncDestroyAlarm(_x, _alarm);
            _alarm = 0;
            X.XFlush(_x);
            return;
        }
        var (value, rising) = IdleWatch.Next(_idle.Idle == true, _idle.ResumeBoundaryUs is not null, idleMs ?? IdleMs(), _idleThresholdS * 1000L);
        var attrs = new Xext.AlarmAttributes
        {
            Counter = _idleCounter,
            ValueType = Xext.Absolute,
            WaitValue = new Xext.SyncValue { Hi = (int)(value >> 32), Lo = (uint)value },
            TestType = rising ? Xext.PositiveComparison : Xext.NegativeTransition,
            Events = 1,
        };
        if (_alarm == 0) _alarm = Xext.XSyncCreateAlarm(_x, Xext.AllAlarmFields, &attrs);
        else Xext.XSyncChangeAlarm(_x, _alarm, Xext.AllAlarmFields, &attrs);
        X.XFlush(_x);
        // Input after the read and before the alarm was set has already brought the counter below it, so it never fires.
        if (!rising && IdleMs() < value) CheckIdle();
    }
}
