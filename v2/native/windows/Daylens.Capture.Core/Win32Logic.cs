using System.Xml;

namespace Daylens.Capture.Core;

/// Platform logic with no Win32 calls, so it is unit-tested on any OS.
public static class Win32Time
{
    /// QueryInterruptTimePrecise counts 100 ns units since boot and keeps counting while asleep.
    public static long InterruptTimeToMonoUs(ulong interrupt100ns) => (long)(interrupt100ns / 10);

    /// Tick counts (GetTickCount, GetLastInputInfo, WinEvent dwmsEventTime) wrap every 49.7 days.
    public static uint TickDelta(uint now, uint then) => unchecked(now - then);

    public static IdleScheduler.Decision CheckIdle(IdleScheduler idle, bool read, uint sinceMs, long monoUs, bool snapshot)
    {
        // A failed read is not input at the moment the machine woke.
        if (!read) return new(null, 2);
        var d = idle.Evaluate(sinceMs / 1000.0, monoUs);
        return snapshot || d.Returned ? d with { Emit = idle.Idle } : d;
    }

    /// Places an event that happened at <paramref name="eventTick"/> on our clocks, measured now.
    public static (long WallMs, long MonoUs) BackDate(long nowWallMs, long nowMonoUs, uint nowTick, uint eventTick)
    {
        var deltaMs = TickDelta(nowTick, eventTick);
        if (deltaMs > 60_000) deltaMs = 0; // a tick from the future or far past is not trusted
        return (nowWallMs - deltaMs, nowMonoUs - deltaMs * 1000L);
    }
}

public static class WinEvents
{
    public const uint EVENT_SYSTEM_FOREGROUND = 0x0003;
    public const uint EVENT_OBJECT_NAMECHANGE = 0x800C;
    public const int OBJID_WINDOW = 0;
    public const int CHILDID_SELF = 0;

    /// A name change is a title change only for the foreground top-level window itself.
    public static bool IsForegroundTitleChange(nint hwnd, int idObject, int idChild, nint foreground) =>
        hwnd != 0 && hwnd == foreground && idObject == OBJID_WINDOW && idChild == CHILDID_SELF;
}

public static class Power
{
    public const int PBT_APMSUSPEND = 0x4;
    public const int PBT_APMRESUMESUSPEND = 0x7;
    public const int PBT_APMRESUMEAUTOMATIC = 0x12;
    public const int PBT_POWERSETTINGCHANGE = 0x8013;
    public static readonly Guid GUID_SESSION_DISPLAY_STATUS = new("2B84C20E-AD23-4ddf-93DB-05FFBD7EFCA5");

    /// PBT_APMRESUMEAUTOMATIC follows every resume, user or not; PBT_APMRESUMESUSPEND means a person is there.
    public static string? Classify(int pbt, Guid? setting = null, uint? value = null) => pbt switch
    {
        PBT_APMSUSPEND => "sleep",
        PBT_APMRESUMEAUTOMATIC => "resume",
        PBT_APMRESUMESUSPEND => "resume_user",
        PBT_POWERSETTINGCHANGE when setting == GUID_SESSION_DISPLAY_STATUS => value switch
        {
            0 => "display_off",
            1 => "display_on",
            2 => "display_dim",
            _ => null,
        },
        _ => null,
    };
}

public static class Sessions
{
    public const int WTS_CONSOLE_CONNECT = 0x1, WTS_CONSOLE_DISCONNECT = 0x2, WTS_REMOTE_CONNECT = 0x3, WTS_REMOTE_DISCONNECT = 0x4;
    public const int WTS_SESSION_LOGON = 0x5, WTS_SESSION_LOGOFF = 0x6, WTS_SESSION_LOCK = 0x7, WTS_SESSION_UNLOCK = 0x8;

    public static string? Classify(int wtsEvent) => wtsEvent switch
    {
        WTS_CONSOLE_CONNECT => "console_connect",
        WTS_CONSOLE_DISCONNECT => "console_disconnect",
        WTS_REMOTE_CONNECT => "remote_connect",
        WTS_REMOTE_DISCONNECT => "remote_disconnect",
        WTS_SESSION_LOGON => "logon",
        WTS_SESSION_LOGOFF => "logoff",
        WTS_SESSION_LOCK => "locked",
        WTS_SESSION_UNLOCK => "unlocked",
        _ => null,
    };

