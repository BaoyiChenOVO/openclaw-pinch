
import { execFileAsync } from './utils.mjs';

const LINK_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DEFAULT_PROXY_URL = process.env.HTTPS_PROXY || process.env.HTTP_PROXY || '';
const MAX_LINK_BYTES = 2 * 1024 * 1024;
const MAX_LINK_CONTENT_CHARS = 3500;

function isPrivateOrBlockedHost(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h === '0.0.0.0' || h === '::1' || h === 'ip6-localhost') return true;
  if (h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.ts.net')) return true;
  if (/^127\./.test(h)) return true;
  if (/^10\./.test(h)) return true;
  if (/^192\.168\./.test(h)) return true;
  if (/^169\.254\./.test(h)) return true;
  const m172 = h.match(/^172\.(\d{1,3})\./);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  if (/^0\./.test(h)) return true;
  return false;
}

function assertSafeHttpUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('链接格式无效');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http/https 链接');
  }
  if (isPrivateOrBlockedHost(parsed.hostname)) {
    throw new Error('出于安全限制，不读取内网或本地地址');
  }
  return parsed;
}

function shouldPreferProxy(hostname) {
  const h = String(hostname || '').toLowerCase();
  return (
    /(^|\.)youtube\.com$/.test(h) ||
    /(^|\.)youtu\.be$/.test(h) ||
    /(^|\.)x\.com$/.test(h) ||
    /(^|\.)twitter\.com$/.test(h) ||
    /(^|\.)reddit\.com$/.test(h) ||
    /(^|\.)medium\.com$/.test(h) ||
    /(^|\.)wikipedia\.org$/.test(h) ||
    /(^|\.)github\.com$/.test(h) ||
    /(^|\.)api\.github\.com$/.test(h) ||
    /(^|\.)r\.jina\.ai$/.test(h) ||
    /(^|\.)notion\.site$/.test(h) ||
    /(^|\.)arxiv\.org$/.test(h) ||
    /(^|\.)huggingface\.co$/.test(h)
  );
}


export async function curlFetchOnce(url, { proxy = null, headers = [], timeoutSec = 7, maxBytes = MAX_LINK_BYTES } = {}) {
  const marker = '\n__CCA_META_URL__:';
  const codeMarker = '\n__CCA_META_CODE__:';
  const args = [
    '-sS',
    '-L',
    '--compressed',
    '--proto', '=http,https',
    '--proto-redir', '=http,https',
    '--max-redirs', '6',
    '--max-filesize', String(maxBytes),
    '--max-time', String(timeoutSec),
    '-A', LINK_UA,
    '-H', 'Accept-Language: zh-CN,zh;q=0.9,en;q=0.8',
    ...headers.flatMap((h) => ['-H', h]),
    '-w', `${marker}%{url_effective}${codeMarker}%{http_code}`,
  ];
  if (proxy) {
    args.push('-x', proxy);
  } else {
    args.push('--noproxy', '*');
  }
  args.push('--', url);

  const { stdout } = await execFileAsync('curl', args, {
    timeout: (timeoutSec + 2) * 1000,
    maxBuffer: Math.max(4 * 1024 * 1024, maxBytes + 256 * 1024),
  });
  const text = String(stdout || '');
  const uIdx = text.lastIndexOf(marker);
  if (uIdx === -1) {
    return { body: text, finalUrl: url, status: 200 };
  }
  const body = text.slice(0, uIdx);
  const rest = text.slice(uIdx + marker.length);
  const cIdx = rest.lastIndexOf(codeMarker);
  const finalUrl = cIdx >= 0 ? rest.slice(0, cIdx).trim() : url;
  const status = cIdx >= 0 ? Number(rest.slice(cIdx + codeMarker.length).trim()) : 0;
  return { body, finalUrl: finalUrl || url, status: Number.isFinite(status) ? status : 0 };
}


