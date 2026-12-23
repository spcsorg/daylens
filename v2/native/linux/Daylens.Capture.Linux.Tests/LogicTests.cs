using System.Text;
using Daylens.Capture.Core;
using Daylens.Capture.Linux;

namespace Daylens.Capture.Linux.Tests;

public class DesktopEntryTests
{
    [Fact]
    public void An_entry_names_its_app_and_says_whether_it_opens_web_links()
    {
        var e = DesktopEntries.Parse("org.example.Browser", """
            [Desktop Entry]
            Type=Application
            Name=Example Browser
            Name[fr]=Navigateur
            Exec=env BAMF_DESKTOP_FILE_HINT=/x.desktop /opt/example/example-browser --new-window %U
            StartupWMClass=Example-browser
            MimeType=text/html;x-scheme-handler/https;

            [Desktop Action new-private-window]
            Name=New Private Window
            Exec=/opt/example/other
            """)!;
        Assert.Equal(new DesktopEntry("org.example.Browser", "Example Browser", "example-browser", "Example-browser", true), e);
    }

    [Theory]
    [InlineData("\"/opt/My App/my app\" %F", "my app")]
    [InlineData("flatpak run --branch=stable org.example.App", "flatpak")]
    [InlineData("env -u FOO A=1 code --unity-launch %F", "code")]
    [InlineData("", null)]
    public void The_program_an_exec_line_runs(string exec, string? program) => Assert.Equal(program, DesktopEntries.Program(exec));

    [Fact]
    public void Hidden_entries_and_links_name_no_app()
    {
        Assert.Null(DesktopEntries.Parse("a", "[Desktop Entry]\nName=A\nExec=a\nHidden=true\n"));
        Assert.Null(DesktopEntries.Parse("b", "[Desktop Entry]\nType=Link\nName=B\nURL=https://example.com\n"));
        Assert.False(DesktopEntries.Parse("c", "[Desktop Entry]\nName=C\nExec=c\nMimeType=text/plain;\n")!.HandlesWeb);
    }

    [Fact]
    public void An_app_is_found_by_its_flatpak_id_then_its_window_class_then_its_program()
    {
        var index = new DesktopIndex([
            new("org.gnome.TextEditor", "Text Editor", "gnome-text-editor", null, false),
            new("code", "Visual Studio Code", "code", "Code", false),
            new("xterm", "XTerm", "xterm", null, false),
            new("org.mozilla.firefox", "Firefox", "firefox", null, true),
        ]);
        Assert.Equal("Firefox", index.Find("org.mozilla.firefox", null, null, "anything")?.Name);
        Assert.Equal("Visual Studio Code", index.Find(null, "Code", "code", "electron")?.Name);
        Assert.Equal("Text Editor", index.Find(null, "Org.gnome.TextEditor", null, null)?.Name);
        Assert.Equal("XTerm", index.Find(null, "XTerm", "xterm", "xterm")?.Name);
        Assert.Null(index.Find(null, "Unknown", "unknown", "unknown"));
    }

    [Fact]
    public void A_desktop_id_comes_from_its_path_under_the_applications_folder() =>
        Assert.Equal("kde-okular", DesktopEntries.IdOf("/usr/share/applications", "/usr/share/applications/kde/okular.desktop"));
}

public class EngineTests
{
    static byte[] Elf(string libs) => [0x7f, (byte)'E', (byte)'L', (byte)'F', .. Encoding.ASCII.GetBytes("\0\0libc.so.6\0" + libs + "\0")];

