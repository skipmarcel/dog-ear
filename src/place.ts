/** Where the reader is: a chapter, and the first character of their page. Kept on their device. */
export type Place = { chapter: number; position: number };

const KEY = "dog-ear:place:2";

export function savedPlace(chapters: { text: string }[]): Place {
  try {
    const place = JSON.parse(localStorage.getItem(KEY) ?? "null") as Place | null;
    const text = place && chapters[place.chapter]?.text;
    if (place && text && place.position >= 0 && place.position < text.length) {
      return { chapter: place.chapter, position: place.position };
    }
  } catch {
    // Storage can be blocked or hold something odd. Start at the beginning.
  }
  return { chapter: 0, position: 0 };
}

export function savePlace(place: Place): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(place));
  } catch {
    // Reading still works without a saved place.
  }
}
