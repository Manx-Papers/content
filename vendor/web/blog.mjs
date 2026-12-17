// Control #244: the blog, served from the content store at request time.
// Posts are data, not site code: the content repo's publish action writes them to the R2 bucket
// bound as BLOG (blog/index.json, blog/posts/<slug>.json, blog/images/<slug>/<file>). Nothing here
// holds or calls an AI provider. Date rule: the index, RSS and sitemap list only posts dated on or
// before today (Isle of Man time); a post page is reachable by its URL whatever its date.
// Without a BLOG binding every blog URL is 404 and the sitemap lists the core pages only.
import {escapeHTML, renderMarkdown, IMAGE_FILE} from './markdown.mjs';
import {renderClippings} from './clipping.mjs';

export const PREFIX = 'blog/';
// The page shell built by scripts/prepare.mjs; the Worker fills it and never serves it as-is.
export const BLOG_SHELL = '/assets/blog-page.html';
export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const RESERVED_SLUGS = new Set(['preview']);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_ZONE = 'Europe/Isle_of_Man';
// Owner, 24 Nov: the owner reads posts but does not verify them, so the line claims no editorial check.
export const AI_NOTE = 'Written with AI assistance.';
export const FEED_SIZE = 20;
const READ_PATH = /^\/read\/[A-Z][A-Z0-9]{1,11}\/[A-Za-z0-9_-]+\/\d{1,4}$/;
// The site's own View Article URLs percent-encode the identifier (/search?view=IMT%2FIMT-…).
const VIEW_PATH = /^\/search\?view=(?:[A-Za-z0-9_:/-]|%2F|%3A)+$/i;
// web#189: an Article's own page, the address Articles are linked by from now on.
const ARTICLE_PAGE = /^\/(?:items|sections)\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;
// Core pages listed in the sitemap alongside visible posts.
export const SITEMAP_PAGES = ['/', '/publications', '/calendar', '/about', '/connect-ai', '/terms', '/privacy', '/accessibility'];

