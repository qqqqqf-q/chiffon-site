// journal 文章分享图(1200×630 PNG)的构建期渲染。
// 版式与文章列表的纸面卡片同源:暖纸底色 + 字标 + 标题 + 摘要 + 日期,不加额外装饰元素。
// 标题字号按长度自适应,摘要按剩余高度给行数并在句子/分句边界截断。
//
// 字体来源与约束:
// - misans-vf 只提供按 unicode-range 切分的 woff2 分块,satori 不读 woff2,
//   所以按图上实际用到的字符挑出分块,解压成 ttf 再交给 satori。
// - satori 不处理可变字体的轴,只画默认实例(MiSans 的常规字重),MiSans 部分没有粗细层级;
//   需要字重的地方(字标、西文 kicker)用 @fontsource/inter 的静态字重。
// - 同名同字重的多份字体在 satori 里会互相覆盖,每个分块必须用独立的 family 名,
//   再按顺序写进 fontFamily 做逐字回落。
// - Inter 只带 latin 子集,中文字符回落到 MiSans;MiSans 缺的少数字符(弯引号等)再回落到 Inter。
// - 图上出现的每一段文字(含大写化后的分类、标签、域名、省略号)都必须先拼好再交给 fontsFor,
//   不能依赖 textTransform 之类在渲染时才产生的字符。
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import satori from 'satori';
import sharp from 'sharp';
import wawoff2 from 'wawoff2';
import { SITE_URL } from '../config/site';

// 构建产物里的 import.meta.url 不再指向源码目录,依赖路径一律从项目根解析。
const require = createRequire(path.join(process.cwd(), 'package.json'));
const misansCssPath = require.resolve('misans-vf');
const interDir = path.join(path.dirname(require.resolve('@fontsource/inter/package.json')), 'files');
const interFile = (weight: number) => path.join(interDir, `inter-latin-${weight}-normal.woff`);

interface FontChunk {
  file: string;
  ranges: Array<[number, number]>;
}

let chunkIndex: FontChunk[] | undefined;
const ttfCache = new Map<string, Promise<Buffer>>();

function loadChunkIndex(): FontChunk[] {
  if (chunkIndex) return chunkIndex;
  const css = fs.readFileSync(misansCssPath, 'utf8');
  const dir = path.dirname(misansCssPath);
  chunkIndex = [...css.matchAll(/@font-face\{[^}]*?url\(["']?([^"')]+)["']?\)[^}]*?unicode-range:([^;}]+)/g)].map(
    (m) => ({
      file: path.join(dir, m[1]),
      ranges: m[2].split(',').map((range): [number, number] => {
        const [start, end] = range.trim().replace(/^U\+/i, '').split('-');
        return [parseInt(start, 16), parseInt(end ?? start, 16)];
      }),
    }),
  );
  return chunkIndex;
}

function decompress(file: string): Promise<Buffer> {
  let pending = ttfCache.get(file);
  if (!pending) {
    pending = wawoff2.decompress(fs.readFileSync(file)).then((ttf: Uint8Array) => Buffer.from(ttf));
    ttfCache.set(file, pending);
  }
  return pending;
}

type FontWeight = 400 | 500 | 700;
interface SatoriFont {
  name: string;
  data: Buffer;
  weight: FontWeight;
  style: 'normal';
}

// Inter 的三个静态字重:400 = 正文/元信息,500 = 西文 kicker,700 = 字标
const INTER = { regular: 'inter', medium: 'inter-medium', bold: 'inter-bold' } as const;

