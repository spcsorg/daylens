using System.Globalization;
using Daylens.Capture.Core;

namespace Daylens.Capture.Linux;

/// A window to report: what the main thread read or was told of it, where from, and what it was asked for. No window is nothing in front.
internal readonly record struct FocusWork(FocusTrigger? Asked, string Source, int? Pid, string? ClientMachine, string? WmClass, string? WmInstance, WindowInfo Info, EventTime Time, long Generation);

/// Names the app that owns a window, on its own thread: its process (from the X server or the compositor), its executable from /proc, its
/// Flatpak identity, its name from its desktop entry, and the web engine it ships. Reading files can block; the main
/// thread watches how long, reports titles as stalled, and the helper exits (to be restarted) if it never returns.
internal sealed class Resolver
{
    readonly Dictionary<(int Pid, long Started, FileStamp Exe), Engine> _engines = new();
    readonly object _gate = new();
    readonly RequestQueue<FocusWork> _queue = new(256);
    readonly AutoResetEvent _wake = new(false);
    readonly Emitter _emitter;
    DesktopIndex? _desktop;
    bool _desktopComplete;
    long _desktopReadMs, _busySinceMs, _generation;
    (AppInfo App, WindowInfo Window)? _last;

    public Resolver(Emitter emitter)
    {
        _emitter = emitter;
        new Thread(() =>
        {
            while (true)
            {
                _wake.WaitOne();
                _queue.Drain(Handle, ReportLoss);
            }
        }) { IsBackground = true, Name = "daylens.capture.resolver" }.Start();
    }

    public long StallMs
    {
        get { var since = Interlocked.Read(ref _busySinceMs); return since == 0 ? 0 : Environment.TickCount64 - since; }
    }

    public long Generation => Interlocked.Read(ref _generation);

    /// Every request is kept in order; when the queue is full the oldest is dropped and reported as a loss.
    public void Submit(FocusWork w)
    {
        if (_queue.Push(w, w.Time.WallMs)) _wake.Set();
    }

    /// Called by the main thread when this one is stuck: queued work is abandoned and counted as lost.
    public void Abandon()
    {
        lock (_gate)
        {
            Interlocked.Increment(ref _generation);
            _last = null;
        }
        _queue.Clear();
    }

    void Handle(FocusWork w)
    {
        // Work from before an abandon was not reported, so it counts as lost too, including the one that was stuck.
        if (w.Generation != Generation) { _queue.CountLost(w.Time.WallMs); return; }
        Interlocked.Exchange(ref _busySinceMs, Environment.TickCount64);
        AppInfo app;
        try { app = w.Info.Window is null ? AppInfo.NoneInFront : Resolve(w.Pid, w.ClientMachine, w.WmClass, w.WmInstance); }
        catch { app = AppInfo.Unknown(w.Pid, IdentityState.AccessDenied); Diag.Write("identify_failed"); }
        Interlocked.Exchange(ref _busySinceMs, 0);
        FocusTrigger trigger;
        lock (_gate)
        {
            if (w.Generation != Generation) { _queue.CountLost(w.Time.WallMs); return; }
            if (w.Asked == FocusTrigger.Snapshot) trigger = FocusTrigger.Snapshot;
            // Any change to the app, its link handling and engine included, since privacy is decided from them.
            else if (_last is not { } last || app != last.App) trigger = w.Asked ?? FocusTrigger.AppChanged;
            else if (w.Info.Window != last.Window.Window) trigger = w.Asked ?? FocusTrigger.WindowChanged;
            else if (w.Info.Title != last.Window.Title || w.Info.TitleState != last.Window.TitleState) trigger = w.Asked ?? FocusTrigger.TitleChanged;
            else return;
            _last = (app, w.Info);
            // Under the lock, so once Abandon returns nothing from before it is emitted.
            try { _emitter.Emit("focus", trigger == FocusTrigger.Reconcile ? "reconcile" : w.Source, w.Time, Obs.Focus(trigger, app, w.Info), Emitter.Priority.Normal); }
            catch { Diag.Write("emit_failed"); }
        }
    }

    void ReportLoss(QueueLoss l)
    {
        Diag.Write("resolver_queue_loss", l.Count.ToString(CultureInfo.InvariantCulture));
        try { _emitter.Emit("loss", "helper", Clock.Now(), Obs.Loss(l.Count, l.FromWallMs, l.ToWallMs), Emitter.Priority.Critical); }
        catch { Diag.Write("emit_failed"); }
    }

