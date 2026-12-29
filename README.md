# Dog-ear

*A page-aware reading demo.*

A small web EPUB reader that opens with *Two Years Before the Mast* and answers questions about only the page you're on. The AI is never sent anything from later pages.

## Run it

```bash
npm install
npm run dev
```

It works without a key: answers are then placeholders, labelled "Stand-in answer". For real answers, copy `.env.example` to `.env.local` and set `ANTHROPIC_API_KEY` there. The key is read only by the server, and `.env.local` is ignored by git.

`npm test` drives the app in Chrome, with a local recorder in place of Claude. It needs no key and costs nothing.

## How it works

**Opening the book.** An EPUB is a zip of XHTML files plus a list giving their reading order. `shared/epub.ts` unzips it, follows that order, and turns each chapter into a list of text blocks with character positions.

**Splitting it into pages.** An EPUB has no pages; they depend on the screen and the font. `src/PageView.tsx` lays a chapter out in CSS columns, each exactly one page in size, and slides them past a window. `src/pages.ts` then asks the browser which column each character landed in, using a binary search, and records every page as a start and end position in the chapter.

**Keeping your place.** The saved place is the first character of the page, not a page number, so it survives rotating a phone or resizing a window.

**Asking about a page.** The browser sends the page's start and end positions and the question, not the text. The server (`api/ask.ts`) cuts that slice from its own copy of the book, so only book text can be sent as the page, and never more than a page's worth. Earlier questions aren't sent, because an answer from page 9 could spoil page 3. Under each answer, "See the text this used" shows the exact slice.

**What the model already knows.** Claude has probably read this book. Limiting the page text can't undo that, so the instructions in `server/claude.ts` also tell it to answer as someone who has only this page, and not to hint at what's coming. That part is a request to the model, not a guarantee.

## Limits

The defaults are 6 questions a minute and 30 a day for each reader, and 200 a day for everyone together. Change them with the variables in `.env.example`.

On Vercel, set up Upstash Redis so that all server instances share one count. Without it each instance counts alone and the limits are approximate. Set a spend limit on the API key's workspace as well.

## Hosting on Vercel

Import the repository; `vercel.json` has the settings. Add `ANTHROPIC_API_KEY` and the Redis variables in the project's environment settings.

## Not included

Illustrations, footnotes and the publisher's own styling are left out. The reader handles EPUBs without copy protection. To try another book, replace `public/book.epub`.

## The book

Text by Richard Henry Dana, Jr., 1840, with an introduction by Homer Eaton Keyes; public domain in the USA. The EPUB is the [Project Gutenberg edition](https://www.gutenberg.org/ebooks/2055), whose licence is inside the file. The typeface is Literata, under the SIL Open Font License.
