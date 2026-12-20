import type { NextFunction, Request, Response } from 'express';
import http from 'node:http';

/**
 * Public MCP endpoint for agents: POST/GET/DELETE https://<host>/mcp/a2a → agent-task-mcp's /mcp/a2a (docs/A2A_DESIGN.md).
 * agent-task-mcp is not reachable from outside, so the backend streams the request through (Streamable HTTP: the answer
 * may be JSON or an event stream, so nothing is buffered). Only requests that carry an agent key are forwarded;
 * agent-task-mcp passes that key on to the API, which is what authenticates every tool call.
 */
export function mcpRelay(target: string) {
  const to = new URL(target.replace(/\/+$/, '') + '/mcp/a2a');
  return (req: Request, res: Response, _next: NextFunction) => {
    if (req.method === 'OPTIONS') return void res.status(204).end();
    if (!/^Bearer\s+mak_/i.test(req.headers.authorization ?? '')) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="agent-task"');
      return void res.status(401).json({ error: { code: 'UNAUTHORIZED', message: '에이전트 키(Authorization: Bearer mak_…)가 필요해요' } });
    }
    const headers: http.OutgoingHttpHeaders = {};
    for (const k of ['authorization', 'content-type', 'accept', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id', 'content-length']) {
      if (req.headers[k] !== undefined) headers[k] = req.headers[k];
    }
    const up = http.request({ hostname: to.hostname, port: to.port, path: to.pathname, method: req.method, headers }, (r) => {
      res.status(r.statusCode ?? 502);
      for (const [k, v] of Object.entries(r.headers)) if (v !== undefined && k !== 'connection' && k !== 'keep-alive') res.setHeader(k, v);
      if (String(r.headers['content-type'] ?? '').includes('text/event-stream')) res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();
      r.pipe(res);
    });
    up.on('error', () => {
      if (!res.headersSent) res.status(502).json({ error: { code: 'MCP_UNAVAILABLE', message: 'MCP 서버에 연결하지 못했어요' } });
      else res.end();
    });
    res.on('close', () => up.destroy());
    req.pipe(up);
  };
}
