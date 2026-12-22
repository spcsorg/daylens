import { Header } from "../../../ui/parts";

export default function Loading() {
  return (
    <>
      <Header title="Loading…" sub="" back="/people" />
      <div className="scroll">
        <div className="skel" style={{ height: 20, width: 560, maxWidth: "100%", marginBottom: 24 }} />
        <div className="person-week">
          <div className="skel" style={{ height: 520 }} />
          <div className="skel" style={{ height: 240 }} />
        </div>
      </div>
    </>
  );
}
