// Tells the Daylens capture helper which window is in front, whenever it or its title changes. Spec: v2/protocol/PROTOCOL.md.
// Plasma 6 names windows "window"; Plasma 5 names them "client".
const activated = workspace.windowActivated || workspace.clientActivated;
let current = null;

function report() {
    const w = current;
    // Nobody answers while Daylens isn't running; the report is dropped.
    callDBus('app.daylens.Capture1', '/app/daylens/Capture1', 'app.daylens.Capture1', 'Focus',
        w ? String(w.internalId) : '', w ? String(w.desktopFileName || w.resourceClass || '') : '', w ? String(w.caption || '') : '', w && w.pid > 0 ? w.pid : 0);
}

function follow(window) {
    if (current) current.captionChanged.disconnect(report);
    current = window || null;
    if (current) current.captionChanged.connect(report);
    report();
}

activated.connect(follow);
follow(workspace.activeWindow !== undefined ? workspace.activeWindow : workspace.activeClient);
