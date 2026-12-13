import { isMap, isSeq, parseDocument } from 'yaml';

type Original = { content: string; meta: FrontmatterMeta };
// 与表单字段分开。直接 parse → serialize 时也能沿用未改动的头部。
const source = Symbol('originalFrontmatter');

export interface FrontmatterMeta {
  [source]?: Original;
  title: string;
  published: string;
  description: string;
  tags: string[];
  category: string;
  subcategory: string;
  pinned: boolean;
  encrypted: boolean;
}

export const EMPTY_FRONTMATTER: FrontmatterMeta = {
  title: '',
  published: '',
  description: '',
  tags: [],
  category: '',
  subcategory: '',
  pinned: false,
  encrypted: false,
};

const HEADER = /^(?:\uFEFF)?(?:[ \t]*\r?\n)*---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m;

function readHeader(content: string) {
  const match = HEADER.exec(content);
  if (!match || match.index !== 0) return null;
  const doc = parseDocument(match[1]);
  if (doc.errors.length || (doc.contents !== null && !isMap(doc.contents))) {
    throw new Error('无法解析文章的 YAML 头，请先检查原文件格式');
  }
  return { doc, raw: match[0] };
}

function parseTags(value: unknown): string[] {
  if (isSeq(value)) return value.items.flatMap(item => parseTags(String(item)));
  if (typeof value !== 'string') return [];
  return value.split(/[,，、;；]|["'“”‘’]\s*["'“”‘’]/)
    .map(tag => tag.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')).filter(Boolean);
}

const aliases: Partial<Record<keyof FrontmatterMeta, string[]>> = {
  published: ['date', 'created'],
  description: ['summary'],
  subcategory: ['sub_category', 'secondary_category'],
};

export function parseFrontmatter(content: string) {
  const header = readHeader(content);
  const meta: FrontmatterMeta = { ...EMPTY_FRONTMATTER, tags: [] };
  if (!header) {
    meta[source] = { content, meta: { ...meta, tags: [] } };
    return { meta, body: content, hasPinned: false, hasEncrypted: false };
  }
  const { doc, raw } = header;
  const value = (key: keyof FrontmatterMeta) =>
    doc.get([key, ...(aliases[key] ?? [])].find((k) => doc.has(k)) ?? key);
  for (const key of ['title', 'description', 'category', 'subcategory', 'published'] as const) {
    meta[key] = String(value(key) ?? '');
  }
  for (const key of ['pinned', 'encrypted'] as const) {
    meta[key] = String(value(key)).toLowerCase() === 'true';
  }
  meta.tags = parseTags(doc.get('tags'));
  meta[source] = { content, meta: { ...meta, tags: [...meta.tags] } };
  return {
    meta, body: content.slice(raw.length), hasPinned: doc.has('pinned'), hasEncrypted: doc.has('encrypted'),
  };
}

// 不重写未修改的头部。修改元数据时只更新对应键，保留扩展字段及原正文缩进。
export function serializeFrontmatter(
  meta: FrontmatterMeta,
  body: string,
  original: Original | undefined = meta[source],
): string {
  const header = readHeader(original?.content ?? '');
  const doc = header?.doc ?? parseDocument('{}');
  if (isMap(doc.contents)) doc.contents.flow = false;
  let changed = false;
  for (const key of Object.keys(EMPTY_FRONTMATTER) as (keyof FrontmatterMeta & string)[]) {
    const next = meta[key];
    if (original && JSON.stringify(next) === JSON.stringify(original.meta[key])) continue;
    const names = [key, ...(aliases[key] ?? [])];
    const target = names.find((name) => doc.has(name)) ?? key;
    for (const name of names) if (name !== target) doc.delete(name);
    if (next === '' || (Array.isArray(next) && !next.length)) doc.delete(target);
    else doc.set(target, next);
    changed = true;
  }
  if (!changed) return (header?.raw ?? '') + body;
  return '---\n' + doc.toString({ lineWidth: 0 }) + '---\n' + body;
}
