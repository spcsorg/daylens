// Daylens V2 capture helper for Linux. Reports facts as protocol v1 lines on stdout; decides nothing.
// Spec: v2/protocol/PROTOCOL.md. The window in front comes from X11, or under Wayland from the compositor's Daylens add-on;
// idle from X11, GNOME or the Wayland idle protocol; the lock and sleep from logind.

using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using Daylens.Capture.Core;

namespace Daylens.Capture.Linux;

internal static unsafe class Program
{
    const string Version = "2.0.0-dev";
    // A blocked call cannot be cancelled; restarting the helper frees it.
    const long ResolverStuckExitMs = 30_000;
    // DPMS sends no event when the display turns off, so it is read this often.
    const long DisplayCheckMs = 5_000;

    static Emitter _emitter = null!;
    static Resolver _resolver = null!;
    static IdleScheduler _idle = null!;
    static IIdleSource? _idleSource;
    static readonly StateWatch _watch = new();
    static readonly RegistrationRetry _registrations = new();
    static readonly ConcurrentQueue<string> _ops = new();
    static volatile bool _shutdownRequested;
    static int _heartbeatS, _idleThresholdS, _reconcileS, _wakeRead, _wakeWrite = -1, _clockFd = -1;
    static long _wallOffsetMs, _nextRegisterMs = long.MaxValue;
    static Stream _stdout = null!;

    // X11: null when there is no X server to read (a Wayland session, or no display).
    static nint _x;
    static nuint _root, _active;
    static nuint _netActiveWindow, _netWmName, _wmName, _utf8String, _wmClientMachine, _wmClass;
    static int _syncEventBase = -1;
    static bool _dpms, _xres;
    // Window managers clear the active window for a moment while switching; nothing in front is reported once it lasts.
    const long NoneSettleMs = 300;
    static long _noneDueMs = long.MaxValue;

    // Under Wayland: the window the compositor last reported, and whether the last one sent was a window.
    static (string Source, WindowInfo Info, int? Pid, string? App)? _front;
    static bool _wayland, _frontShown;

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
        _resolver = new Resolver(_emitter);
        _idle = new IdleScheduler(_idleThresholdS);
        Emit("hello", "helper", Obs.Hello(Clock.AwakeUs(), "daylens-capture-linux", Version, Environment.ProcessId, RuntimeInformation.OSDescription, _heartbeatS, _idleThresholdS, _reconcileS, BootIdentity.IsFromKernel(bootId)));

        _wayland = Wayland.IsSession();
        if (_wayland) Diag.Write("wayland_session");
        else OpenX();
        if (_idleSource is null) OpenDesktopIdle();
        Logind.Init(SessionChanged, Sleep);
        RetryRegistrations();
        _session = Logind.ReadSession();
        _locked = _session?.Locked == true;
        OpenClockWatch();
        var fds = stackalloc int[2];
        if (Libc.pipe(fds) != 0) { Diag.Write("pipe_failed"); return 2; }
        (_wakeRead, _wakeWrite) = (fds[0], fds[1]);
        new Thread(ReadControl) { IsBackground = true, Name = "daylens.capture.stdin" }.Start();

        Snapshot();
        // Straight away, so the app learns what this session can record before the first interval.
        Heartbeat();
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

    static void Heartbeat()
    {
        var stall = _resolver.StallMs;
        if (stall > ResolverStuckExitMs)
        {
            Diag.Write("resolver_stuck_exit");
            Environment.Exit(70);
        }
        if (_x == 0) Compositor.CheckSilent(Clock.AwakeUs() / 1000);
        var registrations = _registrations.Report();
        if (_x == 0) registrations = registrations with { Focus = registrations.Focus && Compositor.Reported };
        Emit("heartbeat", "helper", Obs.Heartbeat(Clock.AwakeUs(), registrations, TitleChannel.State(stall, false), stall, _emitter.Dropped));
    }

    // --- the main loop: X events, the buses, Wayland, control lines, clock changes and timers, all on this thread ----

