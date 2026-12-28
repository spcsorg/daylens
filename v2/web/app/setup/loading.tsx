export default function Loading() {
  return (
    <div className="paper-pane" aria-busy="true" aria-label="Loading">
      <div className="wl-content">
        <div className="skel" style={{ width: 280, height: 56 }} />
        {Array.from({ length: 5 }, (_, i) => <div key={i} className="skel setup-skel" />)}
      </div>
    </div>
  );
}
