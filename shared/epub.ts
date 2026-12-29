/**
 * Opens an EPUB and turns it into plain chapters of text blocks.
 *
 * The browser (to draw pages) and the server (to look up page text) both run
 * this same file on the same EPUB. That matters: a page is described by
 * character positions, so both sides must agree on every character.
 *
 * An EPUB is a zip:
 *   META-INF/container.xml   says where the package file is
 *   the package file (.opf)  lists the files, and their reading order (the "spine")
 *   XHTML files              hold the text
 */
import { unzipSync, strFromU8 } from "fflate";
import { DOMParser, type Document, type Element, type Node } from "@xmldom/xmldom";

export type Run = { text: string; em?: boolean; strong?: boolean; caps?: boolean };
export type BlockKind = "heading" | "subheading" | "paragraph" | "quote" | "right" | "break";
export type Block = {
  kind: BlockKind;
  runs: Run[];
  /** Position of this block's first character in the chapter's text. */
  start: number;
  length: number;
};
export type Chapter = {
  title: string;
  blocks: Block[];
  /** All block texts joined with "\n". Page positions index into this. */
  text: string;
};
export type Book = { title: string; author: string; chapters: Chapter[] };

const ELEMENT = 1;
const TEXT = 3;
const CDATA = 4;

const elements = (root: Document | Element, name: string): Element[] =>
  Array.from(root.getElementsByTagNameNS("*", name)) as Element[];

const parse = (source: string, type: "text/xml" | "application/xhtml+xml") =>
  new DOMParser().parseFromString(source, type);

/** Resolves an href inside the zip, relative to the folder of the file that holds it. */
function resolve(folder: string, href: string): string {
  const out: string[] = [];
  for (const part of `${folder}/${decodeURIComponent(href.split("#")[0]!)}`.split("/")) {
    if (part === "..") out.pop();
    else if (part && part !== ".") out.push(part);
  }
  return out.join("/");
}

export function openEpub(bytes: Uint8Array): Book {
  const files = unzipSync(bytes);
  const read = (path: string): string => {
    const file = files[path];
    if (!file) throw new Error(`This EPUB is missing ${path}`);
    return strFromU8(file);
  };

  const container = parse(read("META-INF/container.xml"), "text/xml");
  const opfPath = elements(container, "rootfile")[0]?.getAttribute("full-path");
  if (!opfPath) throw new Error("This EPUB does not name its package file");
  const folder = opfPath.split("/").slice(0, -1).join("/");
  const opf = parse(read(opfPath), "text/xml");

  const manifest = new Map(elements(opf, "item").map((item) => [item.getAttribute("id"), item]));
  const sections = elements(opf, "itemref")
    .filter((ref) => ref.getAttribute("linear") !== "no")
    .map((ref) => manifest.get(ref.getAttribute("idref")))
    .filter(
      (item) => item && !/\bnav\b/.test(item.getAttribute("properties") ?? ""),
    )
    .flatMap((item) => {
      const path = resolve(folder, item!.getAttribute("href") ?? "");
      const body = elements(
        parse(read(path), "application/xhtml+xml"),
        "body",
      )[0];
      return body ? [{ path, body }] : [];
    });

  // The book's own table of contents: "file#id" (or just "file") -> chapter title.
  const contents = new Map<string, string>();
  const navItem = [...manifest.values()].find((item) =>
    /\bnav\b/.test(item.getAttribute("properties") ?? ""),
  );
  if (navItem) {
    const navPath = resolve(folder, navItem.getAttribute("href") ?? "");
    const navFolder = navPath.split("/").slice(0, -1).join("/");
    const toc = elements(
      parse(read(navPath), "application/xhtml+xml"),
      "nav",
    ).find((nav) => typeOf(nav) === "toc");
    for (const link of toc ? elements(toc, "a") : []) {
      const href = link.getAttribute("href") ?? "";
      const id = href.split("#")[1];
      const title = (link.textContent ?? "").replace(/\s+/g, " ").trim();
      contents.set(resolve(navFolder, href) + (id ? `#${id}` : ""), title);
    }
  }

  // Skip title pages and notes when the publisher has marked the story itself.
  const story = sections.filter(
    ({ body }) =>
      /\bbodymatter\b/.test(typeOf(body)) ||
      elements(body, "div").some((div) => hasClass(div, "chapter")),
  );
  const chapters = readChapters(
    story.length ? story : sections,
    contents,
  ).filter((chapter) => chapter.text.trim().length > 0);
  if (!chapters.length) throw new Error("This EPUB has no readable text");

  return {
    title: elements(opf, "title")[0]?.textContent?.trim() || "Untitled",
    author: elements(opf, "creator")[0]?.textContent?.trim() || "",
    chapters,
  };
}

