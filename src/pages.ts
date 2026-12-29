/**
 * Splits a chapter into pages.
 *
 * An EPUB has no pages. It is one long flow of text, so where a page ends
 * depends on the screen and the font. The browser lays the chapter out in CSS
 * columns that are each exactly one page wide and tall. Then this file asks it
 * where the characters landed: a page is the run of characters in one column.
 *
 * A page is stored as character positions, not as a page number, so a place in
 * the book means the same thing on a phone and on a laptop.
 */
export type Page = { start: number; end: number };

type Piece = { node: Text; start: number; end: number };

/** Every text node in the chapter, with its character positions in the chapter text. */
function textPieces(flow: HTMLElement): Piece[] {
  const pieces: Piece[] = [];
  for (const block of flow.querySelectorAll<HTMLElement>("[data-start]")) {
    let at = Number(block.dataset.start);
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      pieces.push({ node, start: at, end: at + node.length });
      at += node.length;
    }
  }
  return pieces;
}

/**
 * @param flow   the element laid out in columns
 * @param stride the width of one column plus the gap after it
 * @param length how many characters the chapter has
 */
export function measurePages(flow: HTMLElement, stride: number, length: number): Page[] {
  const pieces = textPieces(flow);
  const origin = flow.getBoundingClientRect().left;
  const range = document.createRange();

  /** Which column the character at this position is in. Spaces at a line's end have no box, so look ahead. */
  const columnAt = (position: number): number => {
    let low = 0;
    let high = pieces.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pieces[middle]!.end > position) high = middle;
      else low = middle + 1;
    }
    for (let i = low; i < pieces.length; i++) {
      const { node, start } = pieces[i]!;
      for (let at = Math.max(0, position - start); at < node.length; at++) {
        range.setStart(node, at);
        range.setEnd(node, at + 1);
        const box = range.getClientRects()[0];
        if (box && box.width > 0) return Math.floor((box.left - origin + 1) / stride);
      }
    }
    return Infinity;
  };

  // Text only ever flows forward through the columns, so each page's first
  // character can be found by halving the range instead of checking them all.
  const starts = [0];
  for (let column = 1; ; column++) {
    let low = starts[starts.length - 1]!;
    let high = length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (columnAt(middle) >= column) high = middle;
      else low = middle + 1;
    }
    if (low >= length || columnAt(low) === Infinity) break;
    if (low > starts[starts.length - 1]!) starts.push(low);
  }
  return starts.map((start, i) => ({ start, end: starts[i + 1] ?? length }));
}

export const pageHolding = (pages: Page[], position: number): number => {
  const index = pages.findIndex((page) => position < page.end);
  return index === -1 ? pages.length - 1 : index;
};
