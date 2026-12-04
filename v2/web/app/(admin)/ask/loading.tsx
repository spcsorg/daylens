import { Header } from "../../ui/parts";

export default function Loading() {
  return (
    <>
      <Header title="Ask" sub="Loading…" />
      <div className="scroll">
        <div className="ask-thread">
          <div className="skel" style={{ height: 44, width: "50%", alignSelf: "flex-end" }} />
          <div className="skel" style={{ height: 120, width: "80%" }} />
        </div>
      </div>
    </>
  );
}
