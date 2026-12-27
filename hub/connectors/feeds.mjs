/**
 * GitHub (PR / Actions CI / Notifications), RSS / RSSHub, and Steam deals connectors.
 * All requests go through the host's fetchUrlSmart helper (proxy-aware).
 */

function friendlyFetchError(err, label) {
  const raw = String(err?.message || err || '');
  if (/TLS connect error|SSL routines|unexpected eof/i.test(raw)) {
    return `${label} 连接被中断（TLS/代理节点异常，请检查本机代理或换节点后重试）`;
  }
  if (/timed? ?out|ETIMEDOUT/i.test(raw)) {
    return `${label} 请求超时，请稍后重试`;
  }
  if (/Could not connect|ECONNREFUSED|ENOTFOUND/i.test(raw)) {
    return `${label} 无法连接，请检查网络或代理设置`;
  }
  const clean = raw.replace(/^Command failed:[\s\S]*?(?=curl:\s|\n|$)/, '').replace(/\s+/g, ' ').trim();
  return clean ? `${label}：${clean.slice(0, 120)}` : `${label}请求失败`;
}

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitList(raw, limit = 10) {
  return Array.from(
    new Set(
      String(raw || '')
        .split(/[\n,，、\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
    )
  ).slice(0, limit);
}

// ---------------------------------------------------------------------------
// GitHub
// ---------------------------------------------------------------------------

async function ghGet(apiPath, token, fetchUrlSmart) {
  const headers = [
    'Accept: application/vnd.github+json',
    'User-Agent: CCA-Hub',
  ];
  if (token) headers.push(`Authorization: Bearer ${token}`);
  const res = await fetchUrlSmart(`https://api.github.com${apiPath}`, {
    headers,
    timeoutSec: 7,
  });
  if (res.status === 401) throw new Error('GitHub Token 无效或已过期');
  if (res.status === 403) throw new Error('GitHub API 访问受限或超出频率限制');
  if (res.status < 200 || res.status >= 300) throw new Error(`GitHub HTTP ${res.status}`);
  return JSON.parse(res.body || '[]');
}

export async function testGitHub({ token, repos, fetchUrlSmart }) {
  const tok = String(token || '').trim();
  const repoList = splitList(repos, 6).filter((r) => /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(r));
  if (!tok && repoList.length === 0) {
    return { ok: false, message: '请填写 GitHub Token 或至少一个仓库（owner/repo）' };
  }
  try {
    if (tok) {
      const user = await ghGet('/user', tok, fetchUrlSmart);
      return { ok: true, message: `已连接 GitHub @${user.login}${repoList.length ? ` · 监控 ${repoList.length} 个仓库` : ''}` };
    }
    const repo = await ghGet(`/repos/${repoList[0]}`, '', fetchUrlSmart);
    return { ok: true, message: `已连通公开仓库 ${repo.full_name}（★ ${repo.stargazers_count}）` };
  } catch (err) {
    return { ok: false, message: friendlyFetchError(err, '连接 GitHub 失败') };
  }
}

export async function fetchGitHubDigest({ token, repos, fetchUrlSmart }) {
  const tok = String(token || '').trim();
  const repoList = splitList(repos, 6).filter((r) => /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(r));
  if (!tok && repoList.length === 0) {
    return { ok: false, configured: false, notifications: [], openPrs: [], failedRuns: [], summaryText: '' };
  }

  const notifications = [];
  const openPrs = [];
  const failedRuns = [];

  const tasks = [];
  if (tok) {
    tasks.push((async () => {
      const items = await ghGet('/notifications?per_page=8', tok, fetchUrlSmart);
      if (Array.isArray(items)) {
        for (const n of items) {
          notifications.push({
            repo: n?.repository?.full_name || '',
            type: n?.subject?.type || '',
            title: n?.subject?.title || '',
            reason: n?.reason || '',
          });
        }
      }
    })());
  }

  for (const r of repoList) {
    tasks.push((async () => {
      const prs = await ghGet(`/repos/${r}/pulls?state=open&per_page=3`, tok, fetchUrlSmart);
      if (Array.isArray(prs)) {
        for (const p of prs) {
          openPrs.push({ repo: r, number: p.number, title: p.title, url: p.html_url });
        }
      }
    })());
    tasks.push((async () => {
      const data = await ghGet(`/repos/${r}/actions/runs?status=failure&per_page=2`, tok, fetchUrlSmart);
      const runs = data?.workflow_runs || [];
      for (const run of runs) {
        failedRuns.push({
          repo: r,
          name: run.name || 'CI',
          branch: run.head_branch || '',
          url: run.html_url,
          createdAt: run.created_at,
        });
      }
    })());
  }

  await Promise.allSettled(tasks);

  const lines = [];
  if (failedRuns.length > 0) {
    lines.push(`CI 失败（${failedRuns.length}）：`);
    for (const f of failedRuns.slice(0, 4)) lines.push(`- ${f.repo} · ${f.name} (${f.branch})`);
  }
  if (openPrs.length > 0) {
    lines.push(`待处理 PR（${openPrs.length}）：`);
    for (const p of openPrs.slice(0, 4)) lines.push(`- ${p.repo} #${p.number} ${p.title}`);
  }
  if (notifications.length > 0) {
    lines.push(`未读通知（${notifications.length}）：`);
    for (const n of notifications.slice(0, 4)) lines.push(`- [${n.repo}] ${n.title}`);
  }

  return {
    ok: true,
    configured: true,
    notifications,
    openPrs,
    failedRuns,
    summaryText: lines.join('\n') || 'GitHub 暂无新的 PR、失败 CI 或未读通知',
  };
}

// ---------------------------------------------------------------------------
// RSS / RSSHub
// ---------------------------------------------------------------------------

function parseFeedXml(xml, fallbackTitle = '') {
  const src = String(xml || '');
  const isAtom = /<feed[\s>]/i.test(src) && !/<rss[\s>]/i.test(src);
  const feedTitleMatch = src.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const feedTitle = decodeXmlEntities(feedTitleMatch?.[1] || fallbackTitle).slice(0, 40) || '订阅源';
  const items = [];

  if (isAtom) {
    const entryRe = /<entry[\s>]([\s\S]*?)<\/entry>/gi;
    let m;
    while ((m = entryRe.exec(src)) !== null && items.length < 10) {
      const block = m[1];
      const title = decodeXmlEntities(block.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
      const linkMatch = block.match(/<link[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
      const link = decodeXmlEntities(linkMatch?.[1] || '');
      const dateStr = block.match(/<(?:updated|published)[^>]*>([\s\S]*?)<\/(?:updated|published)>/i)?.[1] || '';
      const ts = Date.parse(decodeXmlEntities(dateStr)) || 0;
      if (title) items.push({ feedTitle, title: title.slice(0, 90), link, timestamp: ts });
    }
  } else {
    const itemRe = /<item[\s>]([\s\S]*?)<\/item>/gi;
    let m;
    while ((m = itemRe.exec(src)) !== null && items.length < 10) {
      const block = m[1];
      const title = decodeXmlEntities(block.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
      const link = decodeXmlEntities(block.match(/<link[^>]*>([\s\S]*?)<\/link>/i)?.[1] || '');
      const dateStr = block.match(/<(?:pubDate|dc:date)[^>]*>([\s\S]*?)<\/(?:pubDate|dc:date)>/i)?.[1] || '';
      const ts = Date.parse(decodeXmlEntities(dateStr)) || 0;
      if (title) items.push({ feedTitle, title: title.slice(0, 90), link, timestamp: ts });
    }
  }

  return { feedTitle, items };
}

export async function testRss({ urls, fetchUrlSmart }) {
  const list = splitList(urls, 10).filter((u) => /^https?:\/\//i.test(u));
  if (list.length === 0) return { ok: false, message: '请至少填写一个 http/https RSS 或 RSSHub 地址' };
  try {
    const res = await fetchUrlSmart(list[0], { timeoutSec: 8 });
    if (res.status < 200 || res.status >= 400) return { ok: false, message: `订阅源 HTTP ${res.status}` };
    const parsed = parseFeedXml(res.body, list[0]);
    if (parsed.items.length === 0) return { ok: false, message: '已请求成功，但未解析到 RSS/Atom 条目' };
    return {
      ok: true,
      message: `解析成功：「${parsed.feedTitle}」（共 ${parsed.items.length} 条，最新：${parsed.items[0].title.slice(0, 22)}）`,
    };
  } catch (err) {
    return { ok: false, message: friendlyFetchError(err, '读取 RSS 订阅源失败') };
  }
}

export async function fetchRssDigest({ urls, maxPerFeed = 3, fetchUrlSmart }) {
  const list = splitList(urls, 10).filter((u) => /^https?:\/\//i.test(u));
  if (list.length === 0) {
    return { ok: false, configured: false, feeds: [], items: [], summaryText: '' };
  }
  const perFeed = Math.max(1, Math.min(8, Number(maxPerFeed) || 3));
  const settled = await Promise.allSettled(
    list.map(async (u) => {
      const res = await fetchUrlSmart(u, { timeoutSec: 8 });
      if (res.status < 200 || res.status >= 400) throw new Error(`HTTP ${res.status}`);
      return parseFeedXml(res.body, u);
    })
  );

  const feeds = [];
  const items = [];
  for (const s of settled) {
    if (s.status !== 'fulfilled') continue;
    feeds.push({ title: s.value.feedTitle, count: s.value.items.length });
    items.push(...s.value.items.slice(0, perFeed));
  }
  items.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

  const lines = items.slice(0, 10).map((it) => `- [${it.feedTitle}] ${it.title}`);
  return {
    ok: feeds.length > 0,
    configured: true,
    feeds,
    items: items.slice(0, 15),
    summaryText: lines.join('\n') || '订阅源暂无新条目',
  };
}

// ---------------------------------------------------------------------------
// Steam
// ---------------------------------------------------------------------------

export async function fetchSteamDigest({ apiKey, steamId, watchAppIds, fetchUrlSmart }) {
  const idsSet = new Set(
    splitList(watchAppIds, 25).filter((x) => /^\d{2,10}$/.test(x))
  );
  const sid = String(steamId || '').trim();
  const key = String(apiKey || '').trim();

  if (sid && /^\d{15,20}$/.test(sid)) {
    try {
      const wlUrl = `https://api.steampowered.com/IWishlistService/GetWishlist/v1/?steamid=${sid}${key ? `&key=${encodeURIComponent(key)}` : ''}`;
      const wlRes = await fetchUrlSmart(wlUrl, { timeoutSec: 7 });
      if (wlRes.status >= 200 && wlRes.status < 300) {
        const wlJson = JSON.parse(wlRes.body || '{}');
        const list = wlJson?.response?.items || [];
        for (const it of list.slice(0, 15)) {
          if (it?.appid) idsSet.add(String(it.appid));
        }
      }
    } catch {}
  }

  const appIds = Array.from(idsSet).slice(0, 20);
  if (appIds.length === 0) {
    return {
      ok: false,
      configured: false,
      watchedCount: 0,
      deals: [],
      allPrices: [],
      summaryText: '',
      error: '请填写 Steam 游戏 AppID（如 1245620）或公开的 SteamID64',
    };
  }

  // IMPORTANT Steam quirk: multi-appid appdetails REQUIRES filters=price_overview (no game names)
  const priceRes = await fetchUrlSmart(
    `https://store.steampowered.com/api/appdetails?appids=${appIds.join(',')}&cc=cn&l=schinese&filters=price_overview`,
    { timeoutSec: 8 }
  );
  if (priceRes.status < 200 || priceRes.status >= 300) {
    return { ok: false, configured: true, watchedCount: appIds.length, deals: [], allPrices: [], error: `Steam HTTP ${priceRes.status}` };
  }
  const priceJson = JSON.parse(priceRes.body || '{}');

  const rawEntries = [];
  for (const id of appIds) {
    const entry = priceJson?.[id];
    if (!entry?.success) continue;
    const po = entry?.data?.price_overview;
    if (!po) continue;
    rawEntries.push({
      appId: id,
      discountPercent: Number(po.discount_percent) || 0,
      finalFormatted: po.final_formatted || '',
      initialFormatted: po.initial_formatted || '',
      url: `https://store.steampowered.com/app/${id}/`,
    });
  }

  // Fetch localized Chinese names for discounted apps (or all when list is small <= 8)
  const idsNeedingNames = appIds.length <= 8
    ? rawEntries.map((e) => e.appId)
    : rawEntries.filter((e) => e.discountPercent > 0).map((e) => e.appId);

  const nameMap = new Map();
  await Promise.allSettled(
    idsNeedingNames.slice(0, 8).map(async (id) => {
      const r = await fetchUrlSmart(
        `https://store.steampowered.com/api/appdetails?appids=${id}&cc=cn&l=schinese&filters=basic`,
        { timeoutSec: 6 }
      );
      if (r.status >= 200 && r.status < 300) {
        const j = JSON.parse(r.body || '{}');
        const nm = j?.[id]?.data?.name;
        if (nm) nameMap.set(id, String(nm));
      }
    })
  );

  const allPrices = rawEntries.map((e) => ({
    ...e,
    name: nameMap.get(e.appId) || `App ${e.appId}`,
  }));
  const deals = allPrices
    .filter((e) => e.discountPercent > 0)
    .sort((a, b) => b.discountPercent - a.discountPercent);

  const lines = [];
  if (deals.length > 0) {
    lines.push(`Steam 正在打折（${deals.length} 款）：`);
    for (const d of deals.slice(0, 6)) {
      lines.push(`- ${d.name} -${d.discountPercent}% → ${d.finalFormatted}（原价 ${d.initialFormatted}）`);
    }
  } else {
    lines.push(`已关注 ${allPrices.length} 款 Steam 游戏，当前暂无打折。`);
    for (const g of allPrices.slice(0, 4)) {
      lines.push(`- ${g.name}：${g.finalFormatted}`);
    }
  }

  return {
    ok: true,
    configured: true,
    watchedCount: appIds.length,
    deals,
    allPrices,
    summaryText: lines.join('\n'),
  };
}

export async function testSteam({ apiKey, steamId, watchAppIds, fetchUrlSmart }) {
  try {
    const res = await fetchSteamDigest({ apiKey, steamId, watchAppIds, fetchUrlSmart });
    if (!res.ok) return { ok: false, message: res.error || 'Steam 查询失败' };
    const top = res.deals[0]
      ? `发现打折：${res.deals[0].name} -${res.deals[0].discountPercent}% (${res.deals[0].finalFormatted})`
      : `已查询 ${res.allPrices.length} 款游戏价格`;
    return { ok: true, message: top };
  } catch (err) {
    return { ok: false, message: friendlyFetchError(err, '连接 Steam 失败') };
  }
}
