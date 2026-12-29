import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { openEpub, type Book } from "../shared/epub";
import { Margin } from "./Margin";
import { PageView } from "./PageView";
import { pageHolding, type Page } from "./pages";
import { isFirstVisit, savedPlace, savePlace, type Place } from "./place";
/** Photos shown before the book. They aren't chapters, so the chapter numbers stay the same. */
const PLATES = [
  {
    name: "Cover",
    src: "/cover.png",
    alt: "Cloth cover: a barefoot sailor holds the mast and shades his eyes",
  },
  {
    name: "Spine",
    src: "/spine.png",
    alt: "Spine: the title, Dana, a ship in full sail, and A. L. Burt Company",
  },
];
export function App() {
  const [book, setBook] = useState<Book | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    fetch("/book.epub")
      .then((response) => {
        if (!response.ok)
          throw new Error(`The book answered ${response.status}`);
        return response.arrayBuffer();
      })
      .then((bytes) => setBook(openEpub(new Uint8Array(bytes))))
      .catch((error) => {
        console.error(error);
        setFailed(true);
      });
  }, []);

  if (failed) {
    return (
      <p className="opening">
        The book wouldn't open. Check your connection and reload the page.
      </p>
    );
  }
  if (!book) return <p className="opening">Opening the book…</p>;
  return <Reader book={book} />;
}

function Reader({ book }: { book: Book }) {
  const [place, setPlace] = useState<Place>(() => savedPlace(book.chapters));
  const [measured, setMeasured] = useState<{
    chapter: number;
    pages: Page[];
  } | null>(null);
  const [plate, setPlate] = useState<number | null>(() =>
    isFirstVisit() ? 0 : null,
  ); // which photo is showing, if any
  const [asking, setAsking] = useState(false); // phones only: is the question sheet open?

  const chapter = book.chapters[place.chapter]!;
  const pages = measured?.chapter === place.chapter ? measured.pages : null;
  const index = pages ? pageHolding(pages, place.position) : 0;
  const page = plate === null ? (pages?.[index] ?? null) : null;

  const onMeasure = useCallback(
    (next: Page[]) => setMeasured({ chapter: place.chapter, pages: next }),
    [place.chapter],
  );

  const goTo = useCallback((next: Place) => {
    setPlate(null);
    setPlace(next);
    savePlace(next);
  }, []);

  const turn = useCallback(
    (step: 1 | -1) => {
      if (plate !== null) {
        if (PLATES[plate + step]) setPlate(plate + step);
        else if (step === 1) goTo({ chapter: 0, position: 0 });
        return;
      }
      if (!pages) return;
      const target = pages[index + step];
      if (target) goTo({ chapter: place.chapter, position: target.start });
      else {
        const neighbour = book.chapters[place.chapter + step];
        if (!neighbour) {
          if (step === -1) setPlate(PLATES.length - 1);
          return;
        }
        goTo({
          chapter: place.chapter + step,
          position: step === 1 ? 0 : neighbour.text.length - 1,
        });
      }
    },
    [plate, pages, index, place.chapter, book, goTo],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        target.closest("input, textarea, select")
      )
        return;
      if (event.key === "ArrowRight" || event.key === "PageDown") turn(1);
      else if (event.key === "ArrowLeft" || event.key === "PageUp") turn(-1);
      else if (event.key === "Escape") setAsking(false);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [turn]);

  const touch = useRef<{ x: number; y: number } | null>(null);
  const swipe = {
    onTouchStart: (event: React.TouchEvent) => {
      const point = event.touches[0]!;
      touch.current =
        event.touches.length === 1
          ? { x: point.clientX, y: point.clientY }
          : null;
    },
    onTouchEnd: (event: React.TouchEvent) => {
      const from = touch.current;
      touch.current = null;
      const to = event.changedTouches[0];
      if (!from || !to || !window.getSelection()?.isCollapsed) return;
      const across = to.clientX - from.x;
      if (
        Math.abs(across) > 45 &&
        Math.abs(across) > 2 * Math.abs(to.clientY - from.y)
      ) {
        turn(across < 0 ? 1 : -1);
      }
    },
  };

  const progress = useMemo(() => {
    const lengths = book.chapters.map((c) => c.text.length);
    const before = lengths.slice(0, place.chapter).reduce((a, b) => a + b, 0);
    return Math.round(
      (100 * (before + (page?.end ?? place.position))) /
        lengths.reduce((a, b) => a + b, 0),
    );
  }, [book, place, page]);
  const ready = plate !== null || !!pages; // a photo needs no measuring
  const atStart = plate === 0;
  const atEnd =
    plate === null &&
    !!pages &&
    place.chapter === book.chapters.length - 1 &&
    index === pages.length - 1;

  return (
    <div className="desk">
      <header>
        <h1>
          Dog-ear <small>a page-aware reading demo</small>
        </h1>
        <select
          aria-label="Chapter"
          value={plate === null ? place.chapter : PLATES[plate]!.name}
          onChange={(event) => {
            const photo = PLATES.findIndex(
              (p) => p.name === event.target.value,
            );
            if (photo !== -1) setPlate(photo);
            else
              goTo({
                chapter: Number(event.target.value),
                position: 0,
              });
            event.target.blur(); // so the arrow keys turn pages again
          }}
        >
          {PLATES.map((p) => (
            <option key={p.name}>{p.name}</option>
          ))}
          {book.chapters.map((c, i) => (
            <option key={i} value={i}>
              {c.title}
            </option>
          ))}
        </select>
      </header>

      <main>
        <article
          className="sheet"
          aria-label={`${book.title} by ${book.author}`}
          {...swipe}
        >
          <p className="running-head">{book.title}</p>
          {plate === null ? (
            <PageView
              chapter={chapter}
              pageIndex={index}
              onMeasure={onMeasure}
            />
          ) : (
            <img
              className="plate"
              src={PLATES[plate]!.src}
              alt={PLATES[plate]!.alt}
            />
          )}
          <nav className="turner" aria-label="Pages">
            <button
              onClick={() => turn(-1)}
              disabled={!ready || atStart}
              aria-label="Previous page"
            >
              <Arrow back />
            </button>
            <p aria-live="polite">
              {plate !== null
                ? PLATES[plate]!.name
                : pages
                  ? `Page ${index + 1} of ${pages.length} in this chapter`
                  : "Setting the page…"}
              {plate === null && <span> · {progress}% of the book</span>}
            </p>
            <button
              onClick={() => turn(1)}
              disabled={!ready || atEnd}
              aria-label="Next page"
            >
              <Arrow />
            </button>
          </nav>
        </article>

        <button
          className="open-margin"
          onClick={() => setAsking(true)}
          disabled={!page}
        >
          Ask about this page
        </button>
        <Margin
          chapter={place.chapter}
          page={page}
          open={asking}
          onClose={() => setAsking(false)}
        />
      </main>
    </div>
  );
}

const Arrow = ({ back }: { back?: boolean }) => (
  <svg
    viewBox="0 0 24 24"
    width="22"
    height="22"
    aria-hidden="true"
    style={back ? { transform: "scaleX(-1)" } : undefined}
  >
    <path
      d="M4 12h15M13 6l6 6-6 6"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);
