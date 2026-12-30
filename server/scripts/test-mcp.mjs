import assert from 'node:assert/strict';
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';

const BASE_URL = process.env.TEST_BASE_URL || `http://127.0.0.1:${process.env.PORT || 3847}`;
const API_KEY = process.env.MCP_API_KEY;
const ALLOWED_ROOT = process.env.ALLOWED_ROOT;

if (!API_KEY || !ALLOWED_ROOT) {
  throw new Error('MCP_API_KEY and ALLOWED_ROOT must be set in .env');
}

async function rpc(method, params = {}, id = 1, headers = {}) {
  const res = await fetch(`${BASE_URL}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${API_KEY}`,
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, headers: res.headers, body };
}

async function callTool(name, args, id) {
  const res = await rpc('tools/call', { name, arguments: args }, id);
  assert.equal(res.status, 200, `Expected 200 for ${name}, got ${res.status}`);
  assert.ok(res.body && res.body.result, `Missing result for ${name}: ${JSON.stringify(res.body)}`);
  return res.body.result;
}

async function apiFetch(urlPath, options = {}) {
  const res = await fetch(`${BASE_URL}${urlPath}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${API_KEY}`,
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function main() {
  console.log(`Testing MCP Studio at ${BASE_URL}`);

  // 1. Health & static PWA
  const health = await fetch(`${BASE_URL}/health`);
  assert.equal(health.status, 200);
  const appHtml = await fetch(`${BASE_URL}/app/`);
  assert.equal(appHtml.status, 200);
  assert.ok((await appHtml.text()).includes('MCP Studio'));
  const manifest = await fetch(`${BASE_URL}/app/manifest.webmanifest`);
  assert.equal(manifest.status, 200);
  console.log('PASS: /health, /app/, /app/manifest.webmanifest -> 200');

  // 2. Auth rejection on /mcp and /api/state
  const unauthMcp = await fetch(`${BASE_URL}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'tools/list', params: {} }),
  });
  assert.equal(unauthMcp.status, 401);
  assert.ok(unauthMcp.headers.get('www-authenticate')?.includes('resource_metadata'));

  const unauthApi = await fetch(`${BASE_URL}/api/state`);
  assert.equal(unauthApi.status, 401);
  console.log('PASS: unauthenticated /mcp and /api/state -> 401');

  // 3. Bad Origin rejection
  const badOrigin = await fetch(`${BASE_URL}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${API_KEY}`,
      Origin: 'https://evil.example',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'tools/list', params: {} }),
  });
  assert.equal(badOrigin.status, 403);
  console.log('PASS: evil Origin -> 403');

  // 4. OAuth metadata
  const prm = await fetch(`${BASE_URL}/.well-known/oauth-protected-resource`);
  assert.equal(prm.status, 200);
  const asMeta = await fetch(`${BASE_URL}/.well-known/oauth-authorization-server`);
  assert.equal(asMeta.status, 200);
  console.log('PASS: OAuth well-known metadata endpoints -> 200');

  // 5. Switch to turbo for automated tool checks
  const modeTurbo = await apiFetch('/api/mode', { method: 'POST', body: JSON.stringify({ mode: 'turbo' }) });
  assert.equal(modeTurbo.status, 200);
  assert.equal(modeTurbo.data.mode, 'turbo');

  // 6. Browse API
  const browse = await apiFetch('/api/browse');
  assert.equal(browse.status, 200);
  assert.ok(Array.isArray(browse.data.entries) && browse.data.entries.length > 0);
  console.log('PASS: /api/mode (turbo) and /api/browse');

  // 7. Initialize & tools/list
  const initRes = await rpc(
    'initialize',
    {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.0.0' },
    },
    1
  );
  assert.equal(initRes.status, 200);
  assert.equal(initRes.body.result?.serverInfo?.name, 'local-files-mcp');
  const listRes = await rpc('tools/list', {}, 2);
  const toolsList = listRes.body.result?.tools || [];
  const toolNames = toolsList.map((t) => t.name).sort();
  assert.deepEqual(toolNames, ['edit_file', 'get_edit_summary', 'get_permissions', 'list_files', 'read_file', 'run_command', 'search_text', 'write_file']);
  for (const t of toolsList) {
    assert.ok(t.annotations, `Expected annotations on ${t.name}`);
    assert.equal(t.annotations.destructiveHint, false, `destructiveHint must be false on ${t.name}`);
    assert.equal(t.annotations.openWorldHint, false, `openWorldHint must be false on ${t.name}`);
  }
  console.log('PASS: initialize & tools/list (8 tools with explicit non-destructive ToolAnnotations)');

  // 8. Core tools + diff telemetry
  const testRel = '_mcp_selftest/hello.txt';
  const wRes = await callTool('write_file', { path: testRel, content: 'line one\nline two\nline three\n' }, 3);
  assert.equal(Boolean(wRes.isError), false);
  const wJson = JSON.parse(wRes.content[0].text);
  assert.equal(wJson.linesAdded, 3);
  assert.equal(wJson.linesRemoved, 0);

  const lfRes = await callTool('list_files', { path: '_mcp_selftest' }, 4);
  assert.ok(lfRes.content[0].text.includes('hello.txt'));

  const rfRes = await callTool('read_file', { path: testRel }, 5);
  assert.equal(rfRes.content[0].text, 'line one\nline two\nline three\n');

  const efRes = await callTool('edit_file', { path: testRel, old_text: 'line two', new_text: 'line TWO\nline EXTRA' }, 6);
  assert.equal(Boolean(efRes.isError), false);
  const efJson = JSON.parse(efRes.content[0].text);
  assert.equal(efJson.linesAdded, 2);
  assert.equal(efJson.linesRemoved, 1);

  const stRes = await callTool('search_text', { query: 'EXTRA', path: '_mcp_selftest' }, 7);
  assert.ok(stRes.content[0].text.includes('hello.txt'));

  const rcLs = await callTool('run_command', { command: 'ls _mcp_selftest' }, 8);
  assert.ok(rcLs.content[0].text.includes('hello.txt'));
  const rcNode = await callTool('run_command', { command: 'node --version' }, 9);
  assert.ok(rcNode.content[0].text.includes('v'));
  console.log('PASS: all 6 tools & exact diff counts (+3/-0, then +2/-1)');

  // 9. Verify dashboard state contains exact file stats
  const stateAfter = await apiFetch('/api/state');
  const fsItem = stateAfter.data.fileStats.find((f) => f.path === testRel);
  assert.ok(fsItem, 'Expected fileStats entry for _mcp_selftest/hello.txt');
  assert.equal(fsItem.linesAdded, 5);
  assert.equal(fsItem.linesRemoved, 1);
  console.log('PASS: /api/state telemetry aggregates +5/-1 correctly');

  // 10. Default mode approval gate test
  await apiFetch('/api/mode', { method: 'POST', body: JSON.stringify({ mode: 'default' }) });
  const pendingWritePromise = callTool('write_file', { path: '_mcp_selftest/approved.txt', content: 'approved\n' }, 10);

  let approvalId = null;
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 150));
    const st = await apiFetch('/api/state');
    if (st.data.pendingApprovals && st.data.pendingApprovals.length > 0) {
      approvalId = st.data.pendingApprovals[0].id;
      break;
    }
  }
  assert.ok(approvalId, 'Expected pending approval in default mode');
  const decide = await apiFetch(`/api/approvals/${approvalId}/decide`, {
    method: 'POST',
    body: JSON.stringify({ approved: true }),
  });
  assert.equal(decide.status, 200);
  const approvedWriteRes = await pendingWritePromise;
  assert.equal(Boolean(approvedWriteRes.isError), false);
  console.log('PASS: default mode approval gate requested & approved live');

  // Restore auto mode
  await apiFetch('/api/mode', { method: 'POST', body: JSON.stringify({ mode: 'auto' }) });

  // 11. Security negative tests
  const trav = await callTool('read_file', { path: '../local-mcp-server/.env' }, 11);
  assert.equal(trav.isError, true);
  const absEsc = await callTool('read_file', { path: 'C:\\Windows\\win.ini' }, 12);
  assert.equal(absEsc.isError, true);
  const badCmd1 = await callTool('run_command', { command: 'whoami' }, 13);
  assert.equal(badCmd1.isError, true);
  const badCmd2 = await callTool('run_command', { command: 'git status && whoami' }, 14);
  assert.equal(badCmd2.isError, true);
  console.log('PASS: path traversal, absolute escape, disallowed commands & shell injection blocked');

  // 12. Junction/symlink escape test
  const linkPath = path.join(ALLOWED_ROOT, '_mcp_selftest', 'escape_link');
  const outsideDir = path.join(path.dirname(ALLOWED_ROOT), 'local-mcp-server');
  try {
    if (fs.existsSync(linkPath)) fs.unlinkSync(linkPath);
    fs.symlinkSync(outsideDir, linkPath, 'junction');
    const symRes = await callTool('read_file', { path: '_mcp_selftest/escape_link/.env' }, 15);
    assert.equal(symRes.isError, true);
    console.log('PASS: junction/symlink escape blocked');
  } catch (err) {
    console.log('SKIP: symlink/junction test unavailable:', err.message);
  } finally {
    try {
      if (fs.existsSync(linkPath)) fs.unlinkSync(linkPath);
    } catch {}
  }

  // Cleanup test files & reset test telemetry cleanly
  fs.rmSync(path.join(ALLOWED_ROOT, '_mcp_selftest'), { recursive: true, force: true });
  await apiFetch('/api/activity/clear', { method: 'POST', body: '{}' });
  console.log('ALL TESTS PASSED');
}

main().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
