import readline from 'node:readline';
import { AuraMcpServer } from './mcp-server';
import { getAppVersion } from './paths';
import { SessionBridgeService } from './session-bridge';

const bridge = new SessionBridgeService();
const mcpServer = new AuraMcpServer({ bridge, version: getAppVersion() });

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity
});

const pending = new Set<Promise<void>>();

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  const task = (async () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      process.stdout.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error' }
        })}\n`
      );
      return;
    }

    const reply = await mcpServer.handleMessage(parsed);
    if (reply) {
      process.stdout.write(`${JSON.stringify(reply)}\n`);
    }
  })().finally(() => {
    pending.delete(task);
  });

  pending.add(task);
});

rl.on('close', () => {
  void Promise.allSettled(Array.from(pending)).then(() => {
    process.exit(0);
  });
});