async function fontsFor(text: string) {
  const files = new Set<string>();
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    const chunk = loadChunkIndex().find((c) => c.ranges.some(([a, b]) => cp >= a && cp <= b));
    if (chunk) files.add(chunk.file);
  }
  const misans: SatoriFont[] = [];
  // 逐个解压:wawoff2 的 wasm 实例共用一块内存,并发调用会互相写坏输出。
  for (const file of files) {
    misans.push({ name: `misans-${misans.length}`, data: await decompress(file), weight: 400, style: 'normal' });
  }
  const inter: SatoriFont[] = [
    { name: INTER.regular, data: fs.readFileSync(interFile(400)), weight: 400, style: 'normal' },
    { name: INTER.medium, data: fs.readFileSync(interFile(500)), weight: 500, style: 'normal' },
    { name: INTER.bold, data: fs.readFileSync(interFile(700)), weight: 700, style: 'normal' },
  ];
  const misansNames = misans.map((f) => f.name);
  return {
    fonts: [...misans, ...inter],
    // 展示字体:MiSans 优先(标题,同页面 H1 的 font-display)
    display: [...misansNames, INTER.regular].join(', '),
    // 正文字体:Inter 优先、中文回落 MiSans(同页面 body 字体栈 Inter → 中文黑体)
    body: [INTER.regular, ...misansNames].join(', '),
    medium: [INTER.medium, ...misansNames].join(', '),
    bold: [INTER.bold, ...misansNames].join(', '),
  };
}

// ── 色板:global.css 浅色 token 的十六进制值 ──
const C = {
  page: '#F5F4F1', // --c-bg-page
  chip: '#ECEAE5', // --c-bg-tag
  rule: '#D8D5CC', // --c-border
  ruleSoft: '#E8E5DC', // --c-border-subtle
  heading: '#0f0f0d', // --c-text-heading
  tertiary: '#6B6560', // --c-text-tertiary(页面导语 text-dim)
  muted: '#9a9590', // --c-text-muted
  accent: '#ae5630', // --c-accent(Terra)
};

const WORDMARK = 'CHIFFON';

// ── 版面尺寸 ──
const CANVAS_W = 1200;
const CANVAS_H = 630;
const PAD_Y = 72;
const PAD_X = 80;
const CONTENT_W = CANVAS_W - 2 * PAD_X; // 1040

const WORDMARK_SIZE = 26;
const WORDMARK_LH = 34;
const FOOTER_SIZE = 24;
const FOOTER_LH = 32;

// 正文区可用高度 = 630 - 72*2 - 34 - 32 = 420;留白后按 340 计算。
const BODY_BUDGET = 340;
const TITLE_GAP = 24;
const TITLE_SCALE = [
  { size: 74, lh: 86, maxLines: 1 },
  { size: 66, lh: 78, maxLines: 2 },
  { size: 58, lh: 68, maxLines: 2 },
  { size: 52, lh: 62, maxLines: 3 },
  { size: 46, lh: 56, maxLines: 3 },
];
const TITLE_MAX_LINES = 3;
const EXCERPT_SIZE = 27;
const EXCERPT_LH = 42;
const EXCERPT_MAX_LINES = 3;
const EXCERPT_W = 960;

// ── 文字宽度估算 ──
// satori 在布局前不暴露字形宽度,这里用 MiSans / Inter 的大致字宽(以 em 计)模拟贪心折行,
// 只用来挑字号和决定截断位置。估算宽度乘 0.96 做保守余量,宁可少放一点也不溢出;
// 真正的折行仍由 satori 完成,另有 maxHeight + overflow 兜底。
const CJK = '\\u2E80-\\u2FFF\\u3000-\\u303F\\u3040-\\u30FF\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uAC00-\\uD7AF\\uF900-\\uFAFF\\uFE30-\\uFE4F\\uFF00-\\uFFEF';
// 不能出现在行首的标点:跟在前一个汉字后面一起折行
const NO_BREAK_BEFORE = '、。,.:;!?)」』》〉】”’.,!?;:)\\]%…';
const CLOSE_QUOTES = '”’」』)》)"\'';
const CJK_RE = new RegExp(`[${CJK}]`, 'u');
const TOKEN_RE = new RegExp(`[${CJK}][${NO_BREAK_BEFORE}]*|[^\\s${CJK}]+|\\s+`, 'gu');
const WIDTH_SAFETY = 0.96;

interface Measure {
  size: number;
  tracking: number;
  width: number;
}

function charEm(ch: string): number {
  if (CJK_RE.test(ch)) return 1;
  if (ch === ' ') return 0.27;
  if ('—…'.includes(ch)) return 1;
  if ("ijlI|!.,:;'`".includes(ch)) return 0.3;
  if ('frt()[]{}"-/'.includes(ch)) return 0.4;
  if ('mwMW@%'.includes(ch)) return 0.88;
  if (/[A-Z]/.test(ch)) return 0.68;
  if (/[0-9]/.test(ch)) return 0.6;
  if (/[a-z]/.test(ch)) return 0.56;
  return 0.6;
}