    [Theory]
    [InlineData(Engine.Browser, "chrome", "icudtl.dat", "resources.pak", "locales/en-US.pak")]
    [InlineData(Engine.Browser, "firefox", "browser/omni.ja", "libxul.so")]
    [InlineData(Engine.AppRuntime, "code", "icudtl.dat", "resources.pak", "resources/app")]
    [InlineData(Engine.AppRuntime, "slack", "icudtl.dat", "resources/app.asar")]
    [InlineData(Engine.AppRuntime, "spotify", "libcef.so", "icudtl.dat")]
    [InlineData(Engine.Browser, "helium", "chrome_100_percent.pak")]
    [InlineData(Engine.Browser, "helium", "v8_context_snapshot.bin")]
    [InlineData(Engine.AppRuntime, "electron", "resources/default_app.asar")]
    [InlineData(Engine.None, "app", "lib/libfoo.so", "share/icon.png")]
    public void A_folder_says_what_web_engine_its_app_ships(Engine expected, params string[] files)
    {
        Assert.Equal(expected, LinuxEngines.FromFolder(files));
        var dir = Directory.CreateTempSubdirectory("daylens-engine-").FullName;
        try
        {
            foreach (var f in files)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(Path.Combine(dir, f))!);
                File.WriteAllText(Path.Combine(dir, f), "");
            }
            Assert.Equal(expected, LinuxEngines.FromFolder(LinuxEngines.Scan(dir)));
            Assert.Null(LinuxEngines.Scan(Path.Combine(dir, "gone")));
        }
        finally { Directory.Delete(dir, true); }
    }

    [Fact]
    public void A_program_whose_folder_shows_no_engine_is_known_by_the_libraries_it_loads()
    {
        var webkit = Elf("libwebkit2gtk-4.1.so.0");
        Assert.Equal(Engine.AppRuntime, LinuxEngines.Of("/opt/example/example", () => ["example", "lib/"], () => webkit));
        Assert.Equal(Engine.Browser, LinuxEngines.Of("/opt/example/example", () => ["resources.pak"], () => throw new InvalidOperationException("not read")));
        Assert.Equal(Engine.AppRuntime, LinuxEngines.Of("/usr/bin/example", () => throw new InvalidOperationException("not listed"), () => webkit));
        Assert.Equal(Engine.Unknown, LinuxEngines.Of("/opt/example/example", () => null, () => webkit));
    }

    [Fact]
    public void A_folder_that_could_not_be_listed_is_uncertain() => Assert.Equal(Engine.Unknown, LinuxEngines.FromFolder(null));

    [Theory]
    [InlineData("/usr/bin/gedit", true)]
    [InlineData("/usr/local/bin/tool", true)]
    [InlineData("/opt/google/chrome/chrome", false)]
    [InlineData("/app/bin/foo", false)]
    public void Shared_program_folders_say_nothing_about_one_app(string exe, bool shared) => Assert.Equal(shared, LinuxEngines.InSharedFolder(exe));

    [Fact]
    public void A_program_that_loads_a_web_engine_library_is_a_web_runtime()
    {
        Assert.Equal(Engine.AppRuntime, LinuxEngines.FromBinary(Elf("libwebkit2gtk-4.1.so.0")));
        Assert.Equal(Engine.AppRuntime, LinuxEngines.FromBinary(Elf("libQt6WebEngineCore.so.6")));
        Assert.Equal(Engine.None, LinuxEngines.FromBinary(Elf("libgtk-4.so.1")));
        Assert.Equal(Engine.Unknown, LinuxEngines.FromBinary(Encoding.ASCII.GetBytes("#!/bin/sh\nexec firefox\n")));
    }
}

public class ProcTests
{
    [Fact]
    public void A_flatpak_app_is_named_by_its_id() =>
        Assert.Equal("org.mozilla.firefox", Proc.FlatpakId("[Application]\nname=org.mozilla.firefox\nruntime=runtime/org.freedesktop.Platform\n\n[Instance]\ninstance-id=1\n"));

    [Fact]
    public void A_snap_path_names_the_current_revision_so_its_id_survives_updates() =>
        Assert.Equal("/snap/firefox/current/usr/lib/firefox/firefox", Proc.StablePath("/snap/firefox/5437/usr/lib/firefox/firefox"));

    [Theory]
    [InlineData("python3", true)]
    [InlineData("python3.12", true)]
    [InlineData("perl", true)]
    [InlineData("gjs", true)]
    [InlineData("pythonista", false)]
    [InlineData("firefox", false)]
    public void Interpreters_are_known_by_name(string program, bool interpreter) => Assert.Equal(interpreter, Proc.IsInterpreter(program));

    [Fact]
    public void An_interpreted_app_is_the_script_it_runs()
    {
        Assert.Equal("/usr/bin/qutebrowser", Proc.Script("/usr/bin/python3\0-s\0/usr/bin/qutebrowser\0--untrusted-args\0"));
        Assert.Null(Proc.Script("python3\0-m\0http.server\0"));
        Assert.Null(Proc.Script("node\0-e\0console.log(1)\0"));
        Assert.Null(Proc.Script("python3\0tool.py\0"));
        Assert.Null(Proc.Script("python3\0"));
    }

