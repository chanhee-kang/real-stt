import { createServer } from 'node:http';
import { parse } from 'node:url';
import next from 'next';
import { WebSocketServer } from 'ws';
import { handleVoiceConnection } from './server/voice-bridge.mjs';

const dev = process.argv.includes('--dev');
const hostname = process.env.HOST || (dev ? '0.0.0.0' : '127.0.0.1');
const port = Number(process.env.PORT || 3000);
const app = next({ dev, hostname, port, turbopack: dev });
await app.prepare();
const handle = app.getRequestHandler();
const upgradeHandler = app.getUpgradeHandler();
const server = createServer((request, response) => {
  const parsed = parse(request.url || '', true);
  handle(request, response, parsed).catch((error) => {
    console.error('request.failed', error instanceof Error ? error.name : 'error');
    response.statusCode = 500;
    response.end();
  });
});
const voiceSockets = new WebSocketServer({ noServer: true });

server.on('upgrade', (request, socket, head) => {
  socket.on('error', () => {
    socket.destroy();
  });
  const { pathname } = parse(request.url || '');
  if (pathname === '/api/voice-bridge') {
    voiceSockets.handleUpgrade(request, socket, head, (client) => {
      handleVoiceConnection(client, request);
    });
    return;
  }
  upgradeHandler(request, socket, head).catch(() => socket.destroy());
});

server.listen(port, hostname, () => {
  console.log(`ready http://${hostname}:${port}`);
});