const typeOf = (el: Element) =>
  el.getAttributeNS("http://www.idpf.org/2007/ops", "type") || el.getAttribute("epub:type") || "";

const hasClass = (el: Element, name: string) =>
  (el.getAttribute("class") ?? "").split(/\s+/).includes(name);

const BLOCK_TAGS = new Set([
  "p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "dt", "dd", "td", "th", "figcaption", "pre",
]);
const CONTAINER_TAGS = new Set([
  "body", "section", "article", "div", "blockquote", "ul", "ol", "dl", "table", "tbody", "thead", "tr",
  "header", "footer", "hgroup", "main", "aside", "figure",
]);
const SKIPPED_TAGS = new Set(["script", "style", "head", "img", "svg", "math", "audio", "video"]);

type Draft = { kind: BlockKind; runs: Run[] };

function readChapters(
  sections: { path: string; body: Element }[],
  contents: Map<string, string>,
): Chapter[] {
  const found: { title: string; drafts: Draft[] }[] = [];
  for (const { path, body } of sections) {
    const title = contents.get(path);
    // With no contents list, or none yet, each file is a chapter.
    if (title || !contents.size || !found.length)
      found.push({ title: title ?? "", drafts: [] });
    readSection(body, (id) => {
      const next = contents.get(`${path}#${id}`);
      if (next) found.push({ title: next, drafts: [] });
      return found[found.length - 1]!.drafts;
    });
  }
  return found.map(({ title, drafts }) => buildChapter(title, drafts));
}

function readSection(
  body: Element,
  chapterAt: (id: string | null) => Draft[],
): void {
  let drafts = chapterAt(null);
  let open: Run[] | null = null; // text sitting directly in a container, outside any <p>

  const flush = (kind: BlockKind) => {
    if (open) addBlock(kind, open);
    open = null;
  };
  const addBlock = (kind: BlockKind, runs: Run[]) => {
    const clean = tidy(runs);
    if (clean.length) drafts.push({ kind, runs: clean });
  };

  const walk = (node: Node, quoted: boolean) => {
    const kind: BlockKind = quoted ? "quote" : "paragraph";
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === TEXT || child.nodeType === CDATA) {
        if (open || child.nodeValue?.trim()) {
          (open ??= []).push({
            text: (child.nodeValue ?? "").replace(/[ \t\r\n]+/g, " "),
          });
        }
        continue;
      }
      if (child.nodeType !== ELEMENT) continue;
      const el = child as Element;
      const tag = (el.localName ?? "").toLowerCase();
      if (SKIPPED_TAGS.has(tag) || hasClass(el, "pg-boilerplate")) continue;
      const id = el.getAttribute("id");
      if (id) {
        const next = chapterAt(id);
        if (next !== drafts) flush(kind); //finish the old chapter's text first
        drafts = next;
      }
      if (tag === "hr") {
        flush(kind);
        drafts.push({ kind: "break", runs: [{ text: "* * *" }] });
      } else if (BLOCK_TAGS.has(tag)) {
        flush(kind);
        const runs: Run[] = [];
        inline(el, {}, runs);
        const firstHeading =
          /^h[1-6]$/.test(tag) && !drafts.some((d) => d.kind === "heading");
        addBlock(
          firstHeading
            ? "heading"
            : /^h[1-6]$/.test(tag)
              ? "subheading"
              : hasClass(el, "right")
                ? "right"
                : kind,
          runs,
        );
      } else if (CONTAINER_TAGS.has(tag)) {
        flush(kind);
        walk(el, quoted || tag === "blockquote");
        flush(quoted || tag === "blockquote" ? "quote" : "paragraph");
      } else {
        inline(el, {}, (open ??= []), true);
      }
    }
    flush(kind);
  };
  walk(body, false);
}