function textWidth(text: string, m: Pick<Measure, 'size' | 'tracking'>): number {
  let w = 0;
  for (const ch of text) w += charEm(ch) * m.size + m.tracking;
  return w;
}

function countLines(text: string, m: Measure): number {
  if (!text.trim()) return 0;
  const limit = m.width * WIDTH_SAFETY;
  const space = textWidth(' ', m);
  let lines = 1;
  let line = 0;
  let pendingSpace = false;
  for (const tok of text.match(TOKEN_RE) ?? []) {
    if (/^\s+$/.test(tok)) {
      pendingSpace = line > 0;
      continue;
    }
    const w = textWidth(tok, m);
    const gap = pendingSpace ? space : 0;
    pendingSpace = false;
    if (line > 0 && line + gap + w > limit) {
      lines++;
      line = w;
    } else {
      line += gap + w;
    }
    // 比一整行还长的词(长网址等)由 overflowWrap 折断
    while (line > limit) {
      lines++;
      line -= limit;
    }
  }
  return lines;
}

// 把文本切成首尾相接的片段,片段在标点之后断开(带上紧随的后引号和空白)。
// anywhere 里的标点(中文句读)随处可断;beforeSpace 里的(西文句读)只在后面是空白/后引号/结尾时断,
// 避免把 4.5、e.g 这类写法拆开。
function splitAfter(text: string, anywhere: string, beforeSpace: string): string[] {
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    const cut = anywhere.includes(ch)
      ? !(next !== undefined && anywhere.includes(next))
      : beforeSpace.includes(ch) && (next === undefined || /\s/.test(next) || CLOSE_QUOTES.includes(next));
    if (!cut) continue;
    let end = i + 1;
    while (end < text.length && CLOSE_QUOTES.includes(text[end])) end++;
    while (end < text.length && /\s/.test(text[end])) end++;
    parts.push(text.slice(start, end));
    start = end;
    i = end - 1;
  }
  if (start < text.length) parts.push(text.slice(start));
  return parts;
}

const withEllipsis = (text: string) => `${text.trimEnd().replace(/[\s,,、;;::—–\-.。]+$/u, '')}…`;

// 在 maxLines 行内放下尽量多的文字,截断优先级:整句 > 分句(加省略号)> 词/字(加省略号)。
// 整句已经填到只差一行时就停在句号上;留白更多时才往下一句里按分句续写,避免摘要只剩孤零零一行。
function fitText(raw: string, m: Measure, maxLines: number): string {
  const text = raw.trim().replace(/\s+/g, ' ');
  if (!text || maxLines <= 0) return '';
  const fits = (s: string) => countLines(s, m) <= maxLines;
  if (fits(text)) return text;

  let kept = '';
  for (const sentence of splitAfter(text, '。!?', '.!?')) {
    if (!fits((kept + sentence).trim())) break;
    kept += sentence;
  }
  if (kept && countLines(kept.trim(), m) >= maxLines - 1) return kept.trim();

  const rest = text.slice(kept.length);
  let extended = kept;
  for (const clause of splitAfter(rest, ',、;:—', ',;:')) {
    if (!fits(withEllipsis(extended + clause))) break;
    extended += clause;
  }
  if (extended !== kept) return withEllipsis(extended);
  if (kept) return kept.trim();

  // 第一个分句都放不下:按词(西文)/按字(中文)截
  let cut = '';
  for (const tok of rest.match(TOKEN_RE) ?? []) {
    if (!fits(withEllipsis(cut + tok))) break;
    cut += tok;
  }
  return withEllipsis(cut);
}

const isCjkText = (text: string) => {
  const chars = [...text.replace(/\s/g, '')];
  return chars.length > 0 && chars.filter((ch) => CJK_RE.test(ch)).length / chars.length >= 0.3;
};

// ── satori 节点 ──
type Style = Record<string, string | number>;
interface OgNode {
  type: 'div';
  props: { style: Style; children?: OgNode | string | Array<OgNode | string> };
}