    [Fact]
    public void An_option_that_takes_a_value_is_not_the_script()
    {
        Assert.Equal("/usr/bin/app", Proc.Script("perl\0-I\0/opt/lib\0/usr/bin/app\0"));
        Assert.Equal("/usr/bin/app", Proc.Script("ruby\0-I\0/opt/lib\0/usr/bin/app\0"));
        Assert.Equal("/opt/app/main.js", Proc.Script("/usr/bin/node\0-r\0/opt/app/hook.js\0/opt/app/main.js\0"));
        Assert.Equal("/usr/bin/app", Proc.Script("python3\0-W\0ignore\0/usr/bin/app\0"));
        Assert.Equal("/usr/bin/app", Proc.Script("python3\0-I\0/usr/bin/app\0"));
        Assert.Equal("/usr/share/app/main.js", Proc.Script("gjs\0-m\0/usr/share/app/main.js\0"));
        Assert.Null(Proc.Script("gjs\0-c\0print(1)\0"));
        Assert.Null(Proc.Script("python3\0-cprint(1)\0/tmp/notes.txt\0"));
        Assert.Null(Proc.Script("perl\0-eprint 1\0/tmp/notes.txt\0"));
    }

    [Fact]
    public void A_window_from_this_computer_is_known_with_or_without_the_domain()
    {
        Assert.True(Proc.SameHost("cox.local", "cox"));
        Assert.True(Proc.SameHost("COX", "cox.local"));
        Assert.True(Proc.SameHost("cox", "cox"));
        Assert.False(Proc.SameHost("build-01.example.org", "cox"));
    }

    [Fact]
    public void A_replaced_executable_keeps_its_path() => Assert.Equal("/usr/bin/app", Proc.StablePath("/usr/bin/app (deleted)"));

    [Fact]
    public void A_process_start_time_survives_a_name_with_spaces_and_brackets() =>
        Assert.Equal(98765L, Proc.StartTime("1234 (my (odd) app) S 1 1234 1234 0 -1 4194560 100 0 0 0 1 2 0 0 20 0 1 0 98765 1000 100"));
}

public class StateTests
{
    [Theory]
    [InlineData(false, false, 3, "display_on")]
    [InlineData(true, false, 3, "display_on")]
    [InlineData(true, true, 0, "display_on")]
    [InlineData(true, true, 1, "display_off")]
    [InlineData(true, true, 3, "display_off")]
    public void A_display_without_power_saving_stays_on(bool capable, bool enabled, int level, string state) =>
        Assert.Equal(state, Displays.State(capable, enabled, level));

    [Fact]
    public void A_session_reads_as_locked_unlocked_away_or_unknown()
    {
        Assert.Equal("locked", Sessions.State(new(true, true)));
        Assert.Equal("unlocked", Sessions.State(new(false, true)));
        Assert.Equal("console_disconnect", Sessions.State(new(false, false)));
        Assert.Equal("unknown", Sessions.State(null));
    }

    [Fact]
    public void A_session_change_is_reported_as_what_changed()
    {
        Assert.Equal(["console_disconnect"], Sessions.Changes(new(false, true), new(false, false)));
        Assert.Equal(["console_connect", "locked"], Sessions.Changes(new(false, false), new(true, true)));
        Assert.Equal(["unlocked"], Sessions.Changes(new(true, true), new(false, true)));
        Assert.Empty(Sessions.Changes(new(true, true), new(true, true)));
    }

    [Fact]
    public void A_session_change_ends_on_the_state_it_leaves_so_a_locked_or_disconnected_session_stays_blocked()
    {
        Assert.Equal(["console_connect", "locked"], Sessions.Changes(new(true, false), new(true, true)));
        Assert.Equal(["unlocked", "console_disconnect"], Sessions.Changes(new(true, false), new(false, false)));
    }

    [Fact]
    public void Idle_is_watched_by_threshold_while_active_and_by_any_input_while_idle_or_after_a_resume()
    {
        Assert.Equal((120_000L, true), IdleWatch.Next(idle: false, awaitingReturn: false, idleMs: 5_000, thresholdMs: 120_000));
        Assert.Equal((130_000L, false), IdleWatch.Next(idle: true, awaitingReturn: false, idleMs: 130_000, thresholdMs: 120_000));
        Assert.Equal((5_000L, false), IdleWatch.Next(idle: false, awaitingReturn: true, idleMs: 5_000, thresholdMs: 120_000));
    }

