const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'common', 'family-settings.js'), 'utf8');

function createRequest(result, capture) {
  const context = vm.createContext({
    window: {},
    fetch: async (url, options) => {
      if (capture) capture(url, options);
      return { ok: true, json: async () => result };
    }
  });
  vm.runInContext(source, context);
  return context.window.FamilySettings.request;
}

test('family requests send action and LIFF token in a POST body', async () => {
  let request;
  const api = createRequest({ ok: true, data: { invite_code: 'code' } }, (_url, options) => { request = options; });
  const result = await api('https://example.test/gas', 'access-token', 'family_invite_create');
  assert.deepEqual(JSON.parse(request.body), { action: 'family_invite_create', liff_token: 'access-token' });
  assert.equal(request.method, 'POST');
  assert.equal(result.invite_code, 'code');
});

test('family requests surface backend and stale-deployment errors', async () => {
  const outdated = createRequest({ ok: false, error: { message: 'Unknown POST action' } });
  await assert.rejects(outdated('url', 'token', 'children_list'), /再デプロイ/);

  const failure = createRequest({ ok: false, error: { message: 'Request failed', details: 'missing children tab' } });
  await assert.rejects(failure('url', 'token', 'children_list'), /missing children tab/);
});