export async function fetchUrlSmart(url, opts = {}) {
  const parsed = assertSafeHttpUrl(url);
  const preferProxy = shouldPreferProxy(parsed.hostname);
  const attempts = preferProxy ? [DEFAULT_PROXY_URL, null] : [null, DEFAULT_PROXY_URL];
  let lastErr = null;
  let lastRes = null;

  for (const proxy of attempts) {
    try {
      const res = await curlFetchOnce(parsed.toString(), { ...opts, proxy });
      if (res.finalUrl) assertSafeHttpUrl(res.finalUrl);
      if (res.status >= 200 && res.status < 400 && res.body) {
        return res;
      }
      lastRes = res;
      if (res.status === 404 || res.status === 410) return res;
    } catch (err) {
      lastErr = err;
    }
  }
  if (lastRes) return lastRes;
  throw lastErr || new Error('请求失败');
}


function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      const code = parseInt(h, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function stripTagsToText(html) {
  return decodeHtmlEntities(
    String(html || '')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|noscript|svg|iframe|canvas|head|nav|footer)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article)[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

function extractMetaMap(html) {
  const metas = {};
  const metaRe = /<meta\s+[^>]*>/gi;
  let m;
  while ((m = metaRe.exec(html)) !== null) {
    const tag = m[0];
    const keyMatch = tag.match(/\b(?:property|name)\s*=\s*["']([^"']+)["']/i);
    const valMatch = tag.match(/\bcontent\s*=\s*["']([^"']*)["']/i);
    if (keyMatch && valMatch) {
      const key = keyMatch[1].toLowerCase();
      if (!metas[key]) metas[key] = decodeHtmlEntities(valMatch[1]).trim();
    }
  }
  return metas;
}

function extractTitleTag(html) {
  const m = String(html || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? decodeHtmlEntities(m[1]).replace(/\s+/g, ' ').trim() : '';
}

function extractJsonLd(html) {
  const results = [];
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(m[1].trim());
      if (Array.isArray(parsed)) results.push(...parsed);
      else if (parsed && typeof parsed === 'object') results.push(parsed);
    } catch {}
  }
  return results;
}

function formatDurationSeconds(sec) {
  const total = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatCompactCount(num) {
  const n = Number(num) || 0;
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(1)}亿`;
  if (n >= 10_000) return `${(n / 10_000).toFixed(1)}万`;
  return String(n);
}

function safeHttpsImage(raw) {
  const s = String(raw || '').trim();
  if (!s) return undefined;
  if (s.startsWith('//')) return `https:${s}`;
  if (s.startsWith('http://')) return s.replace(/^http:\/\//i, 'https://');
  if (s.startsWith('https://')) return s;
  return undefined;
}

async function resolveBilibiliLink(rawUrl, finalUrl, bvidInput) {
  const bvid = bvidInput;
  const viewRes = await fetchUrlSmart(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, {
    headers: ['Referer: https://www.bilibili.com/'],
    timeoutSec: 6,
  });
  const viewJson = JSON.parse(viewRes.body || '{}');
  if (viewJson.code !== 0 || !viewJson.data) {
    throw new Error(viewJson.message || 'B站视频信息获取失败');
  }
  const d = viewJson.data;
  const stat = d.stat || {};
  const statsParts = [];
  if (stat.view) statsParts.push(`${formatCompactCount(stat.view)}播放`);
  if (stat.like) statsParts.push(`${formatCompactCount(stat.like)}赞`);
  if (stat.danmaku) statsParts.push(`${formatCompactCount(stat.danmaku)}弹幕`);

  let transcriptText = '';
  let hasTranscript = false;
  if (d.cid) {
    try {
      const playerRes = await fetchUrlSmart(
        `https://api.bilibili.com/x/player/v2?bvid=${encodeURIComponent(bvid)}&cid=${encodeURIComponent(d.cid)}`,
        { headers: ['Referer: https://www.bilibili.com/'], timeoutSec: 4 }
      );
      const playerJson = JSON.parse(playerRes.body || '{}');
      const subtitles = playerJson?.data?.subtitle?.subtitles;
      if (Array.isArray(subtitles) && subtitles.length > 0) {
        const picked = subtitles.find((s) => /zh/i.test(String(s.lan || ''))) || subtitles[0];
        let subUrl = String(picked?.subtitle_url || '').trim();
        if (subUrl.startsWith('//')) subUrl = `https:${subUrl}`;
        if (subUrl.startsWith('http')) {
          const subRes = await fetchUrlSmart(subUrl, { timeoutSec: 4 });
          const subJson = JSON.parse(subRes.body || '{}');
          if (Array.isArray(subJson.body)) {
            transcriptText = subJson.body.map((item) => String(item.content || '').trim()).filter(Boolean).join(' ');
            hasTranscript = transcriptText.length > 20;
          }
        }
      }
    } catch {}
  }

  let commentsText = '';
  if (!hasTranscript && d.aid) {
    try {
      const replyRes = await fetchUrlSmart(
        `https://api.bilibili.com/x/v2/reply/main?type=1&oid=${encodeURIComponent(d.aid)}&mode=3&ps=5`,
        { headers: ['Referer: https://www.bilibili.com/'], timeoutSec: 4 }
      );
      const replyJson = JSON.parse(replyRes.body || '{}');
      const replies = replyJson?.data?.replies;
      if (Array.isArray(replies) && replies.length > 0) {
        commentsText = replies
          .slice(0, 5)
          .map((r) => `- ${String(r?.member?.uname || '网友')}: ${String(r?.content?.message || '').replace(/\s+/g, ' ').slice(0, 140)}`)
          .join('\n');
      }
    } catch {}
  }

  const contentParts = [];
  if (d.tname) contentParts.push(`分区：${d.tname}`);
  if (d.desc && d.desc !== '-') contentParts.push(`简介：${String(d.desc).trim()}`);
  if (Array.isArray(d.pages) && d.pages.length > 1) {
    contentParts.push(
      `分P（${d.pages.length}P）：${d.pages.slice(0, 8).map((p) => `P${p.page} ${p.part}`).join(' / ')}`
    );
  }
  if (hasTranscript) {
    contentParts.push(`字幕内容：\n${transcriptText.slice(0, 2600)}`);
  } else if (commentsText) {
    contentParts.push(`热门评论摘录：\n${commentsText}`);
  }

  return {
    url: rawUrl,
    finalUrl: finalUrl || `https://www.bilibili.com/video/${bvid}`,
    siteName: '哔哩哔哩',
    kind: 'video',
    title: String(d.title || bvid).trim(),
    author: d.owner?.name ? String(d.owner.name).trim() : undefined,
    description: d.desc && d.desc !== '-' ? String(d.desc).trim().slice(0, 300) : undefined,
    content: contentParts.join('\n\n').slice(0, MAX_LINK_CONTENT_CHARS),
    image: safeHttpsImage(d.pic),
    duration: d.duration ? formatDurationSeconds(d.duration) : undefined,
    stats: statsParts.join(' · ') || undefined,
    hasTranscript,
    ok: true,
  };
}

