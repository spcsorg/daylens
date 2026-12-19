namespace Daylens.Capture.Linux;

/// Where idle time comes from: the X server's IDLETIME counter, GNOME's idle monitor, or the Wayland idle protocol.
/// Each watches for one thing at a time, set by Arm: idle reaching a value, or (falling) the next input.
internal interface IIdleSource
{
    string Source { get; }
    long? IdleMs();
    void Arm(long valueMs, bool rising);
    void Disarm();
}

internal sealed unsafe class XSyncIdle(nint x, nuint counter) : IIdleSource
{
    nuint _alarm;

    public string Source => "xsync";

    public long? IdleMs() => Xext.XSyncQueryCounter(x, counter, out var v) != 0 ? ((long)v.Hi << 32) | v.Lo : null;

    public void Arm(long valueMs, bool rising)
    {
        var attrs = new Xext.AlarmAttributes
        {
            Counter = counter,
            ValueType = Xext.Absolute,
            WaitValue = new Xext.SyncValue { Hi = (int)(valueMs >> 32), Lo = (uint)valueMs },
            TestType = rising ? Xext.PositiveComparison : Xext.NegativeTransition,
            Events = 1,
        };
        if (_alarm == 0) _alarm = Xext.XSyncCreateAlarm(x, Xext.AllAlarmFields, &attrs);
        else Xext.XSyncChangeAlarm(x, _alarm, Xext.AllAlarmFields, &attrs);
        X.XFlush(x);
    }

    public void Disarm()
    {
        if (_alarm != 0) Xext.XSyncDestroyAlarm(x, _alarm);
        _alarm = 0;
        X.XFlush(x);
    }
}

internal sealed class GnomeIdle : IIdleSource
{
    public string Source => "mutter";
    public long? IdleMs() => Gnome.IdleMs();
    public void Arm(long valueMs, bool rising) => Gnome.Watch(valueMs, rising);
    public void Disarm() => Gnome.Unwatch();
}

/// The Wayland protocol's two events, turned into an idle time the shared scheduler can use.
internal sealed class WaylandIdle(long thresholdMs) : IIdleSource
{
    IdleEstimate _estimate = IdleEstimate.Start(thresholdMs, Clock.AwakeUs() / 1000);

    public string Source => "ext_idle";
    public long? IdleMs() => _estimate.IdleMs(Clock.AwakeUs() / 1000);
    public void Arm(long valueMs, bool rising) => Wayland.WatchAnyInput(!rising);
    public void Disarm() => Wayland.WatchAnyInput(false);

    public void Woke() => _estimate = _estimate.Woke(Clock.AwakeUs() / 1000);

    public void Saw(Wayland.Watch watch, bool idled)
    {
        var now = Clock.AwakeUs() / 1000;
        if (!idled) _estimate = _estimate.Input(now);
        else if (watch == Wayland.Watch.Threshold) _estimate = _estimate.Idled(now);
    }
}
