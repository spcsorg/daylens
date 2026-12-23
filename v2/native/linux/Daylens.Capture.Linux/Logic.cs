using System.Text;
using System.Text.RegularExpressions;
using Daylens.Capture.Core;

namespace Daylens.Capture.Linux;

/// What a desktop entry says about its app: its name, the program it runs, its window class and whether it opens web links.
public sealed record DesktopEntry(string Id, string? Name, string? Program, string? WmClass, bool HandlesWeb);

public static class DesktopEntries
{
    public static DesktopEntry? Parse(string id, string text)
    {
        string? name = null, exec = null, wmClass = null, mime = null, type = null;
        bool inEntry = false, hidden = false;
        foreach (var raw in text.Split('\n'))
        {
            var line = raw.Trim();
            if (line.StartsWith('[')) { inEntry = line == "[Desktop Entry]"; continue; }
            var eq = line.IndexOf('=');
            if (!inEntry || line.StartsWith('#') || eq <= 0) continue;
            var value = line[(eq + 1)..].Trim();
            switch (line[..eq].Trim())
            {
                case "Name": name = value; break;
                case "Exec": exec = value; break;
                case "StartupWMClass": wmClass = value; break;
                case "MimeType": mime = value; break;
                case "Type": type = value; break;
                case "Hidden": hidden = value == "true"; break;
            }
        }
        if (hidden || type is not (null or "Application")) return null;
        var web = mime?.Split(';').Any(m => m.Trim() is "x-scheme-handler/http" or "x-scheme-handler/https") == true;
        return new DesktopEntry(id, name, exec is null ? null : Program(exec), wmClass, web);
    }

    /// The program an Exec line runs, by file name, past env and its options and assignments.
    public static string? Program(string exec)
    {
        var words = Words(exec);
        var i = 0;
        if (i < words.Count && Path.GetFileName(words[i]) == "env")
            for (i++; i < words.Count && (words[i].Contains('=') || words[i].StartsWith('-')); i++)
                if (words[i] is "-u" or "--unset") i++;
        return i < words.Count ? Path.GetFileName(words[i]) : null;
    }

    static List<string> Words(string s)
    {
        var words = new List<string>();
        var word = new StringBuilder();
        bool quoted = false, any = false;
        for (var i = 0; i < s.Length; i++)
        {
            var c = s[i];
            if (c == '\\' && i + 1 < s.Length) { word.Append(s[++i]); any = true; }
            else if (c == '"') { quoted = !quoted; any = true; }
            else if (char.IsWhiteSpace(c) && !quoted)
            {
                if (any) words.Add(word.ToString());
                word.Clear();
                any = false;
            }
            else { word.Append(c); any = true; }
        }
        if (any) words.Add(word.ToString());
        return words;
    }

    /// An entry's ID: its path under an applications folder, with folders joined by '-'.
    public static string IdOf(string applicationsDir, string file) =>
        Path.GetRelativePath(applicationsDir, file).Replace('/', '-')[..^".desktop".Length];
}

public sealed class DesktopIndex(IEnumerable<DesktopEntry> entries)
{
    readonly List<DesktopEntry> _entries = entries.ToList();

    /// The entry for an app: by its Flatpak ID, then its window class (an entry's StartupWMClass or its ID), then the program it runs.
    public DesktopEntry? Find(string? appId, string? wmClass, string? wmInstance, string? program)
    {
        static bool Same(string? a, string? b) => a is not null && b is not null && string.Equals(a, b, StringComparison.OrdinalIgnoreCase);
        return (appId is null ? null : _entries.FirstOrDefault(e => Same(e.Id, appId)))
            ?? _entries.FirstOrDefault(e => Same(e.WmClass, wmClass) || Same(e.WmClass, wmInstance))
            ?? _entries.FirstOrDefault(e => Same(e.Id, wmClass) || Same(e.Id, wmInstance))
            ?? _entries.FirstOrDefault(e => Same(e.Program, program));
    }
}

/// The web engine an app ships, from Linux files. Every Electron and CEF app carries Chromium's files too, so their own
/// markers decide first; a Chromium browser is Chromium's files without them, and Gecko browsers ship browser/omni.ja.
public static class LinuxEngines
{
    static readonly string[] SharedFolders = ["/usr/bin", "/bin", "/usr/sbin", "/sbin", "/usr/local/bin", "/usr/local/sbin", "/usr/games"];
    static readonly string[] ChromiumFiles = ["icudtl.dat", "chrome_100_percent.pak", "resources.pak", "v8_context_snapshot.bin"];
    static readonly string[] Markers = ["browser/omni.ja", "resources/app.asar", "resources/app", "resources/default_app.asar", "libcef.so", .. ChromiumFiles];
    static readonly string[] WebLibraries = ["libcef.so", "libelectron", "libwebkit2gtk", "libwebkitgtk", "libQt5WebEngineCore", "libQt6WebEngineCore"];
    public const int BinaryHeadBytes = 4 << 20;

