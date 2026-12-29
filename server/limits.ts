/**
 * Counts questions so a public link can't run up a bill.
 *
 * With Upstash Redis set up, every server instance shares the counts. Without
 * it, each instance counts in its own memory, which is fine on a laptop but only
 * a soft limit on Vercel. The spend limit on the API key is the final backstop.
 */
import { createHash } from "node:crypto";

type Rule = { key: string; limit: number; seconds: number; message: string };

const memory = new Map<string, { count: number; expires: number }>();

function countInMemory(rules: Rule[]): number[] {
  const now = Date.now();
  for (const [key, entry] of memory) if (entry.expires <= now) memory.delete(key);
  return rules.map((rule) => {
    const entry = memory.get(rule.key) ?? { count: 0, expires: now + rule.seconds * 1000 };
    entry.count += 1;
    memory.set(rule.key, entry);
    return entry.count;
  });
}

async function countInRedis(url: string, token: string, rules: Rule[]): Promise<number[]> {
  const response = await fetch(`${url.replace(/\/$/, "")}/pipeline`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(
      rules.flatMap((rule) => [["INCR", rule.key], ["EXPIRE", rule.key, String(rule.seconds)]]),
    ),
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error(`Redis answered ${response.status}`);
  const results = (await response.json()) as { result: number }[];
  return rules.map((_, i) => {
    const count = Number(results[i * 2]?.result);
    if (!Number.isFinite(count)) throw new Error("Redis sent an unexpected reply");
    return count;
  });
}

const setting = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return process.env[name] && Number.isFinite(value) ? value : fallback;
};

/** Counts this question. Returns a message for the reader when a limit is reached. */
export async function overLimit(address: string): Promise<string | null> {
  const day = new Date().toISOString().slice(0, 10);
  const minute = Math.floor(Date.now() / 60_000);
  const reader = createHash("sha256").update(`${day}:${address}`).digest("hex").slice(0, 16);
  const own: Rule[] = [
    {
      key: `dogear:${reader}:${minute}`, limit: setting("DOGEAR_READER_PER_MINUTE", 6), seconds: 120,
      message: "That's a lot of questions at once. Give it a minute, then ask again.",
    },
    {
      key: `dogear:${reader}:${day}`, limit: setting("DOGEAR_READER_PER_DAY", 30), seconds: 90_000,
      message: "You've used today's questions for this demo. The book is still yours to read.",
    },
  ];
  const everyone: Rule[] = [
    {
      key: `dogear:all:${day}`, limit: setting("DOGEAR_EVERYONE_PER_DAY", 200), seconds: 90_000,
      message: "This demo has answered all the questions it can today. The book is still yours to read.",
    },
  ];

  // The reader's own limits come first, so one person who is over them can't use up everyone's.
  for (const rules of [own, everyone]) {
    const counts = await count(rules);
    const hit = rules.find((rule, i) => counts[i]! > rule.limit);
    if (hit) return hit.message;
  }
  return null;
}

async function count(rules: Rule[]): Promise<number[]> {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (url && token) {
    try {
      return await countInRedis(url, token, rules);
    } catch (error) {
      console.error("Shared question counter failed, counting in memory:", error);
    }
  }
  return countInMemory(rules);
}
