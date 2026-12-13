const fs = require('node:fs')
const assert = require('node:assert/strict')
const { test } = require('node:test')
const ts = require('typescript')
const react = require('react')
const jsxr = require('react/jsx-runtime')
const stubs = {
  yaml: require('yaml'),
  react: react,
  'react/jsx-runtime': jsxr,
  'next/navigation': {
    notFound: () => {
      throw Error('not found')
    },
  },
  'next-intl/server': { getTranslations: async () => (k) => k },
  'next/font/google': { ZCOOL_KuaiLe: () => ({ className: 'test' }) },
  '@/i18n': { locales: ['zh'] },
  'contentlayer/generated': { allPosts: [] },
  './image-utils': { getImageUrl: (x) => x },
  'next/link': 'link',
  'date-fns/format': { format: () => '' },
}
function compile(file) {
  const src = fs.readFileSync(file, 'utf8')
  const { outputText } = ts.transpileModule(src, {
    fileName: file,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  })
  const mod = { exports: {} }
  function load(name) {
    if (name in stubs) return stubs[name]
    if (name.startsWith('@/components/'))
      return { __esModule: true, default: name, LeftSidebarFallback: 'left', RightSidebarFallback: 'right' }
    throw Error('unmapped ' + name)
  }
  new Function('exports', 'module', 'require', outputText)(mod.exports, mod, load)
  return mod.exports
}
for (let n of ['env', 'logger', 'post-utils', 'site-url'])
  stubs['./' + n] = stubs['@/lib/' + n] = compile('src/lib/' + n + '.ts')
stubs['@/constants'] = compile('src/constants/index.ts')
const api = (stubs['@/lib/api'] = compile('src/lib/api.ts'))
const active = Array.from({ length: 1001 }, (_, i) => ({
  id: i + 1,
  title: 'current-' + (i + 1),
  is_public: true,
  tags: i === 100 ? 'unique-tag' : '',
  created_at: '2025-07-01',
  updated_at: '2025-07-01',
  file_url: 'https://example.org/f',
  original_filename: 'current.md',
}))
const archived = Array.from({ length: 201 }, (_, i) => ({
  ...active[0],
  title: 'archived-' + (2001 + i),
  id: i + 1,
  original_file_id: 2001 + i,
  original_filename: 'old.md',
}))
active[1000].category = 'late'
archived[200].category = 'late'
archived[200].tags = 'unique-archive-tag'
const calls = []
global.fetch = async function (url) {
  const u = new URL(url)
  calls.push(u.pathname + u.search)
  let result
  if (u.pathname.endsWith('md-files/public')) {
    let skip = Number(u.searchParams.get('skip'))
    result = { files: active.slice(skip, skip + Number(u.searchParams.get('limit'))), total: active.length }
  } else if (u.pathname.endsWith('/archives')) {
    const skip = Number(u.searchParams.get('skip'))
    result = archived.slice(skip, skip + Number(u.searchParams.get('limit')))
  } else if (u.pathname.includes('md-files/public/')) {
    result = active[Number(u.pathname.split('/').pop()) - 1]
    if (!result || result.id === 57) return Response.json({}, { status: 404 })
  } else if (u.pathname.endsWith('/content')) result = { content: 'archived body' }
  else if (u.pathname.includes('/archives/')) {
    result = archived[Number(u.pathname.split('/').pop()) - 1]
    if (!result) return Response.json({}, { status: 404 })
  } else if (u.pathname.includes('/proxy/md/')) result = { content: 'example' }
  else result = { site_name: 'test' }
  return Response.json(result)
}
function find(n, name) {
  if (Array.isArray(n)) return n.flatMap((k) => find(k, name))
  if (!n || typeof n !== 'object' || !n.props) return []
  return n.type === name ? [n.props] : Object.values(n.props).flatMap((p) => find(p, name))
}
const detail = compile('src/app/[locale]/posts/[slug]/page.tsx')
const list = compile('src/app/[locale]/posts/page.tsx')
const sitemap = compile('src/app/sitemap.ts')
const params = Promise.resolve({ locale: 'zh' })

test('post and archive with the same id have distinct routes, titles and canonical URLs', async () => {
  const regular = api.convertMdFileToPost(active[0], 'zh')
  const archive = api.convertArchiveToPost(archived[0], 'zh')
  assert.equal(regular.slug, '1')
  assert.equal(archive.slug, 'archive-1')
  for (const post of [archive, regular]) {
    const meta = await detail.generateMetadata({ params: Promise.resolve({ locale: 'zh', slug: post.slug }) })
    assert.ok(meta.title.startsWith(post.title), meta.title)
    assert.ok(meta.alternates.canonical.endsWith('/zh/posts/' + post.slug))
  }
  assert.equal(await api.getArchiveContent(1), 'archived body')
  assert.equal((await api.resolvePost('57')).canonicalSlug, 'archive-57')
  assert.equal(await api.resolvePost('archive-0'), null)
  assert.equal(await api.resolvePost('1junk'), null)
  assert.equal(await api.resolvePost('2002'), null)
})

test('tag and list results span all batches, detail uses one direct request', async () => {
  const tagged = await list.default({ params, searchParams: Promise.resolve({ tag: 'unique-tag' }) })
  const posts = find(tagged, '@/components/PostList')[0].posts
  assert.deepEqual(
    posts.map((p) => p.slug),
    ['101'],
  )
  const all = await list.default({ params, searchParams: Promise.resolve({}) })
  assert.equal(find(all, '@/components/PostList')[0].posts.length, 1202)
  calls.length = 0
  assert.equal((await api.getMdFileById(1001)).title, 'current-1001')
  assert.deepEqual(calls, ['/api/v1/md-files/public/1001'])
})

test('static parameters and sitemap preserve both sources including later pages', async () => {
  const paths = await detail.generateStaticParams()
  const urls = (await sitemap.default()).map((x) => x.url)
  assert.equal(paths.length, 1202)
  for (const slug of ['1', 'archive-1', '1001', 'archive-201']) {
    assert.ok(paths.some((p) => p.slug === slug && p.locale === 'zh'))
    assert.equal(urls.filter((url) => url.endsWith('/zh/posts/' + slug)).length, 1)
  }
})

test('tag and category counts include later public and archived pages', async () => {
  const { tagCountMap } = await api.getAllTags()
  const { categoryCountMap } = await api.getAllCategories()
  assert.equal(tagCountMap.get('unique-tag'), 1)
  assert.equal(tagCountMap.get('unique-archive-tag'), 1)
  assert.equal(categoryCountMap.get('late'), 2)
})

test('multiline YAML, block tags and leading code are preserved when rendering', () => {
  const md =
    '---\r\ntitle: "a: b"\r\ndescription: |\r\n  line 1\r\n  line 2\r\ntags:\r\n  - JS\r\n  - TS\r\n---\r\n    print(1)'
  const result = api.parseMarkdownWithFrontmatter(md)
  assert.equal(result.content, '    print(1)')
  assert.equal(result.frontmatter.title, 'a: b')
  assert.deepEqual(result.frontmatter.tags, ['JS', 'TS'])
  assert.equal(result.frontmatter.description, 'line 1\nline 2\n')
})
