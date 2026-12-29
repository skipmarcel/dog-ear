/**
 * End-to-end checks, in a real browser, against the real EPUB.
 *
 * Claude is replaced by a small local server that records every request, so the
 * tests can read exactly what would have been sent. No key and no cost.
 *
 *   npm test                         everything
 *   npm test -- phone                one part: laptop, phone, "small phone", server,
 *                                    or "book 1" to "book 5" (a fifth of the book each)
 *                                    (parts can run at the same time)
 *   (set CHROME=/path/to/chrome if it isn't found)
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdirSync } from "node:fs";
import { chromium } from "playwright-core";
import { createServer as createVite } from "vite";

const only = process.argv.slice(2).join(" ");
const wanted = (part) => !only || only === part;

// The menu entry for "Chapter I". The entries before it are short front matter.
const FIRST = 10;

const sent = [];
const claude = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  sent.push(JSON.parse(body));
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({
    id: "msg_test", type: "message", role: "assistant", model: "claude-opus-5-6",
    content: [{ type: "text", text: "A recorded test answer." }],
    stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
  }));
});
await new Promise((done) => claude.listen(0, "127.0.0.1", done));

Object.assign(process.env, {
  ANTHROPIC_API_KEY: "test-key-not-real",
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${claude.address().port}`,
  DOGEAR_READER_PER_MINUTE: "100000", DOGEAR_READER_PER_DAY: "100000", DOGEAR_EVERYONE_PER_DAY: "100000",
  UPSTASH_REDIS_REST_URL: "", KV_REST_API_URL: "",
});

const vite = await createVite({ cacheDir: `node_modules/.vite-test-${only.replaceAll(" ", "-") || "all"}`, server: { port: 0, host: "127.0.0.1" }, logLevel: "error" });
await vite.listen();
const url = vite.resolvedUrls.local[0];
const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

const chrome = [process.env.CHROME, "/opt/pw-browsers/chromium", "/usr/bin/google-chrome"].find((p) => p && existsSync(p));
const browser = await chromium.launch(chrome ? { executablePath: chrome } : { channel: "chrome" });

let failures = 0;
async function check(name, run) {
  try {
    await run();
    console.log(`ok    ${name}`);
  } catch (error) {
    failures++;
    console.log(`FAIL  ${name}\n      ${error.message.split("\n").slice(0, 12).join("\n      ")}`);
  }
}

const squash = (text) => text.replace(/\s+/g, "");
const label = (page) => page.locator(".turner p").innerText();
const settle = async (page) => {
  await page.waitForFunction(() => /^Page \d/.test(document.querySelector(".turner p")?.textContent ?? ""));
  // Animations are off in these tests, so two frames are enough for the page to land.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
};

/** A new reader starts on the cover. This checks that, then turns to the title page. */
const openBook = async (page) => {
  await page.goto(url, { timeout: 30_000 });
  await page.locator(".plate").waitFor();
  assert.equal(await label(page), "Cover", "a first visit should open on the cover");
  const next = page.getByRole("button", { name: "Next page" });
  await next.click();
  await next.click();
  await settle(page);
};

/**
 * What a person can see, worked out separately from the app: go through every
 * character on the sheet and keep those drawn inside the page's window.
 */