    static void Run()
    {
        var awake = Clock.AwakeUs() / 1000;
        long nextHeartbeat = awake + _heartbeatS * 1000L, nextReconcile = awake + _reconcileS * 1000L;
        var nextDisplay = _dpms ? awake + DisplayCheckMs : long.MaxValue;
        var fds = stackalloc Libc.PollFd[7];
        while (true)
        {
            if (_x != 0) DrainX();
            var now = Clock.AwakeUs() / 1000;
            if (now >= nextHeartbeat)
            {
                Heartbeat();
                nextHeartbeat = now + _heartbeatS * 1000L;
            }
            if (now >= nextReconcile)
            {
                Reconcile();
                nextReconcile = now + _reconcileS * 1000L;
            }
            if (now >= nextDisplay)
            {
                if (_watch.ReadDisplay(DisplayState()) is { } display) Emit("power", "dpms", Obs.Power(display, snapshot: true));
                nextDisplay = now + DisplayCheckMs;
            }
            if (now >= _nextRegisterMs) RetryRegistrations();
            if (now >= _noneDueMs)
            {
                _noneDueMs = long.MaxValue;
                Focus(null, settled: true);
            }
            var due = Math.Min(Math.Min(Math.Min(nextHeartbeat, nextReconcile), Math.Min(nextDisplay, _nextRegisterMs)), _noneDueMs);
            var timeout = (int)Math.Clamp(due - now, 0, int.MaxValue);
            var system = Logind.Connection;
            var session = Gnome.Connection;
            var compositor = Compositor.Connection;
            if (system?.TimeoutMs() is >= 0 and var ts) timeout = Math.Min(timeout, ts);
            if (session?.TimeoutMs() is >= 0 and var tu) timeout = Math.Min(timeout, tu);
            if (compositor?.TimeoutMs() is >= 0 and var tc) timeout = Math.Min(timeout, tc);
            fds[0] = new Libc.PollFd { Fd = _wakeRead, Events = Libc.POLLIN };
            fds[1] = new Libc.PollFd { Fd = _x == 0 ? -1 : X.XConnectionNumber(_x), Events = Libc.POLLIN };
            fds[2] = new Libc.PollFd { Fd = system?.Fd ?? -1, Events = system?.Events ?? 0 };
            fds[3] = new Libc.PollFd { Fd = session?.Fd ?? -1, Events = session?.Events ?? 0 };
            fds[4] = new Libc.PollFd { Fd = _clockFd, Events = Libc.POLLIN };
            fds[5] = new Libc.PollFd { Fd = Wayland.BeforePoll(), Events = Libc.POLLIN };
            fds[6] = new Libc.PollFd { Fd = compositor?.Fd ?? -1, Events = compositor?.Events ?? 0 };
            if (_x != 0 && X.XPending(_x) > 0) timeout = 0;
            if (Libc.poll(fds, 7, timeout) < 0 && Marshal.GetLastPInvokeError() != Libc.EINTR) { Diag.Write("poll_failed"); Thread.Sleep(100); }
            Wayland.AfterPoll((fds[5].Revents & Libc.POLLIN) != 0);
            if ((fds[0].Revents & Libc.POLLIN) != 0) DrainControl();
            if (!Logind.Process()) LoggedOut();
            if (session is not null && !session.Process())
            {
                Diag.Write("gnome_bus_lost");
                Gnome.Close();
                _idleSource = null;
            }
            if (compositor is not null && !compositor.Process()) CompositorLost();
            if ((fds[4].Revents & Libc.POLLIN) != 0) ClockChanged();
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

    // --- registrations --------------------------------------------------------------------------------------------

    static void RetryRegistrations()
    {
        var r = _registrations.Run(Clock.AwakeUs() / 1000, s => s switch
        {
            RegistrationRetry.Source.Focus => _x != 0 || (_wayland && Compositor.Open(CompositorFocus, FrontGone)),
            RegistrationRetry.Source.Session => Logind.RegisterSession(),
            RegistrationRetry.Source.Power => Logind.RegisterPower(),
            _ => true,
        });
        _nextRegisterMs = r.NextDelayMs is long ms ? Clock.AwakeUs() / 1000 + ms : long.MaxValue;
        foreach (var s in r.Recovered) Diag.Write($"{s.ToString().ToLowerInvariant()}_recovered");
        if (r.SnapshotSession) SessionSnapshot();
    }

    // The bus to logind went away; lock and sleep are retried like a failed start.
    static void LoggedOut()
    {
        var now = Clock.AwakeUs() / 1000;
        _registrations.Lost(RegistrationRetry.Source.Session, now);
        _registrations.Lost(RegistrationRetry.Source.Power, now);
        _session = null;
        _watch.NoteLock(Sessions.State(null));
        Emit("session", "logind", Obs.Session(Sessions.State(null), true));
        // A wake would have come on that bus; this code running is the machine awake.
        if (_asleep)
        {
            Emit("power", "helper", Obs.Power("resume"));
            Woke();
        }
        RetryRegistrations();
    }

    // --- snapshot and reconcile -----------------------------------------------------------------------------------

    static void Snapshot()
    {
        Emit("power", _x != 0 ? "dpms" : Gnome.Connection is not null ? "mutter" : "helper", Obs.Power(_watch.SnapshotDisplay(DisplayState()), snapshot: true));
        SessionSnapshot();
        Focus(FocusTrigger.Snapshot);
        CheckIdle(snapshot: true);
    }

    static void SessionSnapshot()
    {
        _session = Logind.ReadSession();
        var state = Sessions.State(_session);
        _watch.NoteLock(state);
        SetLocked(_session?.Locked == true);
        Emit("session", "logind", Obs.Session(state, true));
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
        // An idle watch can be missed too, and GNOME's idle monitor may not have answered at login or its bus may be back.
        if (_idleSource is null && Gnome.Open(IdleChanged, DisplayChanged)) _idleSource = new GnomeIdle();
        if (!_locked && !_asleep) CheckIdle();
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
        if (start)
        {
            _asleep = true;
            ArmIdle();
        }
        else Woke();
    }

    static void Woke()
    {
        _asleep = false;
        _idle.Reset();
        _idle.MarkResume(Clock.MonoUs());
        (_idleSource as WaylandIdle)?.Woke();
        CheckIdle();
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

    // --- the display ----------------------------------------------------------------------------------------------

    static string? DisplayState()
    {
        if (_x != 0)
        {
            if (!_dpms || Xext.DPMSCapable(_x) == 0) return Displays.State(false, false, 0);
            return Xext.DPMSInfo(_x, out var level, out var enabled) != 0 ? Displays.State(true, enabled != 0, level) : null;
        }
        return Gnome.Display();
    }

    static void DisplayChanged()
    {
        // A state that could not be read is only ever a snapshot.
        if (_watch.ReadDisplay(DisplayState()) is { } display) Emit("power", "mutter", Obs.Power(display, snapshot: display == "display_unknown"));
    }

    // --- X11: the window in front ---------------------------------------------------------------------------------

    static void OpenX()
    {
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
            OpenXIdle();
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

    // The window and its title are read here; who owns it is worked out on the resolver's thread, which can block.
    static void Focus(FocusTrigger? asked, bool settled = false)
    {
        if (_x == 0)
        {
            ReportedFocus(asked, settled);
            return;
        }
        var time = Clock.Now();
        var active = Cardinal(_root, _netActiveWindow) is long w ? (nuint)w : 0;
        if (active == 0 && asked is not FocusTrigger.Snapshot && !settled && _active != 0)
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
        if (active == 0)
        {
            Submit(new FocusWork(asked, "x11", null, null, null, null, new WindowInfo(null, null, TitleState.NoWindow), time, _resolver.Generation));
            return;
        }
        // WM_CLASS is the instance name and the class name, each ending in a NUL.
        var cls = Property(active, _wmClass, out _, out _) is { } c ? System.Text.Encoding.Latin1.GetString(c).Split('\0') : [];
        static string? Part(string[] parts, int i) => i < parts.Length && parts[i].Length > 0 ? parts[i] : null;
        var window = WindowInfo.Read($"0x{active:x}", Title(active));
        Submit(new FocusWork(asked, "x11", Pid(active), Text(active, _wmClientMachine), Part(cls, 1), Part(cls, 0), window, time, _resolver.Generation));
    }

    static void Submit(FocusWork work)
    {
        // A stuck resolver must not hold back focus changes; they are reported without the app meanwhile.
        if (_resolver.StallMs > TitleChannel.StalledAfterMs)
        {
            _resolver.Abandon();
            var app = work.Info.Window is null ? AppInfo.NoneInFront : AppInfo.Unknown(work.Pid, IdentityState.Timeout);
            Emit("focus", work.Asked == FocusTrigger.Reconcile ? "reconcile" : work.Source, Obs.Focus(work.Asked ?? FocusTrigger.AppChanged, app, work.Info), work.Time);
            return;
        }
        _resolver.Submit(work);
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

    // --- Wayland: the window in front, from the compositor ------------------------------------------------------

    static void CompositorFocus(string source, string window, string appId, string title, int pid)
    {
        var info = Compositors.Window(window, title);
        var shown = info.Window is not null;
        _front = (source, info, shown && pid > 0 ? pid : null, shown ? Compositors.AppHint(appId) : null);
        ReportedFocus(null, settled: false);
    }

    // As on X11, nothing in front is reported only once it lasts.
    static void ReportedFocus(FocusTrigger? asked, bool settled)
    {
        if (_front is not { } front) return;
        var none = front.Info.Window is null;
        if (none && asked is not FocusTrigger.Snapshot && !settled && _frontShown)
        {
            if (_noneDueMs == long.MaxValue) _noneDueMs = Clock.AwakeUs() / 1000 + NoneSettleMs;
            return;
        }
        if (!none) _noneDueMs = long.MaxValue;
        _frontShown = !none;
        Submit(new FocusWork(asked, front.Source, front.Pid, null, front.App, null, front.Info, Clock.Now(), _resolver.Generation));
    }

    // The add-on stopped: what it last reported is no longer known to be in front.
    static void FrontGone()
    {
        if (_front is { } front && _frontShown) Submit(new FocusWork(null, front.Source, null, null, null, null, new WindowInfo(null, null, TitleState.NoWindow), Clock.Now(), _resolver.Generation));
        (_front, _frontShown, _noneDueMs) = (null, false, long.MaxValue);
    }

    // The bus went away, and the name with it: the compositor's next report, once the name is back, shows the window again.
    static void CompositorLost()
    {
        Diag.Write("compositor_bus_lost");
        Compositor.Close();
        FrontGone();
        _registrations.Lost(RegistrationRetry.Source.Focus, Clock.AwakeUs() / 1000);
        RetryRegistrations();
    }

    // --- idle -----------------------------------------------------------------------------------------------------

    static void OpenXIdle()
    {
        if (Xext.XSyncQueryExtension(_x, out var eventBase, out _) == 0 || Xext.XSyncInitialize(_x, out _, out _) == 0) { Diag.Write("xsync_unavailable"); return; }
        nuint counter = 0;
        var list = Xext.XSyncListSystemCounters(_x, out var count);
        for (var i = 0; i < count; i++)
            if (Marshal.PtrToStringAnsi(list[i].Name) == "IDLETIME") counter = list[i].Counter;
        if (list != null) Xext.XSyncFreeSystemCounterList(list);
        if (counter == 0) { Diag.Write("idletime_unavailable"); return; }
        _syncEventBase = eventBase;
        _idleSource = new XSyncIdle(_x, counter);
    }

    // Wayland has no shared idle time: GNOME's monitor where it answers, else the Wayland idle protocol.
    static void OpenDesktopIdle()
    {
        if (Gnome.Open(IdleChanged, DisplayChanged)) _idleSource = new GnomeIdle();
        else if (Wayland.Open(_idleThresholdS * 1000L, WaylandIdleChanged)) _idleSource = new WaylandIdle(_idleThresholdS * 1000L);
        else Diag.Write("idle_unavailable");
    }

    static void IdleChanged()
    {
        if (!_locked && !_asleep) CheckIdle();
    }

    static void WaylandIdleChanged(Wayland.Watch watch, bool idled)
    {
        if (_idleSource is not WaylandIdle source) return;
        source.Saw(watch, idled);
        IdleChanged();
    }

    static void CheckIdle(bool snapshot = false)
    {
        if (_idleSource?.IdleMs() is not long idleMs) return;
        var time = Clock.Now();
        var d = _idle.Evaluate(idleMs / 1000.0, time.MonoUs);
        var report = d.Emit ?? (snapshot || d.Returned ? _idle.Idle : null);
        if (report is bool idle) Emit("input", _idleSource.Source, Obs.Input(idle, time.WallMs - idleMs, _idleThresholdS, snapshot && !d.Returned), time);
        ArmIdle(idleMs);
    }

    static void ArmIdle(long? idleMs = null)
    {
        if (_idleSource is not { } source) return;
        if (_locked || _asleep)
        {
            source.Disarm();
            return;
        }
        var (value, rising) = IdleWatch.Next(_idle.Idle == true, _idle.ResumeBoundaryUs is not null, idleMs ?? source.IdleMs() ?? 0, _idleThresholdS * 1000L);
        source.Arm(value, rising);
        // Input or idleness that arrived between the read and the watch has already passed it, so it never fires.
        if (source.IdleMs() is long now && (rising ? now >= value : now < value)) CheckIdle();
    }
}
