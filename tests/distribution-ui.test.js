const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function createPage() {
  const elements = new Map();
  function element(id = '') {
    if (id && elements.has(id)) return elements.get(id);
    const node = {
      id, value: '', hidden: false, disabled: false, inert: false,
      className: '', textContent: '', children: [], attributes: {},
      appendChild(child) { this.children.push(child); },
      append(...children) { this.children.push(...children); },
      replaceChildren() { this.children = []; },
      addEventListener() {},
      setAttribute(name, value) { this.attributes[name] = value; }
    };
    if (id) elements.set(id, node);
    return node;
  }
  let respond;
  const context = vm.createContext({
    AppConfig: { getRequiredPageConfig: () => ({ gasUrl: 'test', liffId: 'test' }) },
    document: { getElementById: element, createElement: () => element() },
    location: { protocol: 'https:', hostname: 'example.test' },
    FamilySettings: { request: () => new Promise((resolve, reject) => { respond = { resolve, reject }; }) },
    liff: { getAccessToken: () => 'token' },
    window: {}
  });
  const html = fs.readFileSync(path.join(__dirname, '..', 'distribution', 'index.html'), 'utf8');
  const script = html.slice(html.lastIndexOf('  <script>') + '  <script>'.length, html.lastIndexOf('</script>'))
    .replace(/\s*init\(\);\s*$/, '');
  vm.runInContext(script, context);
  return { context, elements, response: () => respond };
}

test('one loading overlay covers the screen during requests and clears on success or error', async () => {
  const page = createPage();
  const load = () => vm.runInContext('load()', page.context);
  const first = load();
  assert.equal(page.elements.get('loading').hidden, false);
  assert.equal(page.elements.get('status').textContent, '');
  assert.equal(page.elements.get('screen').inert, true);
  assert.equal(page.elements.get('screen').attributes['aria-busy'], 'true');
  page.response().resolve({ role: 'master', households: [], total_reduction: 0 });
  await first;
  assert.equal(page.elements.get('loading').hidden, true);
  assert.equal(page.elements.get('screen').inert, false);
  assert.equal(page.elements.get('screen').attributes['aria-busy'], 'false');
  assert.equal(page.elements.get('content').hidden, false);
  const second = load();
  assert.equal(page.elements.get('status').textContent, '');
  page.response().reject(new Error('取得エラー'));
  await second;
  assert.equal(page.elements.get('loading').hidden, true);
  assert.equal(page.elements.get('screen').inert, false);
  assert.equal(page.elements.get('status').textContent, '取得エラー');
});
