/**
 * QWeather (和风天气) official API connector (2026 v1 + compatible geo/minutely/indices).
 * Uses X-QW-Api-Key auth and direct domestic connection (proxy: null).
 */

const COMPASS_LABELS = {
  n: '北风',
  nne: '东北风',
  ne: '东北风',
  ene: '东北风',
  e: '东风',
  ese: '东南风',
  se: '东南风',
  sse: '东南风',
  s: '南风',
  ssw: '西南风',
  sw: '西南风',
  wsw: '西南风',
  w: '西风',
  wnw: '西北风',
  nw: '西北风',
  nnw: '西北风',
};

function normalizeHost(rawHost) {
  const cleaned = String(rawHost || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
  return cleaned || 'devapi.qweather.com';
}

function formatCompass(compass) {
  const key = String(compass || '').trim().toLowerCase();
  return COMPASS_LABELS[key] || (compass ? String(compass) : '微风');
}

function translateQWeatherCode(code) {
  const c = String(code || '');
  const map = {
    '400': '请求参数错误',
    '401': '和风天气 API Key 无效或未授权',
    '402': '和风天气今日配额已用完',
    '403': '无权访问该和风天气接口（请检查 API Host 或订阅权限）',
    '404': '未找到对应城市或暂无数据',
    '429': '和风天气请求过于频繁',
    '500': '和风天气服务暂时不可用',
  };
  return map[c] || (c ? `和风天气返回错误码 ${c}` : '和风天气请求失败');
}

async function qwGet(host, apiPath, params, apiKey, curlFetchOnce) {
  const qs = params && Object.keys(params).length > 0
    ? `?${new URLSearchParams(params).toString()}`
    : '';
  const url = `https://${host}${apiPath}${qs}`;
  const res = await curlFetchOnce(url, {
    proxy: null,
    headers: [`X-QW-Api-Key: ${apiKey}`],
    timeoutSec: 7,
  });

  let json = {};
  try {
    json = JSON.parse(res.body || '{}');
  } catch {
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`和风天气 HTTP ${res.status}`);
    }
    throw new Error('和风天气响应解析失败');
  }

  if (res.status < 200 || res.status >= 300) {
    const detail = json?.error?.detail || json?.error?.title || '';
    if (detail) {
      throw new Error(`和风天气 ${res.status}：${detail}`);
    }
    throw new Error(translateQWeatherCode(res.status));
  }
  return json;
}

export async function testQWeather({ apiKey, apiHost, curlFetchOnce }) {
  const key = String(apiKey || '').trim();
  if (!key) return { ok: false, message: '请先填写和风天气 API Key' };
  const host = normalizeHost(apiHost);
  try {
    const data = await qwGet(host, '/weather/v1/current/39.90/116.41', { lang: 'zh' }, key, curlFetchOnce);
    if (data?.condition && data?.temperature) {
      const tempVal = Number(data.temperature.value);
      const tempStr = Number.isFinite(tempVal) ? `${Math.round(tempVal)}°C` : '';
      return {
        ok: true,
        message: `验证通过（${host} · 北京 ${data.condition.text || ''} ${tempStr}）`.replace(/\s+/g, ' '),
      };
    }
    if (data?.code) {
      return { ok: false, message: translateQWeatherCode(data.code) };
    }
    return { ok: false, message: '和风天气返回格式异常' };
  } catch (err) {
    return { ok: false, message: err?.message || '连接和风天气失败' };
  }
}