    /// WTSINFOEX_LEVEL1.SessionFlags on Windows 8 and later.
    public static string FromSessionFlags(int flags) => flags switch { 0 => "locked", 1 => "unlocked", _ => "unknown" };

    public static string Snapshot(bool registered, int connectionState, int flags, string? previous)
    {
        const int WTSActive = 0, WTSDisconnected = 4;
        if (!registered) return "unknown";
        if (connectionState == WTSActive) return FromSessionFlags(flags);
        // SessionFlags can still say unlocked after disconnect. Only the notice identifies which connection ended.
        if (connectionState == WTSDisconnected && previous is "console_disconnect" or "remote_disconnect") return previous;
        return "unknown";
    }
}

public readonly record struct ChildWindow(nint Hwnd, int Pid, string ClassName);

public enum HostKind { NotAHost, Content, Unresolved }

/// Pid is the process to describe: the content's for Content, the foreground process's otherwise.
public readonly record struct HostResolution(HostKind Kind, int Pid)
{
    /// No identity: the frame shows another app's title, and only that app's identity may carry it.
    public AppInfo UnresolvedApp() => AppInfo.Unknown(Pid, IdentityState.Unresolved);
}

public static class StoreApps
{
    /// A frame host is never reported as itself. Children are enumerated only for a frame host.
    public static HostResolution ResolveHost(string? exePath, int pid, Func<IEnumerable<ChildWindow>> children)
    {
        if (!IsFrameHost(exePath)) return new(HostKind.NotAHost, pid);
        return SelectContentWindow(pid, children()) is { } c ? new(HostKind.Content, c.Pid) : new(HostKind.Unresolved, pid);
    }

    public static bool IsFrameHost(string? exePath) =>
        exePath is not null && Path.GetFileName(exePath.Replace('\\', '/')).Equals("ApplicationFrameHost.exe", StringComparison.OrdinalIgnoreCase);

    /// The packaged app's own window is a CoreWindow child owned by a different process than the frame.
    public static ChildWindow? SelectContentWindow(int framePid, IEnumerable<ChildWindow> children)
    {
        ChildWindow? fallback = null;
        foreach (var c in children)
        {
            if (c.Pid == framePid || c.Pid == 0) continue;
            if (c.ClassName == "Windows.UI.Core.CoreWindow") return c;
            fallback ??= c;
        }
        return fallback;
    }

    public static (string Family, string AppId)? ParseAumid(string aumid)
    {
        var bang = aumid.IndexOf('!');
        if (bang <= 0 || bang == aumid.Length - 1) return null;
        return (aumid[..bang], aumid[(bang + 1)..]);
    }

