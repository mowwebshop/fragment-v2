const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { convertMany, DEFAULT_FRAGMENT } = require('./converter');

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.text({ type: 'text/plain', limit: '1mb' }));

const PORT = process.env.PORT || 3000;

// ---------------------------------------------------------------------
// Persistent storage for saved configs (survives restarts only if
// DATA_DIR points at a Railway Volume — see README notes)
// ---------------------------------------------------------------------
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const STORE_FILE = path.join(DATA_DIR, 'store.json');

function loadStore() {
  try {
    return JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function saveStore(store) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2));
}

const SLUG_RE = /^[a-zA-Z0-9_-]{3,64}$/;

// Simple HTML form for manual/browser use
app.get('/', (req, res) => {
  res.type('html').send(`<!doctype html>
<html>
<head><meta charset="utf-8"><title>Config Fragment Injector</title></head>
<body style="font-family: sans-serif; max-width: 700px; margin: 40px auto;">
  <h2>VLESS/Trojan Fragment Injector</h2>

  <textarea id="input" rows="10" style="width:100%" placeholder="one config per line"></textarea><br><br>
  <button onclick="convert()">Convert</button>

  <h3>Output</h3>
  <textarea id="output" rows="10" style="width:100%" readonly></textarea><br><br>
  <button onclick="copyOutput()">Copy</button>

  <div style="margin-top:20px;">
    <label>Slug (optional — reuse the same slug to overwrite/rewrite the same URL):</label><br>
    <input id="slug" type="text" placeholder="e.g. my-configs" style="width:100%; box-sizing:border-box;"><br><br>
    <button onclick="saveOutput()">Save to URL</button>
  </div>

  <div id="saved-url" style="margin-top:15px; display:none;">
    <b>Saved URL:</b>
    <input id="saved-url-input" type="text" readonly style="width:70%;">
    <button onclick="copySavedUrl()">Copy link</button>
    <div style="color:#666; font-size:0.9em; margin-top:5px;">Reuse the slug above and click "Save to URL" again to rewrite this same link with new content.</div>
  </div>

  <script>
    async function convert() {
      const input = document.getElementById('input').value;
      const res = await fetch('/convert', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: input
      });
      const data = await res.text();
      document.getElementById('output').value = data;
    }

    function copyOutput() {
      const el = document.getElementById('output');
      el.select();
      navigator.clipboard.writeText(el.value);
    }

    async function saveOutput() {
      const content = document.getElementById('output').value;
      const slug = document.getElementById('slug').value.trim();
      if (!content.trim()) { alert('Convert something first.'); return; }

      const res = await fetch('/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content, slug: slug || undefined })
      });
      const data = await res.json();
      if (!res.ok) { alert(data.error || 'Save failed'); return; }

      document.getElementById('slug').value = data.slug;
      document.getElementById('saved-url-input').value = data.url;
      document.getElementById('saved-url').style.display = 'block';
    }

    function copySavedUrl() {
      const el = document.getElementById('saved-url-input');
      el.select();
      navigator.clipboard.writeText(el.value);
    }
  </script>
</body>
</html>`);
});

// POST /convert
// Accepts either:
//   - text/plain body: raw links, one per line
//   - application/json body: { "links": ["...", "..."], "fragment": {...} (optional) }
// Returns: text/plain, converted links one per line
app.post('/convert', (req, res) => {
  let links = [];
  let fragment = DEFAULT_FRAGMENT;

  if (req.is('application/json')) {
    const body = req.body || {};
    if (!Array.isArray(body.links)) {
      return res.status(400).json({ error: 'Expected JSON body: { "links": ["..."] }' });
    }
    links = body.links;
    if (body.fragment) fragment = body.fragment;
  } else {
    const raw = typeof req.body === 'string' ? req.body : '';
    links = raw.split('\n');
  }

  if (links.length === 0) {
    return res.status(400).send('No links provided');
  }

  const result = convertMany(links, fragment);

  if (req.is('application/json')) {
    return res.json({ links: result });
  }
  res.type('text/plain').send(result.join('\n'));
});

// POST /save
// Body (JSON): { content: "line1\nline2...", slug?: "my-configs" }
// If slug is omitted, a new random slug is generated.
// If slug is provided and already exists, its content is overwritten
// (rewritten) — the URL /raw/<slug> stays the same.
app.post('/save', (req, res) => {
  const body = req.is('application/json') ? req.body || {} : {};
  const content = typeof body.content === 'string' ? body.content : '';
  let slug = typeof body.slug === 'string' && body.slug.trim() ? body.slug.trim() : null;

  if (!content.trim()) {
    return res.status(400).json({ error: 'content is required' });
  }
  if (slug && !SLUG_RE.test(slug)) {
    return res.status(400).json({ error: 'slug must be 3-64 chars: letters, numbers, - or _' });
  }
  if (!slug) {
    slug = crypto.randomBytes(4).toString('hex');
  }

  const store = loadStore();
  store[slug] = { content, updatedAt: new Date().toISOString() };
  saveStore(store);

  const rawUrl = `${req.protocol}://${req.get('host')}/raw/${slug}`;
  res.json({ slug, url: rawUrl });
});

// GET /raw/:slug -> plain text content, subscribable in a VPN client
app.get('/raw/:slug', (req, res) => {
  const store = loadStore();
  const entry = store[req.params.slug];
  if (!entry) return res.status(404).send('Not found');
  res.type('text/plain').send(entry.content);
});

app.get('/health', (req, res) => res.json({ ok: true }));

app.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
});