// Tags become /blog?tag= links. A tag is words: letters, digits, hyphens, apostrophes, full stops and
// &, separated by single spaces, starting with a letter or digit, at most 40 characters ("St. John's",
// "Laxey & Lonan"). postMeta refuses any other tag, so the content check and the site agree and no
// tag is silently left out. Matching ignores case; a requested tag is trimmed and its spaces collapsed.
export const TAG = /^[\p{L}\p{N}](?:[\p{L}\p{N}\p{M}'’.&-]| (?=[^ ])){0,39}$/u;
export const TAG_RULE = "use words of letters, digits, hyphens, apostrophes, full stops or &, with single spaces, at most 40 characters";
const tagKey = tag => tag.normalize('NFC').toLowerCase();
// A post's tags as links (one per tag, ignoring case). Empty when none.
const uniqueTags = tags => { const seen = new Set(); return tags.filter(tag => !seen.has(tagKey(tag)) && seen.add(tagKey(tag))); };
function tagList(tags) {
  const items = uniqueTags(tags)
    .map(tag => '<li><a href="/blog?tag=' + encodeURIComponent(tag) + '">' + escapeHTML(tag) + '</a></li>').join('');
  return items ? '<ul class="blog-tags" role="list" aria-label="Tags">' + items + '</ul>' : '';
}

export const isBlogPath = path => /^\/blog(?:\/|$)/.test(path) || path === '/sitemap.xml';

const realDate = value => {
  if (typeof value !== 'string' || !DATE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number), t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};
// Text that also goes into RSS must be valid XML: no C0 controls (other than tab and newlines),
// no U+FFFE/U+FFFF and no unpaired surrogates.
const text = (value, max) => typeof value === 'string' && value.trim() && value.length <= max
  && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value);
const KEYS = new Set(['slug', 'title', 'date', 'summary', 'image', 'image_alt', 'updated', 'tags', 'author', 'ai_assisted', 'sources', 'body']);

// Strict check of one post's front matter (and body when present). Returns the normalised post or
// throws with the first problem. The content repo's validator applies the same rules before merge.
export function postMeta(raw, {body = false} = {}) {
  const fail = message => { throw new Error('blog post ' + (typeof raw?.slug === 'string' ? raw.slug : '?') + ': ' + message); };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('not an object');
  for (const key of Object.keys(raw)) if (!KEYS.has(key)) fail('unknown field ' + key);
  if (typeof raw.slug !== 'string' || raw.slug.length > 80 || !SLUG.test(raw.slug)) fail('slug');
  // Control #270: /blog/preview is the draft preview, so no post may take that address.
  if (RESERVED_SLUGS.has(raw.slug)) fail('slug ' + raw.slug + ' is reserved');
  if (!text(raw.title, 120)) fail('title');
  if (!realDate(raw.date)) fail('date');
  if (!text(raw.summary, 300)) fail('summary');
  if (raw.updated !== undefined && (!realDate(raw.updated) || raw.updated < raw.date)) fail('updated');
  if (raw.image !== undefined && (typeof raw.image !== 'string' || !IMAGE_FILE.test(raw.image))) fail('image');
  if ((raw.image === undefined) !== (raw.image_alt === undefined) || (raw.image_alt !== undefined && !text(raw.image_alt, 300))) fail('image_alt');
  if (raw.tags !== undefined && (!Array.isArray(raw.tags) || raw.tags.length > 12)) fail('tags');
  for (const tag of raw.tags ?? []) if (typeof tag !== 'string' || !TAG.test(tag)) fail('tag ' + JSON.stringify(tag) + ': ' + TAG_RULE);
  if (raw.author !== undefined && !text(raw.author, 80)) fail('author');
  if (raw.ai_assisted !== undefined && typeof raw.ai_assisted !== 'boolean') fail('ai_assisted');
  if (!Array.isArray(raw.sources) || !raw.sources.length || raw.sources.length > 50) fail('sources');
  const sources = raw.sources.map(source => {
    const {url, label} = typeof source === 'string' ? {url: source} : source ?? {};
    if (typeof url !== 'string' || !(READ_PATH.test(url) || VIEW_PATH.test(url) || ARTICLE_PAGE.test(url))) fail('source ' + JSON.stringify(url));
    if (label !== undefined && !text(label, 200)) fail('source label');
    return {url, label: label ?? sourceLabel(url)};
  });
  if (body && typeof raw.body !== 'string') fail('body');
  const {body: markdown, ...meta} = raw;
  return {...meta, author: raw.author ?? 'Manx Papers', ai_assisted: raw.ai_assisted ?? true, tags: raw.tags ?? [], sources,
    ...(body ? {body: markdown} : {})};
}

// "/read/IME/IME-1854-09-29/3" → "IME, 29 September 1854, page 3".
export function sourceLabel(url) {
  const read = /^\/read\/([A-Z0-9]+)\/[A-Z0-9]+[-_](\d{4}-\d{2}-\d{2})[^/]*\/(\d+)$/.exec(url);
  if (read && realDate(read[2])) return read[1] + ', ' + longDate(read[2]) + ', page ' + Number(read[3]);
  return url;
}

export function today(now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit'})
    .formatToParts(now).map(({type, value}) => [type, value]));
  return parts.year + '-' + parts.month + '-' + parts.day;
}
export const longDate = date => new Intl.DateTimeFormat('en-GB', {day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC'}).format(new Date(date + 'T00:00:00Z'));
const rfc822 = date => new Date(date + 'T00:00:00Z').toUTCString();

// The listing: valid entries only, visible on or before today, newest first (then by title).
export function visiblePosts(index, day) {
  const posts = [];
  for (const raw of Array.isArray(index?.posts) ? index.posts : []) {
    try { posts.push(postMeta(raw)); } catch (error) { console.error(error.message); }
  }
  // One entry per slug among the visible ones (the first wins), so a future-dated duplicate never
  // hides a visible entry. The post page reads only blog/posts/<slug>.json anyway.
  const seen = new Set();
  return posts.filter(post => post.date <= day).filter(post => {
    if (!seen.has(post.slug)) return seen.add(post.slug);
    console.error('blog post ' + post.slug + ': duplicate index entry');
    return false;
  }).sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title));
}

const timeTag = date => '<time datetime="' + date + '">' + longDate(date) + '</time>';