    /// The DisplayName of one application entry in an AppxManifest, as written (literal or ms-resource).
    public static string? ManifestDisplayName(string manifestXml, string appId)
    {
        var doc = new XmlDocument { XmlResolver = null };
        using (var reader = XmlReader.Create(new StringReader(manifestXml), new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null }))
            doc.Load(reader);
        string? packageName = null;
        string? packageDisplay = null;
        foreach (XmlNode n in doc.GetElementsByTagName("*"))
        {
            if (n is not XmlElement e) continue;
            if (e.LocalName == "Identity" && packageName is null) packageName = e.GetAttribute("Name");
            if (e.LocalName == "DisplayName" && e.ParentNode?.LocalName == "Properties") packageDisplay ??= e.InnerText.Trim();
            if (e.LocalName == "Application" && e.GetAttribute("Id") == appId)
            {
                foreach (XmlNode c in e.ChildNodes)
                    if (c is XmlElement v && v.LocalName == "VisualElements" && v.GetAttribute("DisplayName") is { Length: > 0 } d) return d;
            }
        }
        return packageDisplay is { Length: > 0 } ? packageDisplay : null;
    }

    /// Turns a manifest ms-resource reference into the @{PackageFullName?ms-resource://...} form SHLoadIndirectString needs.
    public static string? IndirectString(string displayName, string packageFullName, string packageName)
    {
        const string prefix = "ms-resource:";
        if (!displayName.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return null;
        var key = displayName[prefix.Length..];
        string uri =
            key.StartsWith("//", StringComparison.Ordinal) ? prefix + key
            : key.StartsWith('/') ? $"{prefix}//{packageName}{key}"
            : key.Contains('/') ? $"{prefix}//{packageName}/{key}"
            : $"{prefix}//{packageName}/Resources/{key}";
        return $"@{{{packageFullName}?{uri}}}";
    }

    /// Whether a package manifest declares either http or https.
    public static bool ManifestDeclaresWebProtocols(string manifestXml)
    {
        var doc = new XmlDocument { XmlResolver = null };
        using (var reader = XmlReader.Create(new StringReader(manifestXml), new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null }))
            doc.Load(reader);
        bool http = false, https = false;
        foreach (XmlNode n in doc.GetElementsByTagName("*"))
        {
            if (n is not XmlElement e || e.LocalName != "Protocol") continue;
            var name = e.GetAttribute("Name");
            http |= name.Equals("http", StringComparison.OrdinalIgnoreCase);
            https |= name.Equals("https", StringComparison.OrdinalIgnoreCase);
        }
        return http || https;
    }

    /// SHLoadIndirectString can "succeed" by echoing an unresolved reference.
    public static bool IsResolved(string? s) =>
        !string.IsNullOrWhiteSpace(s) && !s.StartsWith("ms-resource:", StringComparison.OrdinalIgnoreCase) && !s.StartsWith("@{", StringComparison.Ordinal);
}

public static class Browsers
{
    public static string ExecutableKey(string path) => System.Text.RegularExpressions.Regex.Replace(
        path.Replace('\\', '/'), @"/app-\d+\.\d+\.\d+(?:\.\d+)*(?:[-+][a-z0-9.-]+)?/(?=[^/]+\.exe$)", "/app-*/", System.Text.RegularExpressions.RegexOptions.IgnoreCase);

    public static IEnumerable<string> CommandTargets(string command)
    {
        var exe = CommandExe(command);
        if (string.IsNullOrWhiteSpace(exe)) yield break;
        yield return exe;
        var normalized = exe.Replace('\\', '/');
        var slash = normalized.LastIndexOf('/');
        if (!normalized[(slash + 1)..].Equals("Update.exe", StringComparison.OrdinalIgnoreCase)) yield break;
        var target = System.Text.RegularExpressions.Regex.Match(command, @"(?:^|\s)--processStart(?:AndWait)?\s+(?:""([^""]+)""|(\S+))", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        if (!target.Success) yield break;
        var name = (target.Groups[1].Success ? target.Groups[1].Value : target.Groups[2].Value).Replace('\\', '/');
        if (!name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) yield break;
        if (name.Contains('/'))
        {
            if (name.Length > 2 && name[1] == ':') yield return name;
            else yield return normalized[..(slash + 1)] + name;
        }
        else
        {
            yield return normalized[..(slash + 1)] + name;
            yield return normalized[..(slash + 1)] + "app-*/" + name;
        }
    }

    /// The executable from a shell\open\command value such as "C:\..\chrome.exe" --single-argument %1.
    public static string? CommandExe(string? command)
    {
        if (string.IsNullOrWhiteSpace(command)) return null;
        var c = command.Trim();
        if (c[0] == '"')
        {
            var end = c.IndexOf('"', 1);
            return end > 1 ? c[1..end] : null;
        }
        var exe = c.IndexOf(".exe", StringComparison.OrdinalIgnoreCase);
        // ".exe" inside a directory name (C:\Apps\Foo.exelent\) is not the end of the path.
        while (exe > 0 && exe + 4 < c.Length && !char.IsWhiteSpace(c[exe + 4]))
            exe = c.IndexOf(".exe", exe + 4, StringComparison.OrdinalIgnoreCase);
        return exe > 0 ? c[..(exe + 4)] : c.Split(' ')[0];
    }
}
