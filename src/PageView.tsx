import { memo, useLayoutEffect, useRef, useState } from "react";
import type { Block, Chapter, Run } from "../shared/epub";
import { measurePages, type Page } from "./pages";

const GAP = 80;

type Props = {
  chapter: Chapter;
  pageIndex: number;
  onMeasure: (pages: Page[]) => void;
};

/** Shows one page of a chapter by sliding a row of page-sized columns behind a window. */
export function PageView({ chapter, pageIndex, onMeasure }: Props) {
  const frame = useRef<HTMLDivElement>(null);
  const flow = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [fontsReady, setFontsReady] = useState(false);

  // Text moves when the real font arrives, so wait for it before measuring.
  useLayoutEffect(() => {
    let current = true;
    const ready = () => current && setFontsReady(true);
    Promise.all([
      document.fonts.load('1em "Literata Variable"'),
      document.fonts.load('italic 1em "Literata Variable"'),
    ]).then(ready, ready);
    return () => {
      current = false;
    };
  }, []);

  useLayoutEffect(() => {
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = frame.current!;
      setSize((old) => (old?.width === width && old.height === height ? old : { width, height }));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(frame.current!);
    measure();
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!size?.width || !size.height || !fontsReady) return;
    onMeasure(measurePages(flow.current!, size.width + GAP, chapter.text.length));
  }, [chapter, size, fontsReady, onMeasure]);

  return (
    <div className="frame" ref={frame}>
      {size && (
        <div
          key={chapter.title + chapter.text.length}
          ref={flow}
          className="flow"
          style={{
            width: size.width,
            height: size.height,
            columnWidth: size.width,
            columnGap: GAP,
            transform: `translateX(${-pageIndex * (size.width + GAP)}px)`,
            visibility: fontsReady ? "visible" : "hidden",
          }}
        >
          <ChapterText blocks={chapter.blocks} />
        </div>
      )}
    </div>
  );
}

const TAGS = { heading: "h2", subheading: "h3", paragraph: "p", quote: "p", right: "p", break: "p" } as const;

const ChapterText = memo(({ blocks }: { blocks: Block[] }) =>
  blocks.map((block) => {
    const Tag = TAGS[block.kind];
    return (
      <Tag key={block.start} data-start={block.start} className={block.kind}>
        {block.runs.map((run, i) => (
          <Words key={i} run={run} />
        ))}
      </Tag>
    );
  }),
);

function Words({ run }: { run: Run }) {
  if (run.strong) return <strong>{run.text}</strong>;
  if (run.em) return <em>{run.text}</em>;
  if (run.caps) return <span className="caps">{run.text}</span>;
  return run.text;
}