function headTags({title, description, url, image, imageAlt, type, published, updated, noindex}) {
  return [
    '<meta name="description" content="' + escapeHTML(description) + '" />',
    '<link rel="canonical" href="' + escapeHTML(url) + '" />',
    '<link rel="alternate" type="application/rss+xml" title="' + FEED_TITLE + '" href="/blog/feed.xml" />',
    ...(noindex ? ['<meta name="robots" content="noindex, nofollow" />'] : []),
    '<meta property="og:site_name" content="Manx Papers" />',
    '<meta property="og:type" content="' + type + '" />',
    '<meta property="og:title" content="' + escapeHTML(title) + '" />',
    '<meta property="og:description" content="' + escapeHTML(description) + '" />',
    '<meta property="og:url" content="' + escapeHTML(url) + '" />',
    '<meta property="og:image" content="' + escapeHTML(image) + '" />',
    '<meta property="og:image:alt" content="' + escapeHTML(imageAlt) + '" />',
    '<meta property="og:locale" content="en_GB" />',
    ...(published ? ['<meta property="article:published_time" content="' + published + '" />'] : []),
    ...(updated ? ['<meta property="article:modified_time" content="' + updated + '" />'] : []),
    '<meta name="twitter:card" content="summary_large_image" />',
  ].join('\n    ');
}

export const DEFAULT_IMAGE = '/assets/brand/social-card.png';
// Owner, 24 Nov: the blog is "Stories from the Archive" (the address stays /blog).
export const BLOG_NAME = 'Stories from the Archive';
// The short name, as in the header link and the posts' breadcrumb.
export const BLOG_LINK = 'Stories';
const FEED_TITLE = 'Manx Papers: ' + BLOG_NAME;
const BLOG_DESCRIPTION = 'Stories from the Manx Papers archive of Isle of Man newspapers.';
// Owner's own words, 24 Nov: under the heading on the index and tag views, not on posts. Introductory
// text in a plain div, not a landmark: an aside inside main fails axe landmark-complementary-is-top-level.
export const BLOG_CALLOUT = '<div class="blog-callout">\n'
  + '<p>Each story explores a single topic. It was written by AI, using the Manx Papers archive, with some background from other sources.</p>\n'
  + "<p>Newspapers are contemporary, which is their advantage. But they can carry the mistakes and biases of their day, and our archive isn't complete, so these stories may contain errors and require verification and expansion.</p>\n"
  + "<p>As the saying goes, <em>“Don't believe everything you read in the papers.”</em></p>\n"
  + '</div>\n';
const DEFAULT_IMAGE_ALT = 'Manx Papers: The Isle of Man in Print';

// Control #356 (owner, 17 Dec 2026): the index and tag views open with the site's dark page band (the title
// and callout), then a sea-foam bar inviting readers to connect their AI assistant, with one link at its right.
const blogBand = (title, link) => '<div class="page-band blog-band">\n<h1>' + title + '</h1>\n' + BLOG_CALLOUT + '</div>\n'
  + '<div class="home-band blog-bar"><p>Want to explore your own topic? <a href="/connect-ai">Connect your AI assistant</a>.</p>'
  + '<p class="blog-bar-link">' + link + '</p></div>\n';

// The listing, or with `tag` the posts carrying that tag (the spelling shown is the newest post's).
// Each card is one link: the title's ::after covers the card, and the tag links sit above it.
export function renderIndex(posts, origin, tag) {
  const items = posts.map(post => '<li><article class="blog-card" aria-labelledby="post-' + post.slug + '">'
    // Owner, 17 Dec 2026: the date above the title, as on the home page.
    + '<p class="blog-byline">' + timeTag(post.date) + '</p>'
    + '<h2 id="post-' + post.slug + '"><a class="blog-card-link" href="/blog/' + post.slug + '">' + escapeHTML(post.title) + '</a></h2>'
    + '<p class="blog-card-summary">' + escapeHTML(post.summary) + '</p>' + tagList(post.tags) + '</article></li>').join('');
  const list = items ? '<ul class="blog-list" role="list">' + items + '</ul>' : '<p>There are no stories yet.</p>';
  if (tag) return {
    title: escapeHTML('Stories tagged ‘' + tag + '’'),
    // A filtered view of /blog: never indexed, and canonical to the blog itself.
    head: headTags({title: 'Manx Papers: Stories tagged ' + tag, description: 'Manx Papers stories tagged ' + tag + '.',
      url: origin + '/blog', image: origin + DEFAULT_IMAGE, imageAlt: DEFAULT_IMAGE_ALT, type: 'website', noindex: true}),
    content: blogBand('Stories tagged ‘' + escapeHTML(tag) + '’', '<a href="/blog">All stories</a>') + list,
  };
  return {
    title: BLOG_NAME,
    head: headTags({title: FEED_TITLE, description: BLOG_DESCRIPTION,
      url: origin + '/blog', image: origin + DEFAULT_IMAGE, imageAlt: DEFAULT_IMAGE_ALT, type: 'website'}),
    content: blogBand(BLOG_NAME, '<a href="/blog/feed.xml">Follow by RSS</a>') + list,
  };
}

