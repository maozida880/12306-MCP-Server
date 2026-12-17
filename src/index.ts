#!/usr/bin/env node
import { Command } from 'commander';
import { createServer } from 'node:http';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { SSEServerTransport } from '@modelcontextprotocol/server-legacy/sse';
import { makeServer, health, VERSION, railway } from './server.js';
import { sessionManager } from './http-client/index.js';
import type { RailSource } from './query.js';

export { makeServer };
export function httpServer(source: RailSource = railway, mode = 'http') {
    const factory = () => makeServer(source, mode);
    const handler = createMcpHandler(factory);
    const mcp = toNodeHandler(handler);
    const connections = new Map<string, SSEServerTransport>();
    const hosts = new Set([
        'localhost',
        '127.0.0.1',
        '[::1]',
        ...(process.env.ALLOWED_HOSTS ?? '')
            .toLowerCase()
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
    ]);
    const server = createServer(async (req, res) => {
        const reply = (code: number, data: unknown) => {
            res.writeHead(code, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(data));
        };
        try {
            const host = req.headers.host?.toLowerCase();
            if (!host || !hosts.has(host.replace(/:\d+$/, ''))) return reply(403, 'Host rejected');
            if (
                req.headers.origin &&
                !['http://' + host, 'https://' + host].includes(req.headers.origin.toLowerCase())
            )
                return reply(403, 'Origin rejected');
            const url = new URL(req.url ?? '/', 'http://localhost');
            const path = url.pathname.replace(/\/$/, '');
            if (req.method === 'GET' && path === '/health')
                return reply(200, { status: 'live', version: VERSION });
            if (req.method === 'GET' && path === '/health/detailed')
                return reply(200, health(mode));
            if (
                req.method === 'GET' &&
                path === '/metrics' &&
                process.env.ENABLE_METRICS === 'true'
            ) {
                const { poolStatus, pendingRequests } = sessionManager.getHealthStatus();
                res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4' });
                res.end(
                    'session_pool_total ' +
                        poolStatus.total +
                        '\nsession_pool_available ' +
                        poolStatus.available +
                        '\nsession_pending_requests ' +
                        pendingRequests +
                        '\n',
                );
                return;
            }
            if (path === '/mcp') return await mcp(req, res);
            if (path === '/sse' && req.method === 'GET') {
                if (connections.size >= 64) return reply(503, 'Too many connections');
                const transport = new SSEServerTransport('/message', res);
                connections.set(transport.sessionId, transport);
                res.once('close', () => connections.delete(transport.sessionId));
                await factory().connect(transport);
                return;
            }
            if (path === '/message' && req.method === 'POST') {
                const transport = connections.get(url.searchParams.get('sessionId') ?? '');
                if (!transport) return reply(404, 'Unknown session');
                return await transport.handlePostMessage(req, res);
            }
            reply(404, 'Use /mcp');
        } catch {
            if (!res.headersSent) reply(500, 'Request failed');
            else res.end();
        }
    });
    server.once('close', () => {
        void handler.close();
    });
    return server;
}
function main() {
    const args = new Command()
        .name('12306-mcp-server')
        .version(VERSION)
        .option('--host <host>')
        .option('--port <port>')
        .option('--transport <mode>', 'stdio | http | sse')
        .parse()
        .opts();
    const mode =
        args.transport ??
        process.env.TRANSPORT_MODE ??
        (args.port || args.host || process.env.SERVER_PORT || process.env.SERVER_HOST
            ? 'http'
            : 'stdio');
    const finish = () => {
        sessionManager.cleanup();
        process.exit(0);
    };
    process.once('SIGINT', finish);
    process.once('SIGTERM', finish);
    if (mode === 'stdio') {
        serveStdio(() => makeServer());
        process.stdin.once('end', () => sessionManager.cleanup());
        return;
    }
    if (!['http', 'sse'].includes(mode)) throw Error('Invalid transport');
    const port = Number(args.port ?? process.env.SERVER_PORT ?? 8080);
    const host = args.host ?? process.env.SERVER_HOST ?? '127.0.0.1';
    httpServer(railway, mode).listen(port, host, () =>
        console.error('[Main] READY', mode, host, port),
    );
}
if (require.main === module) main();
