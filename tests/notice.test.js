const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

function serverContext() {
  const rows = [
    ['ymd', 'type', 'label', 'url', 'memo'],
    ['2026/11/1', '回覧板', 'November', 'https://example.test/11', ''],
    ['2026/10/2', '配布物', 'October', 'https://example.test/10', ''],
    ['2026-9-3', '回覧板', 'September', 'https://example.test/9', '']
  ];
  const cache = {};
  const context = vm.createContext({
    APP_CONFIG: { spreadsheets: { notice: 'notice' }, sheets: { noticeItems: 'items' } },
    getSheetOrThrow: () => ({ getDataRange: () => ({ getDisplayValues: () => rows }) }),
    buildHeaderIndexMap: (headers) => Object.fromEntries(headers.map((h, i) => [h, i])),
    cacheGetJson: (key) => cache[key],
    cachePutJson: (key, value) => { cache[key] = value; },
    handleMemberCheckCached: ({ userId }) => ({
      isRegistered: userId === 'allowed', status: 'ok', canViewNotice: userId === 'allowed'
    }),
    Utilities: { formatDate: () => '2026-11' },
    normalizeCallbackName: (value) => value || '',
    okResponse: (action, data) => ({ action, data })
  });
  vm.runInContext(read('GAS', 'standalone', 'services', 'notice.gs'), context);
  vm.runInContext(read('GAS', 'standalone', 'router.gs'), context);
  return { context, rows };
}

test('month route and bootstrap return visible months and matching items', () => {
  const { context } = serverContext();
  const route = (userId) => context.routeGet('notice_months', { parameter: { user_id: userId } }).data.months;
  assert.deepEqual(Array.from(route('allowed')), ['2026-11', '2026-10', '2026-09']);
  assert.deepEqual(Array.from(route('other')), ['2026-10']);
  const bootstrap = context.handleNoticeBootstrap({ ym: '2026-09', userId: 'allowed' });
  assert.deepEqual(Array.from(bootstrap.availableMonths), ['2026-11', '2026-10', '2026-09']);
  assert.equal(bootstrap.items[0].label, 'September');
  assert.equal(context.handleGetMonthlyItems({ ym: '2026-09', userId: 'other' }).length, 0);
});

test('missing date column is reported instead of returning no items', () => {
  const { context, rows } = serverContext();
  rows[0][0] = 'incorrect';
  assert.throws(() => context.handleGetArchiveMonths({}), /missing the ymd or date column/);
  assert.throws(() => context.handleGetMonthlyItems({ ym: '2026-11' }), /missing the ymd or date column/);
});

function browserContext(respond) {
  const elements = new Map();
  function element(id) {
    if (elements.has(id)) return elements.get(id);
    const classes = new Set(['hidden']);
    const el = {
      id, value: '', disabled: false, textContent: '', dataset: {}, listeners: {},
      classList: {
        add: (name) => classes.add(name),
        remove: (name) => classes.delete(name),
        toggle: (name, force) => force ? classes.add(name) : classes.delete(name),
        contains: (name) => classes.has(name)
      },
      addEventListener(name, callback) { this.listeners[name] = callback; },
      querySelectorAll: () => [],
      scrollIntoView: () => {}
    };
    Object.defineProperty(el, 'innerHTML', {
      get() { return this.html || ''; },
      set(value) {
        this.html = value;
        if (id === 'archiveMonthSelect') this.value = (value.match(/value="([^"]+)"/) || [])[1] || '';
      }
    });
    elements.set(id, el);
    return el;
  }
  const storage = { getItem: () => null, setItem: () => {} };
  const context = vm.createContext({
    window: { AppConfig: { getRequiredPageConfig: () => ({ gasUrl: 'https://example.test/api', liffId: 'test' }) },
      location: { hostname: 'example.test', protocol: 'https:' } },
    document: { getElementById: element },
    localStorage: storage, sessionStorage: storage,
    liff: { init: async () => {}, isLoggedIn: () => true,
      getProfile: async () => ({ userId: 'allowed', displayName: 'Test' }) },
    AppUi: { setScreenState: ({ loading, notRegistered, suspended, app }, next) => {
      Object.entries({ loading, not_registered: notRegistered, suspended, app })
        .forEach(([name, el]) => el.classList.toggle('hidden', name !== next));
    }, showToast: () => {} },
    MemberCheck: {
      normalizeMemberCheckResponse: (raw) => raw,
      normalizeMemberStatus: (status) => status
    },
    fetch: async (url) => ({ ok: true, json: async () => respond(new URL(url).searchParams) }),
    navigator: { sendBeacon: () => true }, Blob, URL,
    console: { error: () => {}, warn: () => {}, log: () => {} },
    setTimeout: () => 0, clearTimeout: () => {}
  });
  const html = read('notice', 'index.html');
  const script = html.slice(html.lastIndexOf('\t<script>') + '\t<script>'.length, html.lastIndexOf('</script>'))
    .replace(/\n\s*initApp\(\);\s*$/, '');
  vm.runInContext(script, context);
  return { context, elements };
}

