using Daylens.Capture.Core;

namespace Daylens.Capture.Linux;

/// Names the app that owns a window: its process from _NET_WM_PID, its executable from /proc, its Flatpak or snap
/// identity, its name from its desktop entry, and the web engine it ships.
internal sealed class Resolver
{
    readonly Dictionary<(int Pid, long Started, FileStamp Exe), Engine> _engines = new();
    DesktopIndex? _desktop;
    long _desktopReadMs;

    public AppInfo Resolve(int? pid, string? clientMachine, string? wmClass, string? wmInstance)
    {
        // A window drawn from another computer (X forwarding) names a process there.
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
        var entry = Desktop(flatpak, wmClass, wmInstance, program);
        // Inside a Flatpak sandbox the path is the sandbox's own; its files are reached through the process's root.
        var files = flatpak is null ? path : $"/proc/{p}/root{exe}";
        var name = entry?.Name ?? wmClass ?? program;
        return new AppInfo(flatpak ?? path, name, path, p, entry?.HandlesWeb == true, IdentityState.Ok, null, EngineOf(p, files));
    }

    Engine EngineOf(int pid, string exe)
    {
        var stamp = FileStamp.Of(exe);
        var started = Read($"/proc/{pid}/stat") is { } stat ? Proc.StartTime(stat) : null;
        (int, long, FileStamp)? key = started is long s && stamp is { } f ? (pid, s, f) : null;
        if (key is { } k && _engines.TryGetValue(k, out var cached)) return cached;
        var engine = LinuxEngines.InSharedFolder(exe) ? LinuxEngines.FromBinary(Head(exe)) : LinuxEngines.FromFolder(Engines.Scan(Path.GetDirectoryName(exe)!));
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
        if (entry is null && now - _desktopReadMs > 60_000) entry = (_desktop = ReadDesktop(now)).Find(appId, wmClass, wmInstance, program);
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
        foreach (var dir in dirs)
        {
            IEnumerable<string> files;
            try { files = Directory.EnumerateFiles(dir, "*.desktop", SearchOption.AllDirectories).Take(5000).ToList(); }
            catch { continue; }
            foreach (var file in files)
            {
                var id = DesktopEntries.IdOf(dir, file);
                // The first folder with an ID wins, as the desktop entry spec says.
                if (!seen.Add(id)) continue;
                if (Read(file) is { } text && DesktopEntries.Parse(id, text) is { } e) entries.Add(e);
            }
        }
        return new DesktopIndex(entries);
    }

    static string? Read(string path)
    {
        try { return File.ReadAllText(path); }
        catch { return null; }
    }
}
