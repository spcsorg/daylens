export default function Loading() {
  return (
    <div className="setup-left" aria-busy="true" aria-label="Loading">
      <span className="login-logo" />
      <div className="skel" style={{ width: 280, height: 34 }} />
      <div className="setup-body">
        {Array.from({ length: 8 }, (_, i) => <div key={i} className="skel setup-skel" />)}
      </div>
    </div>
  );
}
