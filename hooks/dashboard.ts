import { join } from 'node:path'
import { legend, markOf, STATUSES } from './todo'
import { createTask, editTask, TaskError, type Operation, type Task } from './worklist'

const options = STATUSES.map(status => `<option value="${status}">${legend(status)}</option>`).join('')
const markers = JSON.stringify(Object.fromEntries(STATUSES.map(status => [status, markOf(status)])))
const page = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Notes-keeping</title>
  <link rel="stylesheet" href="/dashboard.css">
  <script type="module" src="/dashboard.js"></script>
</head>
<body>
  <header class="masthead">
    <div class="wrap">
      <a href="/" class="brand">Notes-keeping</a>
      <span>Local worklist</span>
    </div>
  </header>
  <main class="wrap">
    <div class="heading">
      <h1>Tasks</h1>
      <button type="button" id="new-task">New task</button>
    </div>
    <p id="notice" role="status"></p>
    <div class="workspace">
      <section class="list" aria-label="Tasks">
        <div class="columns" aria-hidden="true">
          <span>Task</span><span class="destination-heading">Destination</span><span>Date</span><span>Notion</span>
        </div>
        <ul id="tasks" data-markers='${markers}'></ul>
      </section>
      <section class="editor" id="editor" aria-labelledby="editor-title" hidden>
        <h2 id="editor-title" tabindex="-1">New task</h2>
        <form id="task-form">
          <label>Title<input name="title" required maxlength="1000"></label>
          <label>Destination
            <select name="destination"><option value="private">Private</option><option value="team">Team</option></select>
          </label>
          <label>Status<select name="status">${options}</select></label>
          <label>Date<input type="date" name="date" min="0001-01-01" max="9999-12-31"></label>
          <p id="form-error" role="alert"></p>
          <div class="actions"><button type="button" id="cancel">Cancel</button><button type="submit">Save task</button></div>
        </form>
      </section>
    </div>
  </main>
</body>
</html>`

const MAX_BODY = 8192

async function readJSON(request: Request): Promise<unknown> {
  if (request.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
    throw new TaskError('Expected application/json.', 415)
  }
  try { return await request.json() } catch { throw new TaskError('Invalid JSON.') }
}

export function serveDashboard(port: number, execute: (operation: Operation) => Task | Task[]) {
  const hostname = '127.0.0.1'
  const headers = {
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  }
  return Bun.serve({
    hostname, port, maxRequestBodySize: MAX_BODY,
    async fetch(request, server) {
      const host = `${hostname}:${server.port}`
      if (request.headers.get('Host') !== host) return new Response('Forbidden', { status: 403, headers })
      const path = new URL(request.url).pathname
      const origin = request.headers.get('Origin')
      const expectedOrigin = `http://${host}`
      if ((origin !== null && origin !== expectedOrigin) ||
          (request.method !== 'GET' && origin !== expectedOrigin)) {
        return new Response('Forbidden', { status: 403, headers })
      }
      try {
        if (request.method === 'GET') {
          if (path === '/') return new Response(page, { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } })
          if (path === '/dashboard.css' || path === '/dashboard.js') {
            return new Response(Bun.file(join(import.meta.dir, path.slice(1))), {
              headers: { ...headers, 'Content-Type': path.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8' },
            })
          }
          if (path === '/api/tasks') return Response.json(execute({ kind: 'list' }), { headers })
        }
        if (request.method === 'POST' && path === '/api/tasks') {
          return Response.json(execute(createTask(await readJSON(request))), { status: 201, headers })
        }
        const item = /^\/api\/tasks\/([a-z0-9]+)$/.exec(path)
        if (request.method === 'PATCH' && item !== null) {
          return Response.json(execute(editTask(item[1]!, await readJSON(request))), { headers })
        }
        return new Response('Not found', { status: 404, headers })
      } catch (error) {
        if (error instanceof TaskError) return Response.json({ error: error.message }, { status: error.status, headers })
        console.error(error)
        return Response.json({ error: 'Could not read or save tasks.' }, { status: 500, headers })
      }
    },
  })
}