const visibleText = (page) =>
  page.evaluate(() => {
    const frame = document.querySelector(".frame").getBoundingClientRect();
    const walker = document.createTreeWalker(document.querySelector(".flow"), NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let text = "";
    while (walker.nextNode()) {
      const node = walker.currentNode;
      for (let i = 0; i < node.length; i++) {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const box = range.getClientRects()[0];
        if (!box) continue;
        const x = box.left + box.width / 2, y = box.top + box.height / 2;
        if (x > frame.left && x < frame.right && y > frame.top && y < frame.bottom) text += node.data[i];
      }
    }
    return text;
  });

async function askOnThisPage(page, phone, question = "What is happening here?") {
  if (phone) await page.getByRole("button", { name: "Ask about this page" }).click();
  await page.getByLabel("Ask about this page", { exact: true }).fill(question);
  const before = sent.length;
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await page.locator(".note").last().locator(".answer").waitFor();
  if (phone) {
    await page.getByRole("button", { name: "Back to the page" }).click();
  }
  assert.equal(sent.length, before + 1, "one question should make one request");
  return sent.at(-1);
}
const pageIn = (request) => {
  const content = request.messages[0].content;
  return content.slice("<page>\n".length, content.indexOf("\n</page>"));
};

const screens = [
  { name: "laptop", viewport: { width: 1280, height: 800 } },
  { name: "phone", viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
  { name: "small phone", viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
];
const BOOK_PARTS = 5;

for (const { name, ...options } of screens.filter((screen) => wanted(screen.name))) {
  const phone = name !== "laptop";
  const context = await browser.newContext({ ...options, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  await openBook(page);
  if (shots) await page.screenshot({ path: `${shots}/${name}-page.png` });

  await check(`${name}: what is sent to the AI is the text on screen, page by page through chapter 1`, async () => {
    await page.getByLabel("Chapter").selectOption(String(FIRST));
    await settle(page);
    const total = Number((await label(page)).match(/of (\d+)/)[1]);
    let whole = "";
    for (let i = 1; i <= total; i++) {
      assert.match(await label(page), new RegExp(`^Page ${i} of ${total}`));
      const seen = await visibleText(page);
      const request = await askOnThisPage(page, phone);
      assert.equal(squash(pageIn(request)), squash(seen), `page ${i} differs from the screen`);
      assert.equal(request.messages.length, 1, "no earlier questions or answers go along");
      whole += squash(pageIn(request));
      await page.getByRole("button", { name: "Next page" }).click();
      await settle(page);
    }
    const chapter = await page.evaluate(async (first) => {
      const { openEpub } = await import("/shared/epub.ts");
      return openEpub(new Uint8Array(await (await fetch("/book.epub")).arrayBuffer())).chapters[first].text;
    }, FIRST);
    assert.equal(whole, squash(chapter), "the pages together should be the whole chapter, with no gaps or repeats");
    assert.match(await label(page), /^Page 1 of/, "the last page should lead to the next chapter");
    assert.equal(await page.getByLabel("Chapter").inputValue(), String(FIRST + 1));
  });

  await check(`${name}: turning back from a chapter's first page lands on the last page before it`, async () => {
    await page.getByRole("button", { name: "Previous page" }).click();
    await settle(page);
    const [, at, total] = (await label(page)).match(/^Page (\d+) of (\d+)/);
    assert.equal(at, total);
    assert.equal(await page.getByLabel("Chapter").inputValue(), String(FIRST));
  });

  await check(`${name}: the place is kept after a reload`, async () => {
    await page.getByRole("button", { name: "Previous page" }).click();
    await settle(page);
    const before = await visibleText(page);
    await page.reload();
    await settle(page);
    assert.equal(await visibleText(page), before);
  });

  await check(`${name}: the place is kept when the screen changes size and back`, async () => {
    const before = await visibleText(page);
    const { width, height } = options.viewport;
    await page.setViewportSize({ width: height, height: width });
    await page.waitForTimeout(500);
    const turned = await visibleText(page);
    assert.ok(squash(turned).includes(squash(before).slice(0, 12)), "the same words should still be on screen");
    if (await page.locator(".margin").isVisible() || phone) {
      const request = await askOnThisPage(page, !(await page.locator(".margin").isVisible()));
      assert.equal(squash(pageIn(request)), squash(await visibleText(page)));
    }
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(500);
    assert.equal(await visibleText(page), before);
  });

  await check(`${name}: an answer stays with its own page`, async () => {
    await page.getByLabel("Chapter").selectOption(String(FIRST + 1));
    await settle(page);
    await page.getByRole("button", { name: "Next page" }).click();
    await settle(page);
    await askOnThisPage(page, phone, "Unique question for page two");
    const note = page.locator(".note", { hasText: "Unique question for page two" });
    assert.equal(await note.count(), 1);
    await page.getByRole("button", { name: "Previous page" }).click();
    await settle(page);
    assert.equal(await note.count(), 0, "a later page's answer must not show on an earlier page");
    await page.getByRole("button", { name: "Next page" }).click();
    await settle(page);
    assert.equal(await note.count(), 1);
  });

  await check(`${name}: nothing spills sideways, and buttons are easy to tap`, async () => {
    const spill = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(spill <= 0, `${spill}px too wide`);
    for (const button of await page.locator(".turner button").all()) {
      assert.ok((await button.boundingBox()).height >= 44);
    }
  });

  await check(`${name}: the cover and spine come before the book, and can't be asked about`, async () => {
    const chapters = page.getByLabel("Chapter");
    const next = page.getByRole("button", { name: "Next page" });
    const back = page.getByRole("button", { name: "Previous page" });
    const photo = page.locator(".plate");
    await chapters.selectOption("Cover");
    assert.ok(await photo.evaluate((img) => img.decode().then(() => img.naturalWidth > 0)), "the cover should load");
    if (shots) await page.screenshot({ path: `${shots}/${name}-cover.png` });
    assert.ok(await back.isDisabled(), "nothing comes before the cover");
    assert.ok(await page.locator(".suggestions button").first().isDisabled());
    await next.click();
    assert.equal(await label(page), "Spine");
    assert.ok(await photo.evaluate((img) => img.decode().then(() => img.naturalWidth > 0)), "the spine should load");
    if (shots) await page.screenshot({ path: `${shots}/${name}-spine.png` });
    await next.click();
    await settle(page);
    assert.equal(await chapters.inputValue(), "0");
    assert.match(await label(page), /^Page 1 /);
    await back.click();
    assert.equal(await label(page), "Spine");
    await chapters.selectOption(String(FIRST));
    await settle(page);
    assert.equal(squash(pageIn(await askOnThisPage(page, phone))), squash(await visibleText(page)));
  });

  if (name === "laptop") {
    await check("laptop: arrow keys turn pages, except while typing a question", async () => {
      await page.getByLabel("Chapter").selectOption(String(FIRST + 1));
      await settle(page);
      await page.keyboard.press("ArrowRight");
      await settle(page);
      assert.match(await label(page), /^Page 2 /);
      await page.locator("#question").focus();
      await page.keyboard.press("ArrowRight");
      await settle(page);
      assert.match(await label(page), /^Page 2 /);
    });
  }

  if (name === "phone") {
    await check("phone: a swipe turns the page", async () => {
      await page.getByLabel("Chapter").selectOption(String(FIRST + 1));
      await settle(page);
      const swipe = (from, to) => page.evaluate(([a, b]) => {
        const sheet = document.querySelector(".sheet");
        const point = (x) => new Touch({ identifier: 1, target: sheet, clientX: x, clientY: 300 });
        sheet.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [point(a)], changedTouches: [point(a)] }));
        sheet.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [], changedTouches: [point(b)] }));
      }, [from, to]);
      await swipe(300, 100);
      await settle(page);
      assert.match(await label(page), /^Page 2 /);
      await swipe(100, 300);
      await settle(page);
      assert.match(await label(page), /^Page 1 /);
    });
  }

  await check(`${name}: no errors in the browser console`, () => assert.deepEqual(problems, []));
  await context.close();
}