async function resolveYouTubeLink(rawUrl, videoId) {
  const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
  try {
    const pageRes = await fetchUrlSmart(canonicalUrl, { timeoutSec: 7 });
    const html = pageRes.body || '';
    const marker = 'var ytInitialPlayerResponse = ';
    const idx = html.indexOf(marker);
    if (idx >= 0) {
      let rawJson = html.slice(idx + marker.length);
      const endMatch = rawJson.match(/;\s*(?:var\s+|<\/script>)/);
      if (endMatch) rawJson = rawJson.slice(0, endMatch.index);
      const player = JSON.parse(rawJson);
      const vd = player?.videoDetails;
      if (vd?.title) {
        let transcript = '';
        let hasTranscript = false;
        const tracks = player?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
        if (Array.isArray(tracks) && tracks.length > 0) {
          const picked =
            tracks.find((t) => /^zh/i.test(String(t.languageCode || ''))) ||
            tracks.find((t) => /^en/i.test(String(t.languageCode || ''))) ||
            tracks[0];
          if (picked?.baseUrl) {
            try {
              const capRes = await fetchUrlSmart(picked.baseUrl, { timeoutSec: 5 });
              transcript = decodeHtmlEntities(String(capRes.body || '').replace(/<[^>]+>/g, ' '))
                .replace(/\s+/g, ' ')
                .trim();
              hasTranscript = transcript.length > 20;
            } catch {}
          }
        }
        const thumbs = vd.thumbnail?.thumbnails;
        const image = Array.isArray(thumbs) && thumbs.length > 0 ? safeHttpsImage(thumbs[thumbs.length - 1].url) : undefined;
        const contentParts = [];
        if (vd.shortDescription) contentParts.push(`简介：${String(vd.shortDescription).trim().slice(0, 1200)}`);
        if (hasTranscript) contentParts.push(`字幕摘录：\n${transcript.slice(0, 2400)}`);
        return {
          url: rawUrl,
          finalUrl: canonicalUrl,
          siteName: 'YouTube',
          kind: 'video',
          title: String(vd.title).trim(),
          author: vd.author ? String(vd.author).trim() : undefined,
          description: vd.shortDescription ? String(vd.shortDescription).trim().slice(0, 300) : undefined,
          content: contentParts.join('\n\n').slice(0, MAX_LINK_CONTENT_CHARS),
          image,
          duration: vd.lengthSeconds ? formatDurationSeconds(vd.lengthSeconds) : undefined,
          stats: vd.viewCount ? `${formatCompactCount(vd.viewCount)}观看` : undefined,
          hasTranscript,
          ok: true,
        };
      }
    }
  } catch {}

  const oembedRes = await fetchUrlSmart(
    `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`,
    { timeoutSec: 5 }
  );
  const oembed = JSON.parse(oembedRes.body || '{}');
  if (!oembed.title) throw new Error('YouTube 视频信息获取失败');
  return {
    url: rawUrl,
    finalUrl: canonicalUrl,
    siteName: 'YouTube',
    kind: 'video',
    title: String(oembed.title).trim(),
    author: oembed.author_name ? String(oembed.author_name).trim() : undefined,
    description: undefined,
    content: `YouTube 视频：${oembed.title}（频道：${oembed.author_name || '未知'}）`,
    image: safeHttpsImage(oembed.thumbnail_url),
    ok: true,
  };
}