    AppInfo Resolve(int? pid, string? clientMachine, string? wmClass, string? wmInstance)
    {
        // A window drawn from another computer (X forwarding) reaches the server through ssh, which is no app here.
        if (pid is not int p || (clientMachine is not null && !Proc.SameHost(clientMachine, Environment.MachineName)))
            return AppInfo.Unknown(pid, IdentityState.Unresolved);
        if (!Directory.Exists($"/proc/{p}")) return AppInfo.Unknown(p, IdentityState.Gone);
        string exe;
        try
        {
            var target = File.ResolveLinkTarget($"/proc/{p}/exe", returnFinalTarget: false);
            if (target is null) return AppInfo.Unknown(p, IdentityState.AccessDenied);
            exe = target.FullName;
        }
        catch { return AppInfo.Unknown(p, Directory.Exists($"/proc/{p}") ? IdentityState.AccessDenied : IdentityState.Gone); }
        var path = Proc.StablePath(exe);
        var flatpak = Proc.FlatpakId(Read($"/proc/{p}/root/.flatpak-info"));
        var program = Path.GetFileName(path);
        // A script's interpreter says nothing about the app: the script is the app, and its engine can't be known.
        var interpreted = Proc.IsInterpreter(program);
        if (interpreted && Read($"/proc/{p}/cmdline") is { } cmdline && Proc.Script(cmdline) is { } script)
        {
            path = Proc.StablePath(script);
            program = Path.GetFileName(script);
        }
        var entry = Desktop(flatpak, wmClass, wmInstance, program);
        // Inside a Flatpak sandbox the path is the sandbox's own; its files are reached through the process's root.
        var files = flatpak is null ? path : $"/proc/{p}/root{exe}";
        var name = entry?.Name ?? wmClass ?? program;
        // A desktop entry that could not be read may be the one that opens web links.
        return new AppInfo(flatpak ?? path, name, path, p, entry?.HandlesWeb == true || !_desktopComplete, IdentityState.Ok, null, interpreted ? Engine.Unknown : EngineOf(p, files));
    }

    Engine EngineOf(int pid, string exe)
    {
        var stamp = FileStamp.Of(exe);
        var started = Read($"/proc/{pid}/stat") is { } stat ? Proc.StartTime(stat) : null;
        (int, long, FileStamp)? key = started is long s && stamp is { } f ? (pid, s, f) : null;
        if (key is { } k && _engines.TryGetValue(k, out var cached)) return cached;
        var engine = LinuxEngines.Of(exe, () => LinuxEngines.Scan(Path.GetDirectoryName(exe)!), () => Head(exe));
        if (_engines.Count > 512) _engines.Clear();
        if (engine != Engine.Unknown && key is { } k2) _engines[k2] = engine;
        return engine;
    }

    static byte[] Head(string exe)
    {
        try
        {
            using var f = File.OpenRead(exe);
            var buf = new byte[Math.Min(f.Length, LinuxEngines.BinaryHeadBytes)];
            f.ReadExactly(buf);
            return buf;
        }
        catch { return []; }
    }

    DesktopEntry? Desktop(string? appId, string? wmClass, string? wmInstance, string program)
    {
        var now = Environment.TickCount64;
        _desktop ??= ReadDesktop(now);
        var entry = _desktop.Find(appId, wmClass, wmInstance, program);
        // An app installed since the last read is found by reading again, at most once a minute.
        if ((entry is null || !_desktopComplete) && now - _desktopReadMs > 60_000) entry = (_desktop = ReadDesktop(now)).Find(appId, wmClass, wmInstance, program);
        return entry;
    }

    DesktopIndex ReadDesktop(long now)
    {
        _desktopReadMs = now;
        var home = Environment.GetEnvironmentVariable("HOME") ?? "";
        var dataHome = Environment.GetEnvironmentVariable("XDG_DATA_HOME") is { Length: > 0 } dh ? dh : Path.Combine(home, ".local/share");
        var dataDirs = Environment.GetEnvironmentVariable("XDG_DATA_DIRS") is { Length: > 0 } dd ? dd : "/usr/local/share:/usr/share";
        var dirs = new[] { dataHome }.Concat(dataDirs.Split(':'))
            .Concat([Path.Combine(dataHome, "flatpak/exports/share"), "/var/lib/flatpak/exports/share"])
            .Select(d => Path.Combine(d, "applications")).Append("/var/lib/snapd/desktop/applications").Distinct();
        var entries = new List<DesktopEntry>();
        var seen = new HashSet<string>();
        var complete = true;
        foreach (var dir in dirs)
        {
            List<string> files;
            try { files = Directory.EnumerateFiles(dir, "*.desktop", SearchOption.AllDirectories).Take(5001).ToList(); }
            catch (DirectoryNotFoundException) { continue; }
            catch { complete = false; continue; }
            if (files.Count > 5000) (complete, files) = (false, files[..5000]);
            foreach (var file in files)
            {
                var id = DesktopEntries.IdOf(dir, file);
                // The first folder with an ID wins, as the desktop entry spec says.
                if (!seen.Add(id)) continue;
                string text;
                try { text = File.ReadAllText(file); }
                catch (FileNotFoundException) { continue; } // a dangling link, or removed since the listing
                catch { complete = false; continue; }
                if (DesktopEntries.Parse(id, text) is { } e) entries.Add(e);
            }
        }
        _desktopComplete = complete;
        if (!complete) Diag.Write("desktop_entries_incomplete");
        return new DesktopIndex(entries);
    }

    static string? Read(string path)
    {
        try { return File.ReadAllText(path); }
        catch { return null; }
    }
}
