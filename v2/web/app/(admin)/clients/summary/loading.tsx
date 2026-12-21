import { Header } from "../../../ui/parts";

export default function Loading() {
  return (
    <>
      <Header title="Client summary" sub="Loading…" />
      <div className="scroll">
        <div className="skel" style={{ height: 32, width: 520, maxWidth: "100%", marginBottom: 24 }} />
        <div className="skel" style={{ height: 112, marginBottom: 24 }} />
        <div className="skel" style={{ height: 320 }} />
      </div>
    </>
  );
}
