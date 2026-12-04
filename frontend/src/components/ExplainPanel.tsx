import { useEffect, useState } from "react";
import { api, useLatest } from "../api/client";

interface Answer {
  intent: string;
  supported: boolean;
  question?: string;
  answer: string[];
  run_id: string;
  input_hash: string;
  cached: boolean;
}

const INTENTS: [string, string][] = [
  ["why_transfer_qty", "Why this transfer quantity?"],
  ["extra_freight", "What does the extra freight buy?"],
  ["why_recommended", "Why this recommendation?"],
  ["job_days", "How are job-days counted?"],
  ["delayed_shipment", "What happened to the shipment?"],
];

/** Read-only explanations assembled by the backend from the active run's stored result. */
export default function ExplainPanel({ runId }: { runId: string }) {
  const res = useLatest<Answer>();
  const [question, setQuestion] = useState("");
  const [active, setActive] = useState<string | null>(null);

  // A new run makes any shown answer stale: re-ask the same intent against the new run.
  useEffect(() => {
    if (active && active !== "auto") ask(active);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId]);

  function ask(intent: string, q?: string) {
    setActive(intent);
    res.run(`${runId}:${intent}:${q ?? ""}`, (signal) =>
      api.post<Answer>("/api/explain", { run_id: runId, intent, question: q ?? null }, signal),
    );
  }

  const shown = res.data && res.data.run_id === runId ? res.data : null;
  return (
    <section className="block" aria-label="Explain this decision" data-testid="explain-panel">
      <header><h3>Explain this decision</h3><span className="small muted">Answers come only from {runId}</span></header>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        {INTENTS.map(([id, label]) => (
          <button key={id} className="btn small" aria-pressed={active === id} onClick={() => ask(id)} data-testid={`explain-${id}`}>
            {label}
          </button>
        ))}
      </div>
      <form
        style={{ display: "flex", gap: 6 }}
        onSubmit={(e) => {
          e.preventDefault();
          if (question.trim()) ask("auto", question.trim());
        }}
      >
        <input
          aria-label="Ask a planner question"
          placeholder="Ask, for example: why did the transfer drop?"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          style={{ flex: 1, padding: "6px 8px", border: "1px solid var(--line)", borderRadius: 4 }}
        />
        <button className="btn" type="submit">Ask</button>
      </form>
      {res.error && <div className="error-box" role="alert">{res.error}</div>}
      {shown && (
        <div className={`note${shown.supported ? "" : " warn"}`} data-testid="explain-answer">
          {shown.question && <p style={{ fontWeight: 600, marginBottom: 4 }}>{shown.question}</p>}
          {shown.answer.map((a, i) => <p key={i} style={{ marginBottom: 4 }}>{a}</p>)}
          <p className="small muted">Source: {shown.run_id}, inputs {shown.input_hash}{shown.cached ? ", cached for this run" : ""}</p>
        </div>
      )}
    </section>
  );
}