async function resolveGitHubLink(rawUrl, parsed) {
  const parts = parsed.pathname.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, '');

  if ((parts[2] === 'issues' || parts[2] === 'pull') && /^\d+$/.test(parts[3] || '')) {
    const num = parts[3];
    const apiRes = await fetchUrlSmart(`https://api.github.com/repos/${owner}/${repo}/issues/${num}`, {
      headers: ['Accept: application/vnd.github+json', 'User-Agent: CCA-CCA-Hub'],
      timeoutSec: 6,
    });
    const issue = JSON.parse(apiRes.body || '{}');
    if (!issue.title) return null;
    return {
      url: rawUrl,
      finalUrl: issue.html_url || rawUrl,
      siteName: 'GitHub',
      kind: 'repo',
      title: `${owner}/${repo} #${num}: ${issue.title}`,
      author: issue.user?.login,
      description: String(issue.body || '').slice(0, 300),
      content: `状态：${issue.state || 'unknown'} · 评论：${issue.comments ?? 0}\n\n${String(issue.body || '').slice(0, MAX_LINK_CONTENT_CHARS)}`,
      stats: `${issue.comments ?? 0} 评论`,
      ok: true,
    };
  }

  const [repoRes, readmeRes] = await Promise.all([
    fetchUrlSmart(`https://api.github.com/repos/${owner}/${repo}`, {
      headers: ['Accept: application/vnd.github+json', 'User-Agent: CCA-CCA-Hub'],
      timeoutSec: 6,
    }),
    fetchUrlSmart(`https://api.github.com/repos/${owner}/${repo}/readme`, {
      headers: ['Accept: application/vnd.github.raw', 'User-Agent: CCA-CCA-Hub'],
      timeoutSec: 6,
    }).catch(() => ({ body: '', status: 0 })),
  ]);
  const info = JSON.parse(repoRes.body || '{}');
  if (!info.full_name) return null;
  const stats = [
    info.stargazers_count != null ? `${formatCompactCount(info.stargazers_count)} Stars` : '',
    info.language || '',
    info.forks_count ? `${formatCompactCount(info.forks_count)} Forks` : '',
  ].filter(Boolean).join(' · ');
  const readmeText = readmeRes.status >= 200 && readmeRes.status < 300 ? String(readmeRes.body || '').slice(0, 2800) : '';
  return {
    url: rawUrl,
    finalUrl: info.html_url || rawUrl,
    siteName: 'GitHub',
    kind: 'repo',
    title: info.full_name,
    author: info.owner?.login,
    description: info.description || undefined,
    content: [info.description ? `项目简介：${info.description}` : '', readmeText ? `README：\n${readmeText}` : '']
      .filter(Boolean)
      .join('\n\n')
      .slice(0, MAX_LINK_CONTENT_CHARS),
    stats: stats || undefined,
    ok: true,
  };
}

