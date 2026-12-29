/** What the browser sends: where the page is, never the page's text. */
export type AskRequest = { chapter: number; start: number; end: number; question: string };

export type AskReply = {
  answer: string;
  /** "stand-in" means no API key is set and no AI was used. */
  mode: "claude" | "stand-in";
  /** The exact page text the server used, so a reader can check it. */
  pageText: string;
};

export const MAX_QUESTION = 300;
/** Longer than any page the reader draws. Stops one request from asking for a whole chapter. */
export const MAX_PAGE = 4500;