// 所有 div 都显式 display: flex(satori 的老规矩:多子节点的容器必须是 flex)
function div(style: Style, ...children: Array<OgNode | string | false | null | undefined | ''>): OgNode {
  const kids = children.filter((c): c is OgNode | string => Boolean(c));
  return {
    type: 'div',
    props: {
      style: { display: 'flex', ...style },
      children: kids.length === 0 ? undefined : kids.length === 1 ? kids[0] : kids,
    },
  };
}

export interface JournalOgInput {
  title: string;
  description?: string;
  date: Date;
  categories?: string[];
  tags?: string[];
}

export async function renderJournalOgImage(post: JournalOgInput): Promise<Buffer> {
  // 与文章页的日期格式一致;锁 UTC 的原因同页面(frontmatter 纯日期按 UTC 午夜解析)。
  const dateLabel = new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(post.date);
  const footerText = `Journal · ${dateLabel}`;

  // 标题:从大到小找第一档能在该档行数上限内排下的字号;都排不下就用最小字号截到三行。
  const titleIsCjk = isCjkText(post.title);
  const titleMeasure = (s: { size: number }): Measure => ({
    size: s.size,
    tracking: titleIsCjk ? 0 : -0.02 * s.size,
    width: CONTENT_W,
  });
  const titleStep =
    TITLE_SCALE.find((s) => countLines(post.title, titleMeasure(s)) <= s.maxLines) ??
    TITLE_SCALE[TITLE_SCALE.length - 1];
  const tm = titleMeasure(titleStep);
  const title = fitText(post.title, tm, TITLE_MAX_LINES);
  const titleLines = Math.max(1, countLines(title, tm));

  // 摘要:标题占掉的高度之外还剩几行就给几行(最多 2 行)
  const excerptLines = Math.max(
    0,
    Math.min(EXCERPT_MAX_LINES, Math.floor((BODY_BUDGET - titleLines * titleStep.lh - TITLE_GAP) / EXCERPT_LH)),
  );
  const excerpt = post.description
    ? fitText(post.description, { size: EXCERPT_SIZE, tracking: 0, width: EXCERPT_W }, excerptLines)
    : '';

  const font = await fontsFor([WORDMARK, footerText, title, excerpt].join(''));

  const masthead = div(
    { flexShrink: 0, fontFamily: font.display, fontSize: WORDMARK_SIZE, lineHeight: `${WORDMARK_LH}px`, letterSpacing: 1.5, color: C.heading },
    WORDMARK,
  );

  const body = div(
    { flexGrow: 1, flexBasis: 0, minHeight: 0, flexDirection: 'column', justifyContent: 'center' },
    div(
      {
        flexShrink: 0,
        fontFamily: font.display,
        fontSize: titleStep.size,
        lineHeight: `${titleStep.lh}px`,
        letterSpacing: tm.tracking,
        color: C.heading,
        textWrap: 'balance',
        overflowWrap: 'break-word',
        maxHeight: TITLE_MAX_LINES * titleStep.lh,
        overflow: 'hidden',
      },
      title,
    ),
    excerpt &&
      div(
        {
          flexShrink: 0,
          marginTop: TITLE_GAP,
          maxWidth: EXCERPT_W,
          fontFamily: font.body,
          fontSize: EXCERPT_SIZE,
          lineHeight: `${EXCERPT_LH}px`,
          color: C.tertiary,
          overflowWrap: 'break-word',
          maxHeight: excerptLines * EXCERPT_LH,
          overflow: 'hidden',
        },
        excerpt,
      ),
  );

  const footer = div(
    { flexShrink: 0, fontFamily: font.body, fontSize: FOOTER_SIZE, lineHeight: `${FOOTER_LH}px`, color: C.tertiary },
    footerText,
  );

  const root = div(
    { width: CANVAS_W, height: CANVAS_H, background: C.page, color: C.heading },
    div(
      {
        width: CANVAS_W - 2 * PAD_X,
        height: CANVAS_H - 2 * PAD_Y,
        margin: `${PAD_Y}px ${PAD_X}px`,
        flexDirection: 'column',
      },
      masthead,
      body,
      footer,
    ),
  );

  const svg = await satori(root as unknown as Parameters<typeof satori>[0], {
    width: CANVAS_W,
    height: CANVAS_H,
    fonts: font.fonts,
  });

  return sharp(Buffer.from(svg)).png().toBuffer();
}