    /// A program in a folder shared by many apps: its neighbours say nothing about it.
    public static bool InSharedFolder(string exe) => SharedFolders.Contains(Path.GetDirectoryName(exe));

    /// The engine of the program at exe: the files beside it, unless it sits in a shared folder or they show none, then
    /// the libraries its file names.
    public static Engine Of(string exe, Func<IEnumerable<string>?> folder, Func<byte[]> head)
    {
        var beside = InSharedFolder(exe) ? Engine.None : FromFolder(folder());
        return beside == Engine.None ? FromBinary(head()) : beside;
    }

    /// The engine files beside a program; null when its folder could not be examined.
    public static List<string>? Scan(string dir) => Engines.Find(dir, Markers, []);

    /// <param name="entries">Paths relative to the executable's folder, two levels deep; null when it could not be examined.</param>
    public static Engine FromFolder(IEnumerable<string>? entries)
    {
        if (entries is null) return Engine.Unknown;
        var set = new HashSet<string>(entries.Select(e => e.TrimEnd('/').ToLowerInvariant()));
        if (set.Contains("browser/omni.ja")) return Engine.Browser;
        if (set.Contains("resources/app.asar") || set.Contains("resources/app") || set.Contains("resources/default_app.asar") || set.Contains("libcef.so"))
            return Engine.AppRuntime;
        return ChromiumFiles.Any(set.Contains) ? Engine.Browser : Engine.None;
    }

    /// From the start of an ELF executable: an embedded web engine among the libraries it loads. Not an ELF file
    /// (a script that starts something else) is uncertain.
    public static Engine FromBinary(ReadOnlySpan<byte> head)
    {
        if (head.Length < 4 || head[0] != 0x7f || head[1] != 'E' || head[2] != 'L' || head[3] != 'F') return Engine.Unknown;
        foreach (var lib in WebLibraries)
            if (head.IndexOf(Encoding.ASCII.GetBytes(lib)) >= 0) return Engine.AppRuntime;
        return Engine.None;
    }
}

public static partial class Proc
{
    /// A Flatpak app's ID, from the .flatpak-info file inside its sandbox.
    public static string? FlatpakId(string? info)
    {
        if (info is null) return null;
        var inApp = false;
        foreach (var raw in info.Split('\n'))
        {
            var line = raw.Trim();
            if (line.StartsWith('[')) inApp = line == "[Application]";
            else if (inApp && line.StartsWith("name=")) return line[5..];
        }
        return null;
    }

    /// Programs that run a script named on their command line.
    public static bool IsInterpreter(string program) => Interpreter().IsMatch(program);

    /// The script an interpreter runs, from /proc/<pid>/cmdline (arguments ending in NULs): the first argument that is
    /// neither an option nor an option's value. Null for code given inline or a module, for a relative path, and for an
    /// interpreter the first argument does not name.
    public static string? Script(string cmdline)
    {
        var args = cmdline.Split('\0', StringSplitOptions.RemoveEmptyEntries);
        if (args.Length == 0 || Interpreter().Match(Path.GetFileName(args[0])) is not { Success: true } m) return null;
        var (inline, valued) = Options(m.Groups[1].Value);
        for (var i = 1; i < args.Length; i++)
        {
            if (inline.Any(o => args[i] == o || (o.Length == 2 && args[i].StartsWith(o)))) return null;
            if (valued.Contains(args[i])) i++;
            else if (!args[i].StartsWith('-')) return Path.IsPathRooted(args[i]) ? args[i] : null;
        }
        return null;
    }

    static (string[] Inline, string[] Valued) Options(string interpreter) => interpreter switch
    {
        "python" => (["-c", "-m"], ["-W", "-X"]),
        "perl" => (["-e", "-E"], ["-I"]),
        "ruby" => (["-e"], ["-I", "-r", "-C", "-E"]),
        "gjs" => (["-c", "--command"], ["-I", "--include-path"]),
        _ => (["-e", "--eval", "-p", "--print"], ["-r", "--require", "--import", "--loader", "--experimental-loader", "-C", "--conditions"]),
    };

    /// Whether a window's WM_CLIENT_MACHINE names this computer, which may report its name with or without a domain.
    public static bool SameHost(string clientMachine, string hostName) =>
        string.Equals(clientMachine.Split('.')[0], hostName.Split('.')[0], StringComparison.OrdinalIgnoreCase);

    /// The executable's path as it stays across updates: a snap's revision as current, and without the kernel's
    /// mark on a file replaced while running.
    public static string StablePath(string exe)
    {
        if (exe.EndsWith(" (deleted)")) exe = exe[..^" (deleted)".Length];
        return SnapRevision().Replace(exe, "/snap/$1/current/");
    }

    /// When the process started, in clock ticks since boot: field 22 of /proc/<pid>/stat, after the name in brackets.
    public static long? StartTime(string stat)
    {
        var close = stat.LastIndexOf(')');
        if (close < 0) return null;
        var fields = stat[(close + 1)..].Split(' ', StringSplitOptions.RemoveEmptyEntries);
        return fields.Length > 19 && long.TryParse(fields[19], out var t) ? t : null;
    }

