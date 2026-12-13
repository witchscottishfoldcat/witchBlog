const assert = require('node:assert/strict')
const fs = require('node:fs')
const { test } = require('node:test')
const ts = require('typescript')
const { JSDOM } = require('jsdom')
const { window: dom } = new JSDOM('<div id="app"></div>', { url: 'http://localhost/' })
Object.assign(globalThis, {
  window: dom,
  document: dom.document,
  IS_REACT_ACT_ENVIRONMENT: true,
})
const { act, createElement } = require('react')
const { createRoot } = require('react-dom/client')

function load(fileName, mocks = {}) {
  const { outputText } = ts.transpileModule(fs.readFileSync(fileName, 'utf8'), {
    fileName,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
    },
  })
  const exports = {}
  const resolve = (name) => (name.endsWith('.css') ? {} : (mocks[name] ?? require(name)))
  new Function('require', 'exports', outputText)(resolve, exports)
  return exports
}

const fm = load('src/utils/frontmatter.ts')
const source =
  '---\r\ntitle: "example: title"\r\nauthor: Alice\r\ncover: sample.png\r\ndescription: |\r\n  line 1\r\n  line 2\r\n---\r\n    print(1)\r\n'
const button = (text) =>
  Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === text)
const click = (text) => act(async () => button(text).click())
const shortcut = () =>
  dom.dispatchEvent(new dom.KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true }))

test('YAML preserves metadata, comments, indentation and unchanged source bytes', () => {
  for (const content of [
    source,
    '    no header\n',
    '---\n# byline\nauthor: Cat\ndate: 2026-01-01\n---\n\n  indented',
  ]) {
    const { meta, body } = fm.parseFrontmatter(content)
    const original = { content, meta }
    assert.equal(fm.serializeFrontmatter(meta, body), content)
    assert.equal(fm.serializeFrontmatter(meta, body, original), content)
    const title = 'new: "quoted" # text'
    const saved = fm.serializeFrontmatter({ ...meta, title }, body, original)
    const parsed = fm.parseFrontmatter(saved)
    assert.equal(parsed.body, body)
    assert.equal(parsed.meta.title, title)
    assert.equal(parsed.meta.description, meta.description)
    for (const line of ['author: Alice', 'cover: sample.png', '# byline', 'author: Cat']) {
      if (content.includes(line)) assert.ok(saved.includes(line))
    }
  }
  for (const tags of ['[JS, TS]', '\n  - JS\n  - TS', '[“JS”“TS”]']) {
    const md = '---\ntags: ' + tags + '\n---\ntext'
    const { meta, body } = fm.parseFrontmatter(md)
    assert.deepEqual(meta.tags, ['JS', 'TS'])
    assert.equal(fm.serializeFrontmatter(meta, body), md)
  }
  assert.throws(() => fm.parseFrontmatter('---\ntitle: [\n---\nbody'))
})

test('article save waits for the current route, retry and in-flight write', async (t) => {
  const requests = [],
    writes = []
  let id = '23'
  const Editor = load('src/pages/MDFileEdit.tsx', {
    'react-router-dom': { useParams: () => ({ id }), useNavigate: () => () => {} },
    '../services/aiApi': {},
    '../utils/frontmatter': fm,
    '../utils/requestError': load('src/utils/requestError.ts'),
    '../services': {
      MdService: {
        getMdFileContentApiV1MdFilesFileIdContentGet: (key) =>
          new Promise((resolve, reject) => requests.push({ key, resolve, reject })),
        updateMdFileApiV1MdFilesFileIdPut: (key, data) =>
          new Promise((resolve) => writes.push({ key, data, resolve })),
      },
    },
  }).default
  const root = createRoot(document.getElementById('app'))
  t.after(() => act(async () => root.unmount()))
  const render = () => act(async () => root.render(createElement(Editor)))
  const blocked = async () => {
    assert.equal(button('保存文章').disabled, true)
    await act(async () => {
      shortcut()
    })
    assert.equal(writes.length, 0)
  }
  await render()
  await blocked()
  id = '24'
  await render()
  await act(async () => requests[0].resolve({ id: 23, content: source }))
  await blocked()
  await act(async () => requests[1].reject(new Error('load failed')))
  await blocked()
  await click('重新加载')
  await act(async () => requests[2].resolve({ id: 25, content: source }))
  await blocked()
  await click('重新加载')
  await act(async () => requests[3].resolve({ id: 24, content: source, is_public: true }))
  assert.equal(button('保存文章').disabled, false)
  await act(async () => {
    shortcut()
    shortcut()
    button('保存文章').click()
  })
  assert.equal(writes.length, 1)
  assert.equal(writes[0].key, 24)
  assert.equal(writes[0].data.content, source)
  assert.equal(writes[0].data.is_public, true)
  await act(async () => writes[0].resolve())
})

