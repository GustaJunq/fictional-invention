/** Minimal HTTP front for the shared game server (headless validation / dev). */
import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import { ServerOptions, createGameServer } from './game-server';

export async function startHttpServer(opts: ServerOptions, port = 0): Promise<{ url: string; close(): Promise<void> }> {
  const gs = createGameServer(opts);
  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url ?? '/', 'http://localhost');
      const r = await gs.handle(u.pathname);
      res.writeHead(r.status, r.headers);
      res.end(r.body);
    } catch (e) {
      res.writeHead(500); res.end(String(e));
    }
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  const { port: p } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${p}/`, close: () => new Promise((r) => server.close(() => r())) };
}