// web#183: archive clippings are read through env.API while the page is built; one that can't be
// read becomes a placeholder figure, never an error page. A HEAD request reads nothing.
// Control #270: the draft preview renders through this same function. `image` maps a post image's
// file name to its address (by default the content store's), `banner` is markup put above the post,
// and `noindex` marks the page noindex whatever its date.
export const postImage = slug => file => '/blog/images/' + slug + '/' + file;
export async function renderPost(post, origin, day, env, {head = false, image = postImage(post.slug), banner = '', noindex = false} = {}) {
  const rendered = renderMarkdown(post.body, {slug: post.slug, image});
  const html = await renderClippings(rendered.html, rendered.clippings, env, {read: !head});
  const scheduled = post.date > day;
  const shareImage = post.image ? origin + image(post.image) : origin + DEFAULT_IMAGE;
  const sources = post.sources.map(s => '<li><a href="' + escapeHTML(s.url) + '">' + escapeHTML(s.label) + '</a></li>').join('');
  return {
    title: escapeHTML(post.title),
    head: headTags({title: post.title, description: post.summary, url: origin + '/blog/' + post.slug, image: shareImage,
      imageAlt: post.image ? post.image_alt : DEFAULT_IMAGE_ALT, type: 'article', published: post.date, updated: post.updated, noindex: noindex || scheduled}),
    // Control #356 (owner, 17 Dec 2026): a thin dark bar holds the way back to Stories; a light band the
    //date and title; the story stays on its white card below, its tags at the very end ("More stories about").
    content: banner + '<article class="blog-post-page" aria-labelledby="post-title">\n'
      + '<nav class="page-band blog-crumb-bar" aria-label="Breadcrumb"><a href="/blog">' + BLOG_LINK + '</a></nav>\n'
      + '<div class="page-band page-band-light blog-post-head">\n'
      // Owner: the date above the title, as on the home page; no "By" line (every story is Manx Papers').
      + '<p class="blog-byline">' + timeTag(post.date) + (post.updated ? ' · Updated ' + timeTag(post.updated) : '') + '</p>\n'
      // Control #358: a copy-link button beside the title (site/blog-page.js copies data-url).
      + '<div class="blog-title-row"><h1 id="post-title">' + escapeHTML(post.title) + '</h1>'
      + '<button id="story-copy-link" type="button" class="icon-button copy-link-icon" data-icon="link" aria-label="Copy story link" title="Copy story link" data-url="'
      + escapeHTML(origin + '/blog/' + post.slug) + '"></button></div>\n'
      // Owner, 17 Dec 2026: the summary shown on the story's card introduces it under the title.
      + (post.summary ? '<p class="blog-standfirst">' + escapeHTML(post.summary) + '</p>\n' : '')
      + (scheduled ? '<p class="blog-scheduled" role="note">Scheduled: this post is not listed in ' + BLOG_NAME + ' until ' + longDate(post.date) + '.</p>\n' : '')
      + '</div>\n<div class="blog-post">\n<div class="blog-body">\n' + html + '\n</div>\n'
      + '<div class="blog-post-footer">\n'
      + (post.ai_assisted ? '<p class="blog-ai-note">' + AI_NOTE + '</p>\n' : '')
      + '<h2>Sources in the archive</h2>\n<ul class="blog-sources">' + sources + '</ul>\n'
      + (tagList(post.tags) ? '<div class="blog-more"><p id="more-stories">More stories about</p>' + tagList(post.tags).replace('aria-label="Tags"', 'aria-labelledby="more-stories"') + '</div>\n' : '')
      + '</div>\n</div>\n</article>',
  };
}