    [Fact]
    public void A_resume_is_not_a_clock_change_but_setting_the_clock_is()
    {
        var before = WallClock.Offset(1_797_000_000_000, 5_000_000_000);
        Assert.False(WallClock.WasSet(before, WallClock.Offset(1_797_003_600_000, 8_600_000_000)), "an hour asleep moves both clocks");
        Assert.True(WallClock.WasSet(before, WallClock.Offset(1_797_003_600_000, 5_000_000_000)), "the wall clock set an hour ahead");
        Assert.False(WallClock.WasSet(before, WallClock.Offset(1_797_000_000_400, 5_000_000_000)), "under a second is drift being corrected");
    }

    [Fact]
    public void Idle_from_a_compositor_that_only_says_idled_and_resumed_never_invents_idleness_or_input()
    {
        var e = new IdleEstimate(ThresholdMs: 120_000, LastInputMs: 1_000);
        Assert.Equal(119_999, e.IdleMs(500_000));
        e = e.Idled(121_000);
        Assert.Equal(120_000, e.IdleMs(121_000));
        Assert.Equal(150_000, e.IdleMs(151_000));
        e = e.Input(200_000);
        Assert.Equal(0, e.IdleMs(200_000));
        Assert.Equal(5_000, e.IdleMs(205_000));
    }

    [Fact]
    public void After_a_wake_no_input_is_claimed_until_one_is_seen()
    {
        // Active up to the sleep, which the awake clock does not count: idle stood just under the threshold.
        var e = IdleEstimate.Start(120_000, 1_000).Woke(500_000);
        Assert.Equal(119_999, e.IdleMs(500_000));
        Assert.Equal(149_999, e.IdleMs(530_000));
        e = e.Input(531_000);
        Assert.Equal(0, e.IdleMs(531_000));
        Assert.Equal(119_999, e.IdleMs(900_000));
        // Input seen 10 s before the sleep: idle runs on from there.
        e = e.Input(990_000).Woke(1_000_000);
        Assert.Equal(210_000, e.IdleMs(1_200_000));
        // Already idle at the sleep: unchanged.
        var idle = IdleEstimate.Start(120_000, 1_000).Idled(200_000);
        Assert.Equal(idle, idle.Woke(300_000));
    }

    [Fact]
    public void A_title_is_read_as_utf8_or_latin1_without_trailing_nuls()
    {
        Assert.Equal("Café — notes", Titles.Decode(Encoding.UTF8.GetBytes("Café — notes\0"), utf8: true));
        Assert.Equal("Café", Titles.Decode([0x43, 0x61, 0x66, 0xe9], utf8: false));
    }
}

public class CompositorTests
{
    [Theory]
    [InlineData("gnome-shell\n", "gnome_shell")]
    [InlineData("kwin_wayland\n", "kwin")]
    [InlineData("python3.12\n", null)]
    [InlineData("gnome-shell-cal\n", null)]
    [InlineData("kwin_x11\n", null)]
    [InlineData("kwin_wayland_wr\n", null)]
    public void Only_the_compositor_itself_may_report_the_window_in_front(string comm, string? source) => Assert.Equal(source, Compositors.Source(comm));

    [Theory]
    [InlineData("org.example.Notes.desktop", "org.example.Notes")]
    [InlineData("org.example.Notes", "org.example.Notes")]
    [InlineData("window:12", null)]
    [InlineData("", null)]
    public void The_app_a_compositor_names_is_a_desktop_entry_id(string appId, string? hint) => Assert.Equal(hint, Compositors.AppHint(appId));

    [Fact]
    public void A_reported_window_has_its_title_and_no_window_is_nothing_in_front()
    {
        Assert.Equal(WindowInfo.Read("7", "Invoice draft"), Compositors.Window("7", "Invoice draft"));
        Assert.Equal(TitleState.Empty, Compositors.Window("7", "").TitleState);
        var none = Compositors.Window("", "Leftover");
        Assert.Null(none.Window);
        Assert.Null(none.Title);
        Assert.Equal(TitleState.NoWindow, none.TitleState);
        Assert.Equal(64, Compositors.Window(new string('a', 200), "x").Window!.Length);
    }
}
