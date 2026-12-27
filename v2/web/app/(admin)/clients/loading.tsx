import { Header } from "../../ui/parts";

export default function Loading() {
  return (
    <>
      <Header title="Clients" sub="Loading…" />
      <div className="scroll">
        <div className="skel" style={{ width: 320, maxWidth: "100%", height: 32, marginBottom: 24 }} />
        <div className="skel" style={{ height: 520 }} />
      </div>
    </>
  );
}