function buildChapter(listed: string, drafts: Draft[]): Chapter {
  const blocks: Block[] = [];
  let text = "";
  for (const draft of drafts) {
    if (blocks.length) text += "\n";
    const own = draft.runs.map((run) => run.text).join("");
    blocks.push({ ...draft, start: text.length, length: own.length });
    text += own;
  }
  const heading = blocks.find((block) => block.kind === "heading") ?? blocks[0];
  const title = listed || (heading ? text.slice(heading.start, heading.start + heading.length) : "");
  return { title: title.replace(/\s+/g, " ").slice(0, 80), blocks, text };
}

/** Collects styled text from inside one block. */
function inline(node: Node, style: Omit<Run, "text">, out: Run[], includeSelf = false): void {
  const visit = (child: Node, current: Omit<Run, "text">) => {
    if (child.nodeType === TEXT || child.nodeType === CDATA) {
      out.push({ ...current, text: (child.nodeValue ?? "").replace(/[ \t\r\n]+/g, " ") });
      return;
    }
    if (child.nodeType !== ELEMENT) return;
    const el = child as Element;
    const tag = (el.localName ?? "").toLowerCase();
    if (SKIPPED_TAGS.has(tag)) return;
    if (tag === "br") {
      out.push({ text: "\n" });
      return;
    }
    if (/\bnoteref\b/.test(typeOf(el))) return; // footnote numbers, which would link outside the page
    const next = { ...current };
    if (tag === "em" || tag === "i" || tag === "cite") next.em = true;
    if (tag === "strong") next.strong = true;
    if (tag === "b") next.caps = true;
    // Block tags nested in a block, such as <li><p>, still need a gap between their words.
    if (BLOCK_TAGS.has(tag) && out.length) out.push({ text: "\n" });
    for (let c = el.firstChild; c; c = c.nextSibling) visit(c, next);
  };
  if (includeSelf) visit(node, style);
  else for (let c = node.firstChild; c; c = c.nextSibling) visit(c, style);
}

/** Collapses whitespace the way a browser would, so positions match what is on screen. */
function tidy(runs: Run[]): Run[] {
  const out: Run[] = [];
  let last = "\n"; // pretend a line start, so leading spaces are dropped
  for (const run of runs) {
    let text = "";
    for (const ch of run.text.replace(/[ \t\r]+/g, " ")) {
      if (ch === " " && (last === " " || last === "\n")) continue;
      if (ch === "\n" && last === " ") {
        if (text.endsWith(" ")) text = text.slice(0, -1);
        else if (out.length) out[out.length - 1]!.text = out[out.length - 1]!.text.replace(/ $/, "");
      }
      text += ch;
      last = ch;
    }
    if (text) out.push({ ...run, text });
  }
  while (out.length) {
    const end = out[out.length - 1]!;
    end.text = end.text.replace(/[ \n]+$/, "");
    if (end.text) break;
    out.pop();
  }
  while (out.length && !out[0]!.text.replace(/^\n+/, "")) out.shift();
  if (out[0]) out[0].text = out[0].text.replace(/^\n+/, "");
  return out.filter((run) => run.text);
}