test('filtered pages reset selection and only selected IDs are posted', async (t) => {
  const calls = [],
    alerts = []
  const request = (_, options) => {
    calls.push(options)
    const page = options.query.page
    const first = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, title: 'show ' + (i + 1) }))
    const promise = Promise.resolve(
      options.method === 'GET'
        ? { items: page === 1 ? first : [{ id: 21, title: 'last' }], total: 21, pages: 2 }
        : { success: 1, failed: 1, skipped: 0 },
    )
    promise.cancel = () => {}
    return promise
  }
  const lists = load('src/services/managedLists.ts', { './core/request': { request }, './core/OpenAPI': {} })
  const List = load('src/pages/AnimeWatchlist.tsx', {
    'react-router-dom': { Link: 'span' },
    '../components/ManagedList': load('src/components/ManagedList.tsx'),
    '../services/managedLists': lists,
    '../services': { Service: new Proxy({}, { get: () => async () => [] }) },
  }).default
  globalThis.alert = (msg) => alerts.push(msg)
  globalThis.confirm = () => true
  const root = createRoot(document.getElementById('app'))
  t.after(() => act(async () => root.unmount()))
  await act(async () => root.render(createElement(List)))
  assert.equal(calls.at(-1).query.include_inactive, true)
  await click('正在看')
  await click('下一页')
  assert.equal(calls.at(-1).query.status, 'watching')
  assert.equal(calls.at(-1).query.page, 2)
  await click('批量操作')
  const checks = () => document.querySelectorAll('input[type="checkbox"]')
  assert.equal(checks().length, 1)
  await click('全选本页')
  await click('想看')
  assert.equal(calls.at(-1).query.page, 1)
  assert.equal(calls.at(-1).query.status, 'want_watch')
  assert.equal(button('批量更新封面').disabled, true)
  const select = document.querySelector('[aria-label="启用状态"]')
  await act(async () => {
    select.value = 'inactive'
    select.dispatchEvent(new dom.Event('change', { bubbles: true }))
  })
  assert.equal(calls.at(-1).query.is_active, false)
  await act(async () => checks()[0].click())
  await act(async () => checks()[4].click())
  await click('批量更新封面')
  const post = calls.find((c) => c.method === 'POST')
  assert.deepEqual(post.query.ids, [1, 5])
  assert.match(post.url, /batch-update-covers$/)
  assert.match(alerts[0], /成功 1 条，失败 1 条，跳过 0 条/)
})

test('link editor keeps stored image source, normalizes a cleared category and allows reactivation', async (t) => {
  const changes = []
  const stored = '/api/v1/proxy/oss/link-images/old.png'
  const Editor = load('src/pages/LinkEdit.tsx', {
    'react-router-dom': { useParams: () => ({ id: '8' }), useNavigate: () => () => {} },
    '../utils/requestError': load('src/utils/requestError.ts'),
    '../services': {
      Service: {
        getLinkApiV1LinksLinkIdGet: async () => ({
          name: 'Cat',
          url: 'https://example.org/',
          image_url: stored,
          image_type: 'minio',
          category: 'custom',
          is_active: false,
        }),
        updateLinkApiV1LinksLinkIdPut: async (id, data) => changes.push({ id, data }),
      },
    },
  }).default
  const root = createRoot(document.getElementById('app'))
  t.after(() => act(async () => root.unmount()))
  await act(async () => root.render(createElement(Editor)))
  const edit = (field, value) =>
    act(async () => {
      const input = document.getElementById(field)
      Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value').set.call(input, value)
      input.dispatchEvent(new dom.Event('input', { bubbles: true }))
    })
  await edit('category', '   ')
  await act(async () => document.querySelector('input[type="checkbox"]').click())
  await click('保存')
  assert.equal(changes[0].id, 8)
  assert.equal(changes[0].data.image_type, 'minio')
  assert.equal(changes[0].data.image_url, stored)
  assert.equal(changes[0].data.is_active, true)
  assert.equal(changes[0].data.category, 'friend')
  await edit('image_url', 'https://example.org/new.png')
  await click('保存')
  assert.equal(changes[1].data.image_type, 'external')
})
