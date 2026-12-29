import { useEffect, useRef, useState, type FormEvent } from "react";
import { MAX_QUESTION, type AskReply, type AskRequest } from "../shared/ask";
import type { Page } from "./pages";

type Note = {
  id: number;
  chapter: number;
  page: Page;
  question: string;
  reply?: AskReply;
  error?: string;
};

type Props = { chapter: number; page: Page | null; open: boolean; onClose: () => void };

const SUGGESTIONS = ["What’s happening on this page?", "Who is on this page?", "Explain the old-fashioned words"];

let nextId = 1;

export function Margin({ chapter, page, open, onClose }: Props) {
  const [question, setQuestion] = useState("");
  const [notes, setNotes] = useState<Note[]>([]);
  const list = useRef<HTMLDivElement>(null);

  // A note belongs to the page it was asked on. After a resize the page may be
  // shorter, so a note is hidden if it drew on text past the end of this page.
  const shown = page
    ? notes.filter((n) => n.chapter === chapter && n.page.end <= page.end && n.page.end > page.start)
    : [];
  const waiting = shown.some((note) => !note.reply && !note.error);
  const latest = shown[shown.length - 1];

  useEffect(() => {
    // Bring the newest question to the top, so a long answer reads from its start.
    const newest = list.current?.lastElementChild as HTMLElement | null;
    if (latest && newest) list.current!.scrollTop = newest.offsetTop - list.current!.offsetTop;
  }, [latest?.id, latest?.reply, latest?.error]);

  async function ask(text: string) {
    const asked = text.trim();
    if (!asked || !page || waiting) return;
    const note: Note = { id: nextId++, chapter, page, question: asked };
    setNotes((all) => [...all, note]);
    setQuestion("");
    const finish = (result: Partial<Note>) =>
      setNotes((all) => all.map((n) => (n.id === note.id ? { ...n, ...result } : n)));

    try {
      // Only the page's position is sent, never earlier questions: an answer
      // from a later page must not follow the reader back to an earlier one.
      const body: AskRequest = { chapter, start: page.start, end: page.end, question: asked };
      const response = await fetch("/api/ask", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await response.json().catch(() => null);
      if (response.ok && data) finish({ reply: data as AskReply });
      else finish({ error: data?.error ?? "The answer didn’t come through. Try again." });
    } catch {
      finish({ error: "You seem to be offline. Your place is saved, so try again when you're back." });
    }
  }

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void ask(question);
  };

  return (
    <aside className={open ? "margin open" : "margin"} aria-label="Questions about this page">
      <div className="margin-head">
        <h2>In the margin</h2>
        <button className="close" onClick={onClose}>
          Back to the page
        </button>
      </div>
      <p className="promise">Answers use only the page in front of you. The AI is never shown what comes next.</p>

      <div className="notes" ref={list} aria-live="polite">
        {shown.map((note) => (
          <section key={note.id} className="note">
            <h3>{note.question}</h3>
            {note.reply?.mode === "stand-in" && <p className="stand-in">Stand-in answer: no AI connected</p>}
            {note.reply && <p className="answer">{note.reply.answer}</p>}
            {note.error && <p className="error">{note.error}</p>}
            {!note.reply && !note.error && <p className="waiting">Reading the page…</p>}
            {note.reply && (
              <details>
                <summary>See the text this used</summary>
                <blockquote>{note.reply.pageText}</blockquote>
              </details>
            )}
          </section>
        ))}
        {shown.length === 0 && (
          <ul className="suggestions">
            {SUGGESTIONS.map((text) => (
              <li key={text}>
                <button onClick={() => void ask(text)} disabled={!page}>
                  {text}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <form onSubmit={submit}>
        <label htmlFor="question">Ask about this page</label>
        <div className="field">
          <input
            id="question"
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            maxLength={MAX_QUESTION}
            autoComplete="off"
            enterKeyHint="send"
          />
          <button type="submit" disabled={!question.trim() || !page || waiting}>
            Ask
          </button>
        </div>
      </form>
    </aside>
  );
}