function extractMainReadableText(html, hostname) {
  const s = String(html || '');
  if (/mp\.weixin\.qq\.com/i.test(hostname)) {
    const m = s.match(/id=["']js_content["'][^>]*>([\s\S]*?)<\/div>\s*(?:<script|<div[^>]*id=["']js_sg)/i);
    if (m) return stripTagsToText(m[1]);
  }
  const articleMatch = s.match(/<article[^>]*>([\s\S]*?)<\/article>/i);
  if (articleMatch) {
    const txt = stripTagsToText(articleMatch[1]);
    if (txt.length > 100) return txt;
  }
  const mainMatch = s.match(/<main[^>]*>([\s\S]*?)<\/main>/i);
  if (mainMatch) {
    const txt = stripTagsToText(mainMatch[1]);
    if (txt.length > 100) return txt;
  }
  const bodyMatch = s.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  return stripTagsToText(bodyMatch ? bodyMatch[1] : s);
}


export async function resolveSingleLink(rawUrl) {
  try {
    const initialParsed = assertSafeHttpUrl(rawUrl);

    // Direct YouTube handling
    const ytMatch =
      initialParsed.hostname.match(/(?:^|\.)youtu\.be$/)
        ? initialParsed.pathname.match(/^\/([A-Za-z0-9_-]{11})/)
        : /(?:^|\.)youtube\.com$/.test(initialParsed.hostname)
          ? (initialParsed.searchParams.get('v')
              ? [null, initialParsed.searchParams.get('v')]
              : initialParsed.pathname.match(/^\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{11})/))
          : null;
    if (ytMatch && ytMatch[1]) {
      return await resolveYouTubeLink(rawUrl, ytMatch[1]);
    }

    // Direct Bilibili BV handling
    if (/(?:^|\.)bilibili\.com$/.test(initialParsed.hostname)) {
      const bv = initialParsed.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/i);
      if (bv) {
        return await resolveBilibiliLink(rawUrl, initialParsed.toString(), bv[1]);
      }
    }

    // Direct GitHub handling
    if (/(?:^|\.)github\.com$/.test(initialParsed.hostname)) {
      const gh = await resolveGitHubLink(rawUrl, initialParsed).catch(() => null);
      if (gh) return gh;
    }

    // Fetch HTML (follows short links like b23.tv, xhslink.com, v.douyin.com)
    const fetched = await fetchUrlSmart(initialParsed.toString(), { timeoutSec: 7 });
    const finalUrl = fetched.finalUrl || initialParsed.toString();
    const finalParsed = assertSafeHttpUrl(finalUrl);
    const html = fetched.body || '';

    // Check if short link redirected to Bilibili video
    if (/(?:^|\.)bilibili\.com$/.test(finalParsed.hostname)) {
      const bv = finalParsed.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/i) || html.match(/(BV[0-9A-Za-z]{10})/);
      if (bv) {
        return await resolveBilibiliLink(rawUrl, finalUrl, bv[1]);
      }
    }

    const metas = extractMetaMap(html);
    const ldItems = extractJsonLd(html);
    const ldMain = ldItems.find((it) => it.headline || it.name || it.articleBody || it.description) || {};

    let siteName = metas['og:site_name'] || finalParsed.hostname.replace(/^www\./, '');
    let kind = 'web';
    if (/xiaohongshu\.com|xhslink\.com/i.test(finalParsed.hostname)) {
      siteName = '小红书';
      kind = 'social';
    } else if (/douyin\.com|iesdouyin\.com/i.test(finalParsed.hostname)) {
      siteName = '抖音';
      kind = 'video';
    } else if (/mp\.weixin\.qq\.com/i.test(finalParsed.hostname)) {
      siteName = '微信公众号';
      kind = 'article';
    } else if (/zhihu\.com/i.test(finalParsed.hostname)) {
      siteName = '知乎';
      kind = 'article';
    } else if (/juejin\.cn|csdn\.net|cnblogs\.com|sspai\.com|36kr\.com/i.test(finalParsed.hostname)) {
      kind = 'article';
    } else if (/weibo\.com|x\.com|twitter\.com/i.test(finalParsed.hostname)) {
      kind = 'social';
    }

    let title = metas['og:title'] || metas['twitter:title'] || ldMain.headline || ldMain.name || extractTitleTag(html);
    let author = metas['author'] || metas['article:author'] || (typeof ldMain.author === 'string' ? ldMain.author : ldMain.author?.name) || '';
    let description = metas['og:description'] || metas['description'] || metas['twitter:description'] || ldMain.description || '';
    const image = safeHttpsImage(metas['og:image'] || metas['twitter:image'] || (typeof ldMain.image === 'string' ? ldMain.image : ldMain.image?.url));

    if (/mp\.weixin\.qq\.com/i.test(finalParsed.hostname)) {
      const wxTitle = html.match(/var\s+msg_title\s*=\s*['"]([^'"]+)['"]/);
      const wxAuthor = html.match(/var\s+nickname\s*=\s*(?:htmlDecode\()?['"]([^'"]+)['"]/);
      if (wxTitle && !title) title = decodeHtmlEntities(wxTitle[1]);
      if (wxAuthor && !author) author = decodeHtmlEntities(wxAuthor[1]);
    }

    let content = ldMain.articleBody ? String(ldMain.articleBody).trim() : extractMainReadableText(html, finalParsed.hostname);

    // Fallback to r.jina.ai reader for JS-heavy pages or empty content
    if (content.length < 120 && !/^https?:\/\/r\.jina\.ai\//i.test(finalUrl)) {
      try {
        const jinaRes = await fetchUrlSmart(`https://r.jina.ai/${finalUrl}`, {
          headers: ['Accept: text/plain'],
          timeoutSec: 5,
        });
        const jinaText = String(jinaRes.body || '').trim();
        if (jinaRes.status >= 200 && jinaRes.status < 300 && jinaText.length > content.length) {
          content = jinaText;
          if (!title) {
            const tm = jinaText.match(/^Title:\s*(.+)$/m);
            if (tm) title = tm[1].trim();
          }
        }
      } catch {}
    }

    const LOGIN_WALL_RE = /请先登录|立即登录|扫码登录|手机号登录|验证码登录|登录后查看|安全验证|账号登录|sign in to continue|log in to continue/i;
    const sampleText = `${title}\n${description}\n${content}`;
    if ((!title && !description && content.length < 30) || (content.length < 260 && LOGIN_WALL_RE.test(sampleText))) {
      return {
        url: rawUrl,
        finalUrl,
        siteName,
        kind,
        title: title || siteName,
        ok: false,
        error: '该页面需要登录才能查看，可点「云端打开 / 登录」自行登录，或告诉我手机号发验证码',
      };
    }

    return {
      url: rawUrl,
      finalUrl,
      siteName,
      kind,
      title: String(title || siteName).trim().slice(0, 180),
      author: author ? String(author).trim().slice(0, 80) : undefined,
      description: description ? String(description).trim().slice(0, 320) : undefined,
      content: (content || description || '').slice(0, MAX_LINK_CONTENT_CHARS),
      image,
      ok: true,
    };
  } catch (err) {
    return {
      url: rawUrl,
      finalUrl: rawUrl,
      siteName: '网页',
      kind: 'web',
      title: '读取失败',
      ok: false,
      error: err.message || '无法访问该链接',
    };
  }
}
