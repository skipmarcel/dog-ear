import type { IncomingMessage, ServerResponse } from "node:http";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

/** Runs api/ask.ts during `npm run dev`, the way Vercel runs it once deployed. */
function localApi(): Plugin {
  return {
    name: "local-api",
    configureServer(server) {
      server.middlewares.use("/api/ask", async (req: IncomingMessage, res: ServerResponse) => {
        try {
          if (req.method !== "POST") {
            res.writeHead(405).end();
            return;
          }
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(chunk as Buffer);
          const { POST } = (await server.ssrLoadModule("/api/ask.ts")) as typeof import("./api/ask");
          const response = await POST(
            new Request("http://localhost/api/ask", { method: "POST", body: Buffer.concat(chunks) }),
          );
          res.writeHead(response.status, { "content-type": "application/json" });
          res.end(await response.text());
        } catch (error) {
          console.error(error);
          res.writeHead(500, { "content-type": "application/json" }).end('{"error":"Something went wrong."}');
        }
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  // Lets the local server read .env.local. Only VITE_ names ever reach the browser.
  for (const [name, value] of Object.entries(loadEnv(mode, process.cwd(), ""))) {
    process.env[name] ??= value;
  }
  return { plugins: [react(), localApi()] };
});