test('initialization displays multiple months and loads the selected archive', async () => {
  const member = { isRegistered: true, status: 'ok', canViewNotice: true, fullName: 'Test' };
  const { context, elements } = browserContext((params) => {
    if (params.get('action') === 'notice_bootstrap') {
      return { ok: true, data: { member, items: [], availableMonths: ['2026-11', '2026-10'] } };
    }
    return { ok: true, data: { items: [{ ymd: '2026/10/01', type: '配布物', label: 'October', url: 'https://example.test' }] } };
  });
  await vm.runInContext('initApp()', context);
  const select = elements.get('archiveMonthSelect');
  assert.match(select.innerHTML, /2026-11/);
  assert.match(select.innerHTML, /2026-10/);
  select.value = '2026-10';
  await select.listeners.change({ target: select });
  assert.match(elements.get('archiveList').innerHTML, /October/);
});

test('API failure shows retry screen rather than empty current-month data', async () => {
  let fails = true;
  const { context, elements } = browserContext(() => fails
    ? { ok: false, error: { message: 'Request failed', details: 'backend failure' } }
    : { ok: true, data: { member: { status: 'ok', canViewNotice: true }, items: [], availableMonths: [] } });
  await vm.runInContext('initApp()', context);
  assert.equal(elements.get('errorScreen').classList.contains('hidden'), false);
  assert.equal(elements.get('app').classList.contains('hidden'), true);
  fails = false;
  await elements.get('retryButton').listeners.click();
  assert.equal(elements.get('errorScreen').classList.contains('hidden'), true);
  assert.equal(elements.get('app').classList.contains('hidden'), false);
  assert.equal(elements.get('archiveMonthSelect').disabled, true);
  assert.match(elements.get('archiveList').innerHTML, /閲覧できるバックナンバーはありません/);
});

test('legacy bootstrap fallback obtains the month list and reports archive errors', async () => {
  const { context, elements } = browserContext((params) => {
    switch (params.get('action')) {
      case 'notice_bootstrap':
        return { ok: false, error: { message: 'Unknown GET action' } };
      case 'member_check':
        return { status: 'ok', canViewNotice: true, fullName: 'Test' };
      case 'notice_months':
        return { ok: true, data: { months: ['2001-10'] } };
      default:
        if (params.get('ym') === '2001-10') return { ok: false, error: { message: 'Request failed' } };
        return { ok: true, data: { items: [] } };
    }
  });
  await vm.runInContext('initApp()', context);
  assert.match(elements.get('archiveMonthSelect').innerHTML, /2001-10/);
  await elements.get('tabBtnArchive').listeners.click();
  assert.match(elements.get('archiveList').innerHTML, /データの取得に失敗しました/);
});
