import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createProject } from './bambu.mjs';
import { exportSelectedPart, selectionFrom } from './onshape.mjs';

const port = Number(process.env.ONSHAPE_BAMBU_PORT || 43761);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid loopback port.');
const origin = 'http://localhost:' + port;
const loopbackHosts = new Set([
  'localhost:' + port, '127.0.0.1:' + port, '[::1]:' + port,
]);
const state = process.env.ONSHAPE_BAMBU_STATE ||
  join(homedir(), 'Library/Application Support/Onshape Bambu Preview');
const tokenPath = join(state, 'menu-token');
await mkdir(state, { recursive: true, mode: 0o700 });
try {
  await writeFile(tokenPath, randomBytes(32).toString('hex') + '\n', { flag: 'wx', mode: 0o600 });
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
}
const token = (await readFile(tokenPath, 'utf8')).trim();
if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid Onshape menu token.');

function menuURL(mode) {
  return `${origin}/launch/${token}?mode=${mode}&doc={$documentId}&context={$workspaceOrVersion}&workspace={$workspaceOrVersionId}&element={$elementId}&part={$partId}&configuration={$configuration}` +
    (mode === 'instance' ? '&tab={$tabElementId}&path={$occurrencePath}' : '');
}

if (process.argv.includes('--menu-urls')) {
  console.log('Part Studio menu URL\n' + menuURL('part') + '\n\nAssembly instance menu URL\n' + menuURL('instance'));
} else {
  start();
}

function start() {
  const jobs = new Map();
  let active = Promise.resolve();
  function authorized(candidate) {
    return /^[a-f0-9]{64}$/.test(candidate) && timingSafeEqual(Buffer.from(candidate), Buffer.from(token));
  }

  function handleRequest(request, response) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');

    if (!loopbackHosts.has(request.headers.host) || request.method !== 'GET' ||
        !request.url?.startsWith('/') || request.url.startsWith('//')) {
      send(response, 404, 'Unknown request.');
      return;
    }
    const url = new URL(request.url, origin);
    if (url.pathname === '/health' && !url.search) {
      response.writeHead(204).end();
      return;
    }
    const launch = url.pathname.match(/^\/launch\/([a-f0-9]+)$/);
    if (launch && authorized(launch[1])) {
      const mode = request.headers['sec-fetch-mode'];
      const purpose = request.headers['sec-purpose'] ?? request.headers.purpose ?? '';
      if (mode && mode !== 'navigate' || purpose.toLowerCase().includes('prefetch')) {
        send(response, 403, 'Open this action from the Onshape right-click menu.');
        return;
      }

      let selection;
      try {
        selection = selectionFrom(url.searchParams);
      } catch (error) {
        send(response, 400, error.message);
        return;
      }
      const pending = [...jobs.values()].filter((job) => job.status === 'running').length;
      if (pending >= 8) {
        send(response, 429, 'Eight jobs are already queued. Wait for one to finish, then try again.');
        return;
      }
      for (const [id, job] of jobs) {
        if (jobs.size < 32) break;
        if (job.status !== 'running') jobs.delete(id);
      }

      const jobId = randomBytes(20).toString('hex');
      const job = { status: 'running' };
      jobs.set(jobId, job);
      active = active.then(async () => {
        try {
          const { buffer, part } = await exportSelectedPart(selection);
          const open = !process.argv.includes('--no-open');
          job.file = await createProject(buffer, part, { open });
          job.status = open ? 'opened' : 'saved';
        } catch (error) {
          job.status = error.previewFile ? 'saved-unconfirmed' : 'failed';
          job.file = error.previewFile;
          job.error = Number.isInteger(error.status)
            ? `Onshape could not export the part (HTTP ${error.status}). Check the selection and export permission.`
            : error.message;
        }
      });
      response.writeHead(303, { Location: '/jobs/' + jobId }).end();
      return;
    }
    const status = url.pathname.match(/^\/jobs\/([a-f0-9]{40})$/);
    const job = status && jobs.get(status[1]);
    if (job) {
      if (job.status === 'running') {
        send(response, 200, 'Creating a new one-plate Bambu Studio project…', { refresh: true });
      } else if (job.status === 'failed') {
        send(response, 422, job.error);
      } else if (job.status === 'saved-unconfirmed') {
        send(response, 200, job.error, { file: job.file });
      } else {
        const message = job.status === 'opened'
          ? 'Created the one-plate file and verified Bambu Studio opened it.'
          : 'Created the one-plate file.';
        send(response, 200, message, { file: job.file });
      }
      return;
    }
    send(response, 404, 'Open this helper from the Onshape right-click menu.');
  }

  createServer(handleRequest).listen(port, '127.0.0.1', () => {
    console.log('Onshape Bambu Preview is listening on ' + origin);
  });
  const ipv6 = createServer(handleRequest);
  ipv6.on('error', (error) => {
    if (!['EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes(error.code)) throw error;
  });
  ipv6.listen(port, '::1');
}

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

function send(response, status, message, { refresh = false, file } = {}) {
  response.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  });
  response.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">` +
    (refresh ? '<meta http-equiv="refresh" content="1">' : '') +
    `<title>Onshape Bambu Preview</title><h1>Onshape Bambu Preview</h1><p>${escapeHTML(message)}</p>` +
    (file ? `<p><code>${escapeHTML(file)}</code></p>` : '') + '</html>');
}