export async function queryQWeather({ apiKey, apiHost, city, location, curlFetchOnce }) {
  const key = String(apiKey || '').trim();
  if (!key) {
    return { ok: false, configured: false, error: '未配置和风天气 API Key' };
  }
  const host = normalizeHost(apiHost);
  let cityId = '';
  let cityName = String(city || '').trim();
  let lat = null;
  let lon = null;

  if (location && Number.isFinite(Number(location.lng)) && Number.isFinite(Number(location.lat))) {
    lon = Number(location.lng);
    lat = Number(location.lat);
    const coordStr = `${lon.toFixed(2)},${lat.toFixed(2)}`;
    try {
      const geo = await qwGet(host, '/geo/v2/city/lookup', { location: coordStr, lang: 'zh' }, key, curlFetchOnce);
      if (String(geo.code) === '200' && Array.isArray(geo.location) && geo.location[0]) {
        const g = geo.location[0];
        cityName = `${g.adm2 && g.adm2 !== g.name ? `${g.adm2} ` : ''}${g.name}`.trim() || cityName;
        cityId = String(g.id || '');
      }
    } catch {}
  } else if (cityName) {
    try {
      const geo = await qwGet(host, '/geo/v2/city/lookup', { location: cityName, lang: 'zh' }, key, curlFetchOnce);
      if (String(geo.code) === '200' && Array.isArray(geo.location) && geo.location[0]) {
        const g = geo.location[0];
        cityName = `${g.adm2 && g.adm2 !== g.name ? `${g.adm2} ` : ''}${g.name}`.trim() || cityName;
        cityId = String(g.id || '');
        if (g.lat !== undefined && g.lon !== undefined) {
          lat = Number(g.lat);
          lon = Number(g.lon);
        }
      }
    } catch (err) {
      return { ok: false, configured: true, error: err?.message || '城市查询失败' };
    }
  }

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return { ok: false, configured: true, error: '缺少有效城市或定位坐标' };
  }

  const latStr = lat.toFixed(2);
  const lonStr = lon.toFixed(2);
  const coordStr = `${lonStr},${latStr}`;

  const [curRes, dailyRes, minRes, airRes, alertRes, idxRes] = await Promise.allSettled([
    qwGet(host, `/weather/v1/current/${latStr}/${lonStr}`, { lang: 'zh' }, key, curlFetchOnce),
    qwGet(host, `/weather/v1/daily/${latStr}/${lonStr}`, { days: '3', localTime: 'true', lang: 'zh' }, key, curlFetchOnce),
    qwGet(host, '/v7/minutely/5m', { location: coordStr, lang: 'zh' }, key, curlFetchOnce),
    qwGet(host, `/airquality/v1/current/${latStr}/${lonStr}`, { lang: 'zh' }, key, curlFetchOnce),
    qwGet(host, `/weatheralert/v1/current/${latStr}/${lonStr}`, { lang: 'zh' }, key, curlFetchOnce),
    cityId
      ? qwGet(host, '/v7/indices/1d', { location: cityId, type: '1,3,5', lang: 'zh' }, key, curlFetchOnce)
      : Promise.resolve(null),
  ]);

  const lines = [];
  let now = null;
  let minutelySummary = '';
  let rainAlert = false;
  let alerts = [];
  let air = null;
  let indices = [];
  let forecast3d = [];

  if (curRes.status === 'fulfilled' && curRes.value?.condition && curRes.value?.temperature) {
    const c = curRes.value;
    const temp = Number.isFinite(Number(c.temperature?.value)) ? Math.round(Number(c.temperature.value)) : c.temperature?.value;
    const feels = Number.isFinite(Number(c.feelsLike?.value)) ? Math.round(Number(c.feelsLike.value)) : c.feelsLike?.value;
    const rawHum = Number(c.humidity);
    const humidity = Number.isFinite(rawHum) ? (rawHum <= 1 ? Math.round(rawHum * 100) : Math.round(rawHum)) : '';
    const windDir = formatCompass(c.wind?.direction?.compass);
    const windScale = c.wind?.scale !== undefined ? `${c.wind.scale}级` : '';
    now = {
      text: c.condition.text || '',
      temp,
      feelsLike: feels,
      humidity,
      windDir,
      windScale: c.wind?.scale,
    };
    const meta = [
      feels !== undefined && feels !== '' ? `体感 ${feels}°C` : '',
      [windDir, windScale].filter(Boolean).join(' '),
      humidity !== '' ? `湿度 ${humidity}%` : '',
    ].filter(Boolean).join('，');
    lines.push(`实时（${cityName || '当前位置'}）：${now.text}，${temp}°C${meta ? `（${meta}）` : ''}`);
  }

  if (alertRes.status === 'fulfilled' && Array.isArray(alertRes.value?.alerts) && alertRes.value.alerts.length > 0) {
    const alertTexts = alertRes.value.alerts
      .slice(0, 2)
      .map((a) => String(a.headline || a.title || a.event || '').trim())
      .filter(Boolean);
    if (alertTexts.length > 0) {
      alerts = alertTexts;
      lines.push(`气象预警：${alertTexts.join('；')}`);
    }
  }

  if (minRes.status === 'fulfilled' && minRes.value && String(minRes.value?.code) === '200') {
    minutelySummary = String(minRes.value.summary || '').trim();
    if (minutelySummary) {
      rainAlert = /雨|雪|降水/.test(minutelySummary) && !/无降水|不会下雨|无雨/.test(minutelySummary);
      lines.push(`分钟级降水：${minutelySummary}`);
    }
  }

  if (airRes.status === 'fulfilled' && Array.isArray(airRes.value?.indexes) && airRes.value.indexes.length > 0) {
    const primary = airRes.value.indexes.find((x) => x.code === 'cn-mee') || airRes.value.indexes[0];
    if (primary) {
      air = {
        aqi: primary.aqiDisplay ?? primary.aqi,
        category: primary.category || '',
        name: primary.name || 'AQI',
      };
      lines.push(`空气质量：AQI ${air.aqi}${air.category ? `（${air.category}）` : ''}`);
    }
  }

  if (dailyRes.status === 'fulfilled' && Array.isArray(dailyRes.value?.days) && dailyRes.value.days.length > 0) {
    forecast3d = dailyRes.value.days.slice(0, 3).map((d) => {
      const fxDate = String(d.forecastStartTime || '').slice(0, 10);
      const textDay = d.daytime?.condition?.text || '';
      const textNight = d.nighttime?.condition?.text || '';
      const tempMin = Number.isFinite(Number(d.temperatureMin?.value)) ? Math.round(Number(d.temperatureMin.value)) : '';
      const tempMax = Number.isFinite(Number(d.temperatureMax?.value)) ? Math.round(Number(d.temperatureMax.value)) : '';
      return { fxDate, textDay, textNight, tempMin, tempMax };
    });
    for (const d of forecast3d) {
      lines.push(`- ${d.fxDate}：白天 ${d.textDay} / 夜间 ${d.textNight}，${d.tempMin}~${d.tempMax}°C`);
    }
  }

  if (idxRes.status === 'fulfilled' && idxRes.value && String(idxRes.value?.code) === '200' && Array.isArray(idxRes.value.daily)) {
    indices = idxRes.value.daily.slice(0, 3).map((i) => ({
      name: i.name,
      category: i.category,
      text: i.text,
    }));
    const tips = indices.map((i) => `${i.name}${i.category}`).join(' · ');
    if (tips) lines.push(`生活指数：${tips}`);
  }

  return {
    ok: lines.length > 0,
    configured: true,
    kind: 'weather',
    city: cityName,
    now,
    minutelySummary,
    rainAlert,
    alerts,
    air,
    indices,
    forecast3d,
    weatherSummary: lines.join('\n'),
    summaryText: lines.join('\n') || '暂无天气数据',
  };
}
