import { Header } from "../../ui/parts";

export default function Loading() {
  return (
    <>
      <Header title="My Firm" sub="Loading…" />
      <div className="scroll">
        <div className="skel" style={{ height: 20, width: 560, maxWidth: "100%", marginBottom: 24 }} />
        <div className="skel" style={{ height: 112, marginBottom: 24 }} />
        <div className="grid-2">
          <div className="skel" style={{ height: 320 }} />
          <div className="skel" style={{ height: 320 }} />
        </div>
      </div>
    </>
  );
}