for (let part = 1; part <= BOOK_PARTS; part++) {
  if (!wanted(`book ${part}`)) continue;
  const context = await browser.newContext({ viewport: screens[0].viewport, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  await openBook(page);
  await check(`book ${part}: every page of every fifth chapter matches the screen`, async () => {
    const chapters = await page.locator("select option").evaluateAll((all) => all.filter((o) => /^\d+$/.test(o.value)).length);
    let checked = 0;
    for (let c = part - 1; c < chapters; c += BOOK_PARTS) {
      await page.getByLabel("Chapter").selectOption(String(c));
      await settle(page);
      const total = Number((await label(page)).match(/of (\d+)/)[1]);
      for (let i = 1; i <= total; i++) {
        assert.equal(squash(pageIn(await askOnThisPage(page, false))), squash(await visibleText(page)), `chapter ${c + 1}, page ${i}`);
        checked++;
        if (i < total) {
          await page.getByRole("button", { name: "Next page" }).click();
          await settle(page);
        }
      }
    }
    console.log(`      (${checked} pages, from ${chapters} chapters)`);
    await page.getByLabel("Chapter").selectOption(String(chapters - 1));
    await settle(page);
    while (!/^Page (\d+) of \1 /.test(await label(page))) {
      await page.getByRole("button", { name: "Next page" }).click();
      await settle(page);
    }
    assert.ok(await page.getByRole("button", { name: "Next page" }).isDisabled(), "the last page has no next page");
  });
  await check(`book ${part}: no errors in the browser console`, () => assert.deepEqual(problems, []));
  await context.close();
}

if (wanted("server")) await serverChecks();

await browser.close();
await vite.close();
claude.close();
console.log(failures ? `\n${failures} failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);

async function serverChecks() {
const post = (body) =>
  fetch(`${url}api/ask`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });

await check("server: the menu lists the book's own chapters, each opening with its own heading", async () => {
  const { openEpub } = await vite.ssrLoadModule("/shared/epub.ts");
  const { chapters } = openEpub(new Uint8Array(await (await fetch(`${url}book.epub`)).arrayBuffer()));
  assert.equal(chapters.filter((c) => /^CHAPTER [IVXL]+ /.test(c.title)).length, 36);
  for (const c of chapters) {
    assert.ok(squash(c.text).startsWith(squash(c.title)), `"${c.title}" should open with its own heading`);
  }
});

await check("server: refuses made-up pages, oversized pages and bad questions", async () => {
  const good = { chapter: FIRST, start: 0, end: 500, question: "Who is this?" };
  const before = sent.length;
  for (const bad of [
    { ...good, end: 9000 }, { ...good, start: -1 }, { ...good, start: 500 }, { ...good, chapter: 99 },
    { ...good, chapter: "length" }, { ...good, end: 1.5 }, { ...good, question: "  " },
    { ...good, question: "x".repeat(301) }, null, "not json",
  ]) assert.equal((await post(bad)).status, 400, JSON.stringify(bad));
  assert.equal(sent.length, before, "none of these should reach the AI");
  assert.equal((await post(good)).status, 200);
});

await check("server: ignores page text supplied by the browser", async () => {
  await post({ chapter: FIRST, start: 0, end: 500, question: "Who?", pageText: "SMUGGLED", text: "SMUGGLED" });
  assert.ok(!JSON.stringify(sent.at(-1)).includes("SMUGGLED"));
});

await check("server: stops at the limit and explains why", async () => {
  process.env.DOGEAR_EVERYONE_PER_DAY = "1";
  const before = sent.length;
  const response = await post({ chapter: FIRST, start: 0, end: 500, question: "Who?" });
  assert.equal(response.status, 429);
  assert.match((await response.json()).error, /today/);
  assert.equal(sent.length, before);
  process.env.DOGEAR_EVERYONE_PER_DAY = "100000";
});

await check("server: shared limits are read from Redis when it is set up", async () => {
  let commands;
  const redis = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    commands = JSON.parse(body);
    res.end(JSON.stringify(commands.map(() => ({ result: 500000 }))));
  });
  await new Promise((done) => redis.listen(0, "127.0.0.1", done));
  process.env.UPSTASH_REDIS_REST_URL = `http://127.0.0.1:${redis.address().port}`;
  process.env.UPSTASH_REDIS_REST_TOKEN = "t";
  assert.equal((await post({ chapter: FIRST, start: 0, end: 500, question: "Who?" })).status, 429);
  assert.equal(commands[0][0], "INCR");
  process.env.UPSTASH_REDIS_REST_URL = "";
  redis.close();
});

await check("server: without a key, answers are labelled as a stand-in and no request is made", async () => {
  delete process.env.ANTHROPIC_API_KEY;
  const before = sent.length;
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await openBook(page);
  await page.getByRole("button", { name: "Who is on this page?" }).click();
  await page.getByText("Stand-in answer: no AI connected").waitFor();
  if (shots) await page.screenshot({ path: `${shots}/laptop-answer.png` });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(400);
  await page.getByRole("button", { name: "Ask about this page" }).click();
  await page.waitForTimeout(400);
  if (shots) await page.screenshot({ path: `${shots}/phone-margin.png` });
  assert.equal(sent.length, before);
  await context.close();
});
}