const xml = value => escapeHTML(value);
export function renderFeed(posts, origin) {
  const items = posts.slice(0, FEED_SIZE).map(post => '<item><title>' + xml(post.title) + '</title><link>' + origin + '/blog/' + post.slug
    + '</link><guid isPermaLink="true">' + origin + '/blog/' + post.slug + '</guid><pubDate>' + rfc822(post.date)
    + '</pubDate><description>' + xml(post.summary) + '</description>'
    // Control #358 (owner, 17 Dec 2026): the tags as RSS categories, for the home page's lead story.
    + uniqueTags(post.tags ?? []).map(tag => '<category>' + xml(tag) + '</category>').join('') + '</item>').join('');
  return '<?xml version="1.0" encoding="utf-8"?>\n<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>'
    + '<title>' + FEED_TITLE + '</title><link>' + origin + '/blog</link><description>' + BLOG_DESCRIPTION + '</description>'
    + '<language>en-gb</language><atom:link href="' + origin + '/blog/feed.xml" rel="self" type="application/rss+xml"/>'
    + (posts[0] ? '<lastBuildDate>' + rfc822(posts[0].updated ?? posts[0].date) + '</lastBuildDate>' : '')
    + items + '</channel></rss>\n';
}

export function renderSitemap(posts, origin) {
  const url = (path, lastmod) => '<url><loc>' + origin + path + '</loc>' + (lastmod ? '<lastmod>' + lastmod + '</lastmod>' : '') + '</url>';
  return '<?xml version="1.0" encoding="utf-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
    + SITEMAP_PAGES.map(path => url(path)).join('')
    + (posts ? url('/blog', posts.map(post => post.updated ?? post.date).sort().at(-1)) + posts.map(post => url('/blog/' + post.slug, post.updated ?? post.date)).join('') : '')
    + '</urlset>\n';
}

