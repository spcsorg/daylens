namespace Daylens.Capture.Core;

public enum Engine { Browser, AppRuntime, None, Unknown }

/// Separates real browsers from apps that merely embed a web engine, from the files next to the executable.
/// Every Electron app ships Chromium, so "has Chromium" is not enough: Electron carries resources/app.asar and
/// CEF carries libcef.dll, while a Chromium browser ships its own browser library and Gecko browsers ship browser/omni.ja.
public static class Engines
{
    static readonly string[] ChromiumBrowserLibraries = ["chrome.dll", "msedge.dll", "opera_browser.dll", "chrome_elf.dll"];

    /// <param name="entries">Paths relative to the executable's folder, at most two levels deep; null when it could not be examined.</param>
    public static Engine Classify(IEnumerable<string>? entries)
    {
        if (entries is null) return Engine.Unknown;
        var set = new HashSet<string>(entries.Select(e => e.Replace('\\', '/').TrimEnd('/').ToLowerInvariant()));
        if (set.Contains("browser/omni.ja")) return Engine.Browser;
        if (set.Contains("resources/app.asar") || set.Contains("resources/app") || set.Contains("resources/default_app.asar") || set.Contains("libcef.dll"))
            return Engine.AppRuntime;
        foreach (var e in set)
        {
            var name = e[(e.LastIndexOf('/') + 1)..];
            if (ChromiumBrowserLibraries.Contains(name)) return Engine.Browser;
        }
        return Engine.None;
    }

    static readonly string[] Markers = ["resources/app.asar", "resources/app", "resources/default_app.asar", "libcef.dll", "browser/omni.ja", .. ChromiumBrowserLibraries];

    /// The engine files in the folder and one level below; null when it could not be examined.
    public static List<string>? Scan(string dir) =>
        WindowsOwn(dir, Environment.GetFolderPath(Environment.SpecialFolder.Windows)) ? [] : Find(dir, Markers, ChromiumBrowserLibraries);

    /// Which of these files are in the folder, and which of `below` are in any folder in it. Each is looked for by name,
    /// so a folder with thousands of files (Office's) is answered as surely as a small one. Any error makes the answer
    /// uncertain (null).
    public static List<string>? Find(string dir, string[] files, string[] below)
    {
        try
        {
            var found = files.Where(m => Exists(Path.Combine(dir, m))).ToList();
            foreach (var sub in Directory.EnumerateDirectories(dir))
                found.AddRange(below.Where(m => Exists(Path.Combine(sub, m))).Select(m => Path.GetFileName(sub) + "/" + m));
            return found;
        }
        catch
        {
            return null;
        }
    }

    /// Windows' own programs (Notepad, File Explorer) carry no engine, but System32 also holds Edge's web view, which
    /// would make a browser of every program beside it.
    public static bool WindowsOwn(string dir, string windows) =>
        windows != "" && new[] { windows, windows + "\\System32", windows + "\\SysWOW64" }.Contains(dir.TrimEnd('\\'), StringComparer.OrdinalIgnoreCase);

    // File.Exists answers false on errors too; asking for the attributes throws, so a file that cannot be examined
    // makes the scan uncertain.
    static bool Exists(string path)
    {
        try { File.GetAttributes(path); return true; }
        catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException) { return false; }
    }

    // A package declaring either web scheme is a browser; otherwise its install-folder scan decides.
    public static Engine ForPackage(bool? declaresWebProtocols, Engine scannedInstallFolder) =>
        declaresWebProtocols == true ? Engine.Browser : scannedInstallFolder;
}
