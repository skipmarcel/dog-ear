/**
 * POST /api/ask
 *
 * The browser says where the page is (chapter, first and last character) and
 * asks a question. This looks the text up in the server's own copy of the book,
 * so what reaches Claude is always one slice of the book and nothing else.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { MAX_PAGE, MAX_QUESTION, type AskReply, type AskRequest } from "../shared/ask.js";
import { openEpub, type Book } from "../shared/epub.js";
import { askClaude, NoAnswer } from "../server/claude.js";
import { overLimit } from "../server/limits.js";

let book: Promise<Book> | undefined;
const loadBook = () =>
  (book ??= readFile(path.join(process.cwd(), "public", "book.epub")).then((bytes) =>
    openEpub(new Uint8Array(bytes)),
  ));

const problem = (status: number, error: string) => Response.json({ error }, { status });

export async function POST(request: Request): Promise<Response> {
  let body: Partial<AskRequest> | null;
  try {
    body = (await request.json()) as Partial<AskRequest> | null;
  } catch {
    return problem(400, "That question didn't arrive in one piece. Please try again.");
  }

  const question = typeof body?.question === "string" ? body.question.trim() : "";
  if (!question) return problem(400, "Type a question first.");
  if (question.length > MAX_QUESTION) {
    return problem(400, `Please keep questions under ${MAX_QUESTION} characters.`);
  }

  const { chapters } = await loadBook();
  const { chapter, start, end } = body as AskRequest;
  const text = Number.isInteger(chapter) ? chapters[chapter]?.text : undefined;
  if (
    text === undefined || !Number.isInteger(start) || !Number.isInteger(end) ||
    start < 0 || end <= start || end > text.length || end - start > MAX_PAGE
  ) {
    return problem(400, "That page couldn't be found. Reload the book and try again.");
  }
  const pageText = text.slice(start, end).trim();

  // Vercel sets x-real-ip itself, so a visitor can't fake it there.
  const limited = await overLimit(request.headers.get("x-real-ip") ?? "local");
  if (limited) return problem(429, limited);

  if (!process.env.ANTHROPIC_API_KEY) {
    return Response.json({ answer: standIn(pageText), mode: "stand-in", pageText } satisfies AskReply);
  }

  try {
    const answer = await askClaude(pageText, question);
    return Response.json({ answer, mode: "claude", pageText } satisfies AskReply);
  } catch (error) {
    if (error instanceof NoAnswer) {
      return problem(502, "No answer came back for that one. Try asking it another way.");
    }
    if (error instanceof Anthropic.RateLimitError) {
      return problem(503, "Too many people are asking at once. Try again in a minute.");
    }
    if (error instanceof Anthropic.APIError) {
      console.error("Claude API error", error.status, error.message);
      return problem(502, "The answer didn't come through. Your place is safe, so try again.");
    }
    throw error;
  }
}

function standIn(pageText: string): string {
  const words = pageText.split(/\s+/);
  const quote = (part: string[]) => `“${part.join(" ")}”`;
  return (
    `This is a placeholder, not an AI answer. With an API key set, Claude would answer from ` +
    `the ${words.length} words on this page, which run from ${quote(words.slice(0, 6))} ` +
    `to ${quote(words.slice(-6))}.`
  );
}