const IMAGE_TYPES = {jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp'};

// Returns a Response for a blog URL, or null when the path is not the blog's.
// `respond(body, init)` adds the site's security headers; `page({title, head, content})` fills the
// shell with markup that is already escaped (title included).
// Control #270: `preview`, when given, answers the draft preview's paths (preview.mjs), and only when
// the content store is bound: without it the blog is off and so is the preview.
// Control #315: when the blog can't be built, a short page in the site's colours says so. Unless this
// view is already the retry (`retry`), it reloads itself once after RETRY_SECONDS (a reload has always
// worked), at the same address with retry=1 added.
export const RETRY_SECONDS = 5;
export function unavailablePage(href, retry) {
  return '<!doctype html>\n<html lang="en-GB"><head><meta charset="utf-8" />'
    + '<meta name="viewport" content="width=device-width, initial-scale=1" />'
    + (retry ? '' : '<meta http-equiv="refresh" content="' + RETRY_SECONDS + '; url=' + escapeHTML(href) + '" />')
    + '<meta name="robots" content="noindex, nofollow" /><title>Stories are temporarily unavailable · Manx Papers</title>'
    + '<style>body{margin:0;padding:32px;background:#F7F6F1;color:#203A49;font:18px/1.6 system-ui,sans-serif}main{max-width:1180px;margin:0 auto}'
    + 'h1{font:500 42px/1.2 Georgia,serif;margin:0 0 12px;overflow-wrap:anywhere}@media(max-width:600px){body{padding:28px 16px}h1{font-size:34px}}'
    + 'a{color:#365B6D}a:focus-visible{outline:3px solid #203A49;outline-offset:4px}</style></head>'
    + '<body><main><h1>Stories are temporarily unavailable.</h1>'
    + (retry ? '<p>Please try again in a minute.</p>' : '<p>Trying again in ' + RETRY_SECONDS + ' seconds. <a href="' + escapeHTML(href) + '">Try again now</a>.</p>')
    + '<p><a href="/">Return to Manx Papers</a></p></main></body></html>\n';
}
const direct = (key, load) => load();

// Control #315: the Worker (index.mjs) passes `cached(key, load)`, which keeps what load() returns for
// a while and retries it (src/blog-cache.mjs), and `retried(load)` for reads that are not kept (post
// images). By default each is a plain read. `retry` marks the error page's own reload.
export async function handleBlog(request, env, {respond, page, now = new Date(), preview, retry = false, cached = direct, retried = load => load()}) {
  const url = new URL(request.url), path = url.pathname, store = env?.BLOG;
  if (!isBlogPath(path)) return null;
  if (preview && (path === '/blog/preview' || path === '/blog/preview/image'))
    return store && typeof store.get === 'function' ? preview() : respond('Not found', {status: 404, headers: {'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Content-Type': 'text/plain; charset=utf-8'}});
  // The one query allowed is a single ?tag= on /blog, in the tag charset.
  const params = [...url.searchParams];
  const tag = path === '/blog' && params.length === 1 && params[0][0] === 'tag' ? params[0][1].trim().replace(/ +/g, ' ') : null;
  if (url.search && !(tag !== null && TAG.test(tag))) return respond('Not found', {status: 404});
  const head = request.method === 'HEAD';
  const send = (body, type, init = {}) => respond(head ? null : body, {...init, headers: {'Content-Type': type, ...init.headers}});
  if (path === '/blog/') return respond(null, {status: 308, headers: {Location: '/blog'}});
  const hasStore = store && typeof store.get === 'function';
  const origin = url.origin, day = today(now);
  // The date rule is applied here, on every request, never to a kept copy.
  const readIndex = async () => {
    const index = await cached(PREFIX + 'index.json', async () => {
      const object = await store.get(PREFIX + 'index.json');
      return object ? await object.json() : null;
    });
    return index ? visiblePosts(index, day) : [];
  };
  try {
    if (path === '/sitemap.xml') {
      // The core pages never depend on the blog store: on any store or index failure, list them alone.
      let posts = null;
      if (hasStore) try { posts = await readIndex(); } catch (error) { console.error('blog store: ' + (error?.message ?? error)); }
      return send(renderSitemap(posts, origin), 'application/xml; charset=utf-8');
    }
    if (!hasStore) return respond('Not found', {status: 404});
    if (path === '/blog' && tag !== null) {
      // Visible posts only; a tag no visible post carries is Not found.
      const key = tagKey(tag), posts = (await readIndex()).filter(post => post.tags.some(t => tagKey(t) === key));
      if (!posts.length) return respond('Not found', {status: 404});
      return send(await page(renderIndex(posts, origin, posts[0].tags.find(t => tagKey(t) === key))), 'text/html; charset=utf-8');
    }
    if (path === '/blog') { const view = renderIndex(await readIndex(), origin); return send(await page(view), 'text/html; charset=utf-8'); }
    if (path === '/blog/feed.xml') return send(renderFeed(await readIndex(), origin), 'application/rss+xml; charset=utf-8');
    const image = /^\/blog\/images\/([a-z0-9-]{1,80})\/([^/]+)$/.exec(path);
    if (image && SLUG.test(image[1]) && IMAGE_FILE.test(image[2])) {
      const object = await retried(() => store.get(PREFIX + 'images/' + image[1] + '/' + image[2]));
      if (!object) return respond('Not found', {status: 404});
      // Private: the site sits behind Cloudflare Access until go-live, so no shared cache may store it.
      return respond(head ? null : object.body, {headers: {'Content-Type': IMAGE_TYPES[image[2].split('.').pop()],
        'Cache-Control': 'private, max-age=3600', ...(object.httpEtag ? {ETag: object.httpEtag} : {})}});
    }
    const slug = /^\/blog\/([a-z0-9-]{1,80})$/.exec(path)?.[1];
    if (!slug || !SLUG.test(slug)) return respond('Not found', {status: 404});
    // A post that isn't JSON is Not found (and kept as such), as before; other read errors are retried.
    const stored = await cached(PREFIX + 'posts/' + slug + '.json', async () => {
      const object = await store.get(PREFIX + 'posts/' + slug + '.json');
      if (!object) return null;
      try { return {raw: await object.json()}; } catch (error) { if (error instanceof SyntaxError) return {invalid: error.message}; throw error; }
    });
    if (!stored) return respond('Not found', {status: 404});
    let post;
    try { if (stored.invalid) throw new Error('blog post ' + slug + ': ' + stored.invalid); post = postMeta(stored.raw, {body: true}); } catch (error) { console.error(error.message); return respond('Not found', {status: 404}); }
    if (post.slug !== slug) return respond('Not found', {status: 404});
    return send(await page(await renderPost(post, origin, day, env, {head})), 'text/html; charset=utf-8');
  } catch (error) {
    console.error('blog store: ' + (error?.message ?? error));
    const again = new URL(url);
    again.searchParams.set('retry', '1');
    return respond(head ? null : unavailablePage(again.pathname + again.search, retry), {status: 503,
      headers: {'Retry-After': '60', 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'}});
  }
}