    [GeneratedRegex(@"^(python|perl|ruby|node|nodejs|gjs)[0-9.]*$")]
    private static partial Regex Interpreter();

    [GeneratedRegex(@"^/snap/([^/]+)/\d+/")]
    private static partial Regex SnapRevision();
}

public static class Displays
{
    /// The display's state from DPMS. A server without it, or with it off, never turns the display off itself.
    public static string State(bool capable, bool enabled, int level) => !capable || !enabled || level == 0 ? "display_on" : "display_off";
}

/// A logind session's lock and whether it is the one on screen.
public readonly record struct SessionRead(bool Locked, bool Active);

public static class Sessions
{
    public static string State(SessionRead? s) => s is not { } r ? "unknown" : !r.Active ? "console_disconnect" : r.Locked ? "locked" : "unlocked";

    public static List<string> Changes(SessionRead before, SessionRead after)
    {
        var changes = new List<string>();
        if (before.Active != after.Active) changes.Add(after.Active ? "console_connect" : "console_disconnect");
        if (before.Locked != after.Locked) changes.Add(after.Locked ? "locked" : "unlocked");
        // Each line moves the service's stop, so the last must leave it where the session now is.
        if (changes.Count > 0 && changes[^1] != State(after) && State(after) != "unlocked") changes.Add(State(after));
        return changes;
    }
}

public static class IdleWatch
{
    /// What to wait for on the X server's idle counter: reaching the threshold while active, or any input (the
    /// counter falling) while idle or until the first input after a resume.
    public static (long Value, bool Rising) Next(bool idle, bool awaitingReturn, long idleMs, long thresholdMs) =>
        idle || awaitingReturn ? (idleMs, false) : (thresholdMs, true);
}

/// Idle time from a compositor that only says when input stopped for the threshold and when input came back. While it
/// has not said idle, the user counts as active: idle stays just under the threshold, so no idle is invented. From a
/// wake until input is seen, idle runs on from where it stood at the wake, so no input after the wake is claimed.
public readonly record struct IdleEstimate(long ThresholdMs, long LastInputMs, long IdledAtMs = -1, bool AwaitingInput = false)
{
    public static IdleEstimate Start(long thresholdMs, long nowMs) => new(thresholdMs, nowMs - thresholdMs + 1);

    public long IdleMs(long nowMs) =>
        IdledAtMs >= 0 ? ThresholdMs + nowMs - IdledAtMs
        : AwaitingInput ? nowMs - LastInputMs
        : Math.Min(nowMs - LastInputMs, ThresholdMs - 1);

    public IdleEstimate Idled(long nowMs) => this with { IdledAtMs = nowMs, LastInputMs = nowMs - ThresholdMs };
    public IdleEstimate Input(long nowMs) => this with { IdledAtMs = -1, LastInputMs = nowMs, AwaitingInput = false };
    // The awake clock stood still through the sleep, so now is where the estimate stood when the machine slept.
    public IdleEstimate Woke(long nowMs) => IdledAtMs >= 0 ? this : this with { LastInputMs = nowMs - IdleMs(nowMs), AwaitingInput = true };
}

public static class WallClock
{
    /// The wall clock against the boot clock, which counts through sleep: only setting the wall clock changes it.
    public static long Offset(long wallMs, long monoUs) => wallMs - monoUs / 1000;

    public static bool WasSet(long beforeMs, long afterMs) => Math.Abs(afterMs - beforeMs) >= 1000;
}

public static class Titles
{
    public static string Decode(ReadOnlySpan<byte> bytes, bool utf8)
    {
        var end = bytes.IndexOf((byte)0);
        if (end >= 0) bytes = bytes[..end];
        return utf8 ? Encoding.UTF8.GetString(bytes) : Encoding.Latin1.GetString(bytes);
    }
}

/// Under Wayland, the window in front comes from the compositor's own Daylens add-on: GNOME Shell's extension or KWin's script.
public static class Compositors
{
    const int MaxWindowId = 64;

    /// The source a report from a process is tagged with, by its name (/proc/<pid>/comm); null for any process but the
    /// compositor, which may not report. The name, not the executable: KWin runs with file capabilities, which hide its
    /// executable from the user's own processes.
    public static string? Source(string comm) => comm.TrimEnd('\n') switch
    {
        "gnome-shell" => "gnome_shell",
        "kwin_wayland" => "kwin",
        _ => null,
    };

    /// The desktop entry ID a compositor names the app by. GNOME adds .desktop and names a window it has no app for "window:N".
    public static string? AppHint(string appId) =>
        appId.Length == 0 || appId.StartsWith("window:") ? null : appId.EndsWith(".desktop") ? appId[..^".desktop".Length] : appId;

    /// A reported window with its title; no window is nothing in front.
    public static WindowInfo Window(string window, string title) =>
        window.Length == 0 ? new WindowInfo(null, null, TitleState.NoWindow) : WindowInfo.Read(window[..Math.Min(window.Length, MaxWindowId)], title);
}
