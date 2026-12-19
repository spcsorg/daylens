using Daylens.Capture.Core;

namespace Daylens.Capture.Linux;

internal static class Clock
{
    static readonly object Gate = new();
    static TimeZoneInfo _zone = TimeZoneInfo.Local;

    static long Us(int clock)
    {
        Libc.clock_gettime(clock, out var ts);
        return ts.Sec * 1_000_000 + ts.Nsec / 1000;
    }

    public static long WallMs() => Us(Libc.CLOCK_REALTIME) / 1000;

    // CLOCK_BOOTTIME keeps counting while the machine sleeps.
    public static long MonoUs() => Us(Libc.CLOCK_BOOTTIME);

    // CLOCK_MONOTONIC stops while the machine sleeps, which lets the service tell sleep from a stall.
    public static long AwakeUs() => Us(Libc.CLOCK_MONOTONIC);

    public static EventTime Now()
    {
        var wall = WallMs();
        TimeZoneInfo zone;
        lock (Gate) zone = _zone;
        return new EventTime(wall, MonoUs(), zone.Id, (int)zone.GetUtcOffset(DateTimeOffset.FromUnixTimeMilliseconds(wall)).TotalMinutes);
    }

    /// .NET caches the local zone; drop the cache and report whether the zone itself changed.
    public static bool RefreshTimeZone()
    {
        TimeZoneInfo.ClearCachedData();
        var zone = TimeZoneInfo.Local;
        lock (Gate)
        {
            var changed = zone.Id != _zone.Id;
            _zone = zone;
            return changed;
        }
    }

    /// The kernel names each boot, so the name survives clock changes.
    public static string BootId()
    {
        try { return File.ReadAllText("/proc/sys/kernel/random/boot_id").Trim(); }
        catch { return BootIdentity.Compute(null, WallMs(), MonoUs()); }
    }
}

internal static class Diag
{
    /// Fixed codes only; never titles, names, paths or exception messages.
    public static void Write(string code, string value = "1")
    {
        try { Console.Error.WriteLine($"{code}={value}"); } catch { }
    }
}
