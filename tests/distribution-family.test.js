const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const memberHeaders = [
  'created_at', 'line_id', 'line_name', 'name_2nd', 'name_1st', 'kana_2nd', 'kana_1st',
  'group', 'address', 'is_digital', 'can_view_notice', 'updated_at', 'role', 'alert', 'other', 'family_id', 'status'
];
const childHeaders = ['child_id', 'family_id', 'group', 'name', 'birth_date', 'updated_by', 'updated_at'];
const historyHeaders = [
  'target_month', 'confirmed_at', 'total_reduction',
  ...Array.from({ length: 15 }, (_, index) => `group_${index + 1}`), 'note'
];

function createEnvironment(users = []) {
  class Sheet {
    constructor(headers, rows = []) {
      this.rows = [headers, ...rows.map(user => headers.map(header => user[header] || ''))];
    }
    getLastRow() { return this.rows.length; }
    getDataRange() { return this.getRange(1, 1, this.rows.length, this.rows[0].length); }
    getRange(firstRow, firstCol, height = 1, width = 1) {
      const sheet = this;
      return {
        getValues() {
          return Array.from({ length: height }, (_, row) =>
            Array.from({ length: width }, (_, col) => sheet.rows[firstRow - 1 + row]?.[firstCol - 1 + col] ?? '')
          );
        },
        getDisplayValues() {
          return this.getValues().map(row => row.map(value => value instanceof Date ? value.toISOString() : String(value)));
        },
        setValues(values) {
          values.forEach((row, rowIndex) => {
            while (!sheet.rows[firstRow - 1 + rowIndex]) sheet.rows.push([]);
            row.forEach((value, colIndex) => { sheet.rows[firstRow - 1 + rowIndex][firstCol - 1 + colIndex] = value; });
          });
        },
        setValue(value) { this.setValues([[value]]); },
        setNumberFormat() { return this; }
      };
    }
    appendRow(values) { this.rows.push(values); }
    deleteRow(rowIndex) { this.rows.splice(rowIndex - 1, 1); }
  }

  const sheets = {
    users: new Sheet(memberHeaders, users),
    children: new Sheet(childHeaders),
    distribution_history: new Sheet(historyHeaders)
  };
  const cache = new Map();
  let uuid = 0;
  const context = vm.createContext({
    APP_CONFIG: {
      spreadsheets: { member: 'member' },
      sheets: { memberMain: 'users', children: 'children', distributionHistory: 'distribution_history' },
      get: (_key, fallback) => fallback
    },
    getSheetOrThrow(_id, name) {
      if (!sheets[name]) throw new Error(`Sheet not found: ${name}`);
      return sheets[name];
    },
    getSheetOrThrowExact(_id, name) {
      if (!sheets[name]) throw new Error(`Exact sheet not found: ${name}`);
      return sheets[name];
    },
    getOrCreateSheet(_id, name) {
      if (!sheets[name]) throw new Error(`Sheet not found: ${name}`);
      return sheets[name];
    },
    buildHeaderIndexMap(headers) {
      return Object.fromEntries(headers.map((header, index) => [String(header).trim().toLowerCase(), index]));
    },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    CacheService: {
      getScriptCache: () => ({
        put: (key, value) => cache.set(key, value),
        get: key => cache.get(key),
        remove: key => cache.delete(key)
      })
    },
    SpreadsheetApp: { flush() {} },
    Utilities: {
      getUuid: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, '0')}`,
      formatDate(_date, _zone, format) {
        if (format === 'yyyy-MM-dd') return '2026-12-26';
        if (format === 'yyyy-MM') return '2026-12';
        return '2026-12-26 12:00:00';
      }
    },
    normalizeCallbackName: () => '',
    verifyLineAccessToken_: token => ({ leader_token: 'leader', master_token: 'master', member_token: 'member' }[token] || ''),
    okResponse: (action, data) => ({ ok: true, action, data }),
    errorResponse: (action, message) => ({ ok: false, action, error: { message } }),
    jsonResponse: value => value
  });
  for (const file of ['member.gs', 'distribution.gs', 'safety_check.gs']) {
    vm.runInContext(read('GAS', 'standalone', 'services', file), context);
  }
  vm.runInContext(read('GAS', 'standalone', 'router.gs'), context);
  return { context, sheets, cache };
}

function user(id, group, lastName, digital, extra = {}) {
  return {
    line_id: id, group, name_2nd: lastName, name_1st: id, kana_2nd: lastName,
    is_digital: digital, ...extra
  };
}

test('distribution permissions, household reduction rules and account counts are enforced', () => {
  const { context } = createEnvironment([
    user('leader', '1', '青木', '1', { family_id: 'family-a', role: '班長' }),
    user('partner', '1', '青木', '2', { family_id: 'family-a' }),
    user('one', '1', '伊藤', '1'),
    user('two', '1', '伊藤', '1'),
    user('master', '2', '管理', '2', { role: 'マスター' }),
    user('outsider', '2', '遠藤', '1')
  ]);

  const result = context.listDistribution_('leader', {});
  assert.equal(result.role, 'leader');
  assert.equal(result.total_reduction, 1);
  assert.equal(result.households.find(item => item.name.includes('青木')).needs_review, true);
  assert.equal(result.households.find(item => item.name.includes('伊藤')).member_count, 2);
  assert.ok(result.households.every(item => item.group === '1'));
  assert.throws(() => context.listDistribution_('leader', { group: '2' }), /他班/);
  assert.throws(() => context.listDistribution_('outsider', {}), /権限/);
  assert.equal(context.listDistribution_('master', {}).role, 'master');
});

test('monthly confirmation is master-only, validates rows and is idempotent', () => {
  const { context, sheets } = createEnvironment([
    user('master', '1', '管理', '2', { role: 'マスター' }),
    user('leader', '1', '班長', '2', { role: '班長' }),
    user('mobile', '1', '山田', '1')
  ]);
  const first = context.confirmDistributionForUser_('master', { target_month: '2026-12', note: '確認' });
  const again = context.confirmDistributionForUser_('master', { target_month: '2026-12' });
  assert.equal(first.total_reduction, 1);
  assert.equal(first.group_1, 1);
  assert.equal(again.already_confirmed, true);
  assert.equal(sheets.distribution_history.rows.length, 2);
  assert.throws(() => context.confirmDistributionForUser_('leader', { target_month: '2026-12' }), /マスター/);
  assert.throws(() => context.confirmDistributionForUser_('master', { target_month: '2026-13' }), /YYYY-MM/);

  sheets.users.rows[2][memberHeaders.indexOf('group')] = '';
  assert.throws(() => context.confirmDistributionForUser_('master', { target_month: '2027-01' }), /不正な班/);
});

test('family invitation is one-time and child records are limited to the linked family', () => {
  const { context, sheets } = createEnvironment([
    user('parent-a', '1', '山田', '1', { family_id: 'family-a' }),
    user('parent-b', '1', '山田', '2', { family_id: 'family-b' }),
    user('outsider', '2', '山田', '1')
  ]);
  sheets.children.appendRow(['child-1', 'family-a', '1', '子', '2020-04-02', 'parent-a', '']);

  const code = context.createFamilyInvite_('parent-b').invite_code;
  assert.throws(() => context.linkFamily_('outsider', code), /一致/);
  const family = context.linkFamily_('parent-a', code);
  assert.equal(family.preference_mismatch, true);
  assert.equal(context.listChildren_('parent-b').children[0].name, '子');
  assert.throws(() => context.linkFamily_('parent-a', code), /expired or invalid/);
  assert.throws(() => context.deleteChild_('outsider', 'child-1'), /見つかりません/);

  context.saveChild_('parent-b', { child_id: 'child-1', name: '子供', birth_date: '2020-04-01' });
  assert.equal(context.listChildren_('parent-a').children[0].name, '子供');
  context.deleteChild_('parent-a', 'child-1');
  assert.equal(context.listChildren_('parent-b').children.length, 0);
});

test('child date validation and Japanese school-year boundaries are correct', () => {
  const { context } = createEnvironment();
  assert.equal(context.childGrade_('2019-04-01', '2025-04-01'), '小1');
  assert.equal(context.childGrade_('2019-04-02', '2025-04-01'), '未就学');
  assert.equal(context.childGrade_('2012-04-02', '2025-04-01'), '中1');
  assert.equal(context.childGrade_('2019-04-01', '2025-03-31'), '未就学');
  assert.throws(() => context.saveChild_('unused', { name: '子', birth_date: '2025-02-29' }), /正しく/);
  assert.throws(() => context.saveChild_('unused', { name: '子', birth_date: '2027-01-01' }), /未来/);
});

test('verified token identity overrides submitted IDs and legacy profile GET is disabled', () => {
  const { context, sheets } = createEnvironment([
    user('member', '1', '本人', '1', { role: '班長, マスター' }),
    user('other', '2', '別人', '2')
  ]);
  const response = context.routePost('member_profile_upsert', {}, {
    liff_token: 'member_token',
    line_id: 'other',
    name_1st: '更新後',
    role: '公民館',
    family_id: 'forged',
    can_view_notice: '1'
  });
  assert.equal(response.status, 'success');
  assert.equal(sheets.users.rows[1][memberHeaders.indexOf('name_1st')], '更新後');
  assert.equal(sheets.users.rows[2][memberHeaders.indexOf('name_1st')], 'other');
  assert.equal(sheets.users.rows[1][memberHeaders.indexOf('role')], '班長, マスター, 公民館');
  assert.equal(sheets.users.rows[1][memberHeaders.indexOf('family_id')], '');
  assert.equal(sheets.users.rows[1][memberHeaders.indexOf('can_view_notice')], '');
  assert.throws(() => context.handleMemberProfileUpsert({ role: 'マスター' }, 'other'), /Invalid category/);
  assert.equal(context.routePost('family_get', {}, { liff_token: 'bad', line_id: 'master' }).ok, false);
  assert.equal(context.routeGet('member_profile_get', { parameter: { line_id: 'member' } }).ok, false);
});

test('member LIFF token validation checks its issuing channel and profile identity', () => {
  let clientId = '12345';
  const context = vm.createContext({
    APP_CONFIG: { getRequired: () => '12345' },
    UrlFetchApp: {
      fetch(url) {
        const result = url.includes('/verify?')
          ? { client_id: clientId, expires_in: 60 }
          : { userId: `U${'a'.repeat(32)}` };
        return { getResponseCode: () => 200, getContentText: () => JSON.stringify(result) };
      }
    }
  });
  vm.runInContext(read('GAS', 'standalone', 'auth.gs'), context);
  assert.equal(context.verifyLineAccessToken_('token', 'MEMBER_LINE_LOGIN_CHANNEL_ID'), `U${'a'.repeat(32)}`);
  clientId = 'different-channel';
  assert.equal(context.verifyLineAccessToken_('token', 'MEMBER_LINE_LOGIN_CHANNEL_ID'), '');
  assert.equal(context.verifyLineAccessToken_('', 'MEMBER_LINE_LOGIN_CHANNEL_ID'), '');
});

test('safety-check registration cannot overwrite existing member group and name', () => {
  const { context, sheets } = createEnvironment([
    user('member', '1', '本人', '1')
  ]);
  const result = context.handleSafetyCheckRegister({ line_id: 'member', name: '偽名', group: '2' });
  assert.equal(result.status, 'error');
  assert.match(result.message, /本人の登録画面/);
  assert.equal(sheets.users.rows[1][memberHeaders.indexOf('group')], '1');
  assert.equal(context.handleSafetyCheckRegister({ line_id: 'new', name: '新規', group: '16' }).status, 'error');
});

test('digital preference 3 is eligible for LINE distribution notices', () => {
  const { context } = createEnvironment([
    user('digital', '1', '山田', '1'),
    user('paper-and-digital', '1', '佐藤', '3'),
    user('paper', '1', '田中', '2')
  ]);
  vm.runInContext(read('GAS', 'standalone', 'services', 'line-push.gs'), context);
  assert.equal(context.isDigitalAllowed('3'), true);
  assert.equal(context.isDigitalAllowed('2'), false);
});
