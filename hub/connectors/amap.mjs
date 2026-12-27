
import { LOCATION_CONTEXT_PATH } from '../lib/config.mjs';
import { getConnectorById, getConnectors } from '../lib/connectors-store.mjs';
import { curlFetchOnce } from '../lib/link-reader.mjs';
import { readJsonFile, writeJsonAtomic } from '../lib/utils.mjs';
import { queryQWeather } from './qweather.mjs';

export async function getAmapConfig() {
  const items = await getConnectors();
  const conn = items.find((it) => it.id === 'amap');
  const apiKey = String(conn?.config?.apiKey || process.env.AMAP_WEB_KEY || '').trim();
  const defaultCity = String(conn?.config?.defaultCity || '').trim();
  return {
    enabled: conn ? conn.access !== 'off' : true,
    access: conn?.access || 'auto',
    apiKey,
    defaultCity,
  };
}

export function wgs84ToGcj02(lng, lat) {
  if (lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271) {
    return [lng, lat];
  }
  const transformLat = (x, y) => {
    let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
    ret += ((20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin((y / 3.0) * Math.PI)) * 2.0) / 3.0;
    ret += ((160.0 * Math.sin((y / 12.0) * Math.PI) + 320.0 * Math.sin((y * Math.PI) / 30.0)) * 2.0) / 3.0;
    return ret;
  };
  const transformLng = (x, y) => {
    let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
    ret += ((20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin((x / 3.0) * Math.PI)) * 2.0) / 3.0;
    ret += ((150.0 * Math.sin((x / 12.0) * Math.PI) + 300.0 * Math.sin((x / 30.0) * Math.PI)) * 2.0) / 3.0;
    return ret;
  };
  const a = 6378245.0;
  const ee = 0.00669342162296594323;
  let dlat = transformLat(lng - 105.0, lat - 35.0);
  let dlng = transformLng(lng - 105.0, lat - 35.0);
  const radlat = (lat / 180.0) * Math.PI;
  let magic = Math.sin(radlat);
  magic = 1.0 - ee * magic * magic;
  const sqrtmagic = Math.sqrt(magic);
  dlat = (dlat * 180.0) / (((a * (1.0 - ee)) / (magic * sqrtmagic)) * Math.PI);
  dlng = (dlng * 180.0) / ((a / sqrtmagic) * Math.cos(radlat) * Math.PI);
  return [lng + dlng, lat + dlat];
}

export function normalizeIncomingLocation(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rawLat = Number(raw.lat);
  const rawLng = Number(raw.lng);
  if (!Number.isFinite(rawLat) || !Number.isFinite(rawLng)) return null;
  if (rawLat < -90 || rawLat > 90 || rawLng < -180 || rawLng > 180) return null;
  let lat = rawLat;
  let lng = rawLng;
  if (raw.coordSystem === 'wgs84') {
    const gcj = wgs84ToGcj02(rawLng, rawLat);
    lng = gcj[0];
    lat = gcj[1];
  }
  return {
    lat: Number(lat.toFixed(6)),
    lng: Number(lng.toFixed(6)),
    accuracy: Number.isFinite(Number(raw.accuracy)) ? Number(raw.accuracy) : 0,
    timestamp: Number.isFinite(Number(raw.timestamp)) ? Number(raw.timestamp) : Date.now(),
    provider: String(raw.provider || '').slice(0, 32),
    coordSystem: 'gcj02',
  };
}

export async function saveLocationContext(loc) {
  const normalized = {
    ...loc,
    updatedAt: Date.now(),
  };
  await writeJsonAtomic(LOCATION_CONTEXT_PATH, normalized);
  return normalized;
}

export function translateAmapError(infocode, info) {
  const code = String(infocode || '');
  const map = {
    '10001': '高德 Key 无效或不存在',
    '10002': '无权访问该高德服务接口',
    '10003': '高德 API 今日配额已用完',
    '10004': '高德 API 调用过于频繁，请稍后重试',
    '10009': 'Key 平台类型不匹配，请在高德控制台创建「Web 服务」类型 Key',
    '10010': 'IP 不在白名单中，请检查高德 Key 配置',
    '10013': '高德 Key 已被删除',
    '10014': '高德 Key 已停用',
    '20000': '请求参数无效',
    '20003': '未知错误或参数缺失',
  };
  return map[code] || (info ? `高德返回错误：${info}` : '高德请求失败');
}

export async function amapGet(apiPath, params, apiKey) {
  if (!apiKey) {
    throw new Error('未配置高德 Web 服务 Key');
  }
  const qs = new URLSearchParams({ ...params, key: apiKey }).toString();
  const url = `https://restapi.amap.com${apiPath}?${qs}`;
  const res = await curlFetchOnce(url, { proxy: null, timeoutSec: 7 });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`高德服务 HTTP ${res.status}`);
  }
  let data;
  try {
    data = JSON.parse(res.body || '{}');
  } catch {
    throw new Error('高德返回数据解析失败');
  }
  return data;
}

export function amapHaversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function formatMeters(m) {
  const n = Number(m) || 0;
  if (n >= 1000) return `${(n / 1000).toFixed(1)} 公里`;
  return `${Math.round(n)} 米`;
}

export function formatDurationMinutes(sec) {
  const totalMin = Math.max(1, Math.round((Number(sec) || 0) / 60));
  if (totalMin >= 60) {
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return m > 0 ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
  }
  return `${totalMin} 分钟`;
}

export function buildAmapDeepLinks({ originName, originLng, originLat, destName, destLng, destLat, mode = 'driving' }) {
  const modeMap = {
    driving: { t: 0, uriMode: 'car' },
    transit: { t: 1, uriMode: 'bus' },
    walking: { t: 2, uriMode: 'walk' },
    bicycling: { t: 3, uriMode: 'ride' },
  };
  const m = modeMap[mode] || modeMap.driving;
  const hasDest = Number.isFinite(destLat) && Number.isFinite(destLng);
  const hasOrig = Number.isFinite(originLat) && Number.isFinite(originLng);
  if (!hasDest) {
    const kw = encodeURIComponent(String(destName || '').trim());
    return {
      deepLinkUrl: `androidamap://poi?sourceApplication=CCA&keywords=${kw}`,
      fallbackUrl: `https://uri.amap.com/search?keyword=${kw}&src=CCA&callnative=1`,
    };
  }
  const dname = encodeURIComponent(String(destName || '目的地'));
  const origPart = hasOrig
    ? `&slat=${originLat}&slon=${originLng}&sname=${encodeURIComponent(String(originName || '当前位置'))}`
    : '';
  const deepLinkUrl = `androidamap://route/plan/?sourceApplication=CCA${origPart}&dlat=${destLat}&dlon=${destLng}&dname=${dname}&dev=0&t=${m.t}`;
  const fromPart = hasOrig
    ? `&from=${originLng},${originLat},${encodeURIComponent(String(originName || '当前位置'))}`
    : '';
  const fallbackUrl = `https://uri.amap.com/navigation?to=${destLng},${destLat},${dname}&mode=${m.uriMode}${fromPart}&src=CCA&coordinate=gaode&callnative=1`;
  return { deepLinkUrl, fallbackUrl };
}

export async function amapRegeo(lng, lat, apiKey) {
  const data = await amapGet('/v3/geocode/regeo', {
    location: `${Number(lng).toFixed(6)},${Number(lat).toFixed(6)}`,
    extensions: 'base',
    radius: '1000',
  }, apiKey);
  if (data.status !== '1') {
    throw new Error(translateAmapError(data.infocode, data.info));
  }
  const regeo = data.regeocode || {};
  const ac = regeo.addressComponent || {};
  const cityRaw = Array.isArray(ac.city) ? (ac.province || '') : (ac.city || ac.province || '');
  return {
    formattedAddress: String(regeo.formatted_address || '').trim(),
    city: String(cityRaw || '').trim(),
    district: String(typeof ac.district === 'string' ? ac.district : '').trim(),
    province: String(typeof ac.province === 'string' ? ac.province : '').trim(),
    adcode: String(typeof ac.adcode === 'string' ? ac.adcode : '').trim(),
    citycode: String(typeof ac.citycode === 'string' ? ac.citycode : '').trim(),
  };
}

export function parseLngLatStr(str) {
  const parts = String(str || '').split(',');
  if (parts.length !== 2) return null;
  const lng = Number(parts[0]);
  const lat = Number(parts[1]);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  return { lng, lat };
}

export async function amapResolvePlace(query, city, apiKey) {
  const kw = String(query || '').trim();
  if (!kw) return null;

  try {
    const params = {
      keywords: kw,
      offset: '3',
      page: '1',
      extensions: 'base',
    };
    if (city) params.city = city;
    const data = await amapGet('/v3/place/text', params, apiKey);
    if (data.status === '1' && Array.isArray(data.pois) && data.pois.length > 0) {
      const p = data.pois[0];
      const ll = parseLngLatStr(p.location);
      if (ll) {
        return {
          name: String(p.name || kw).trim(),
          address: String(typeof p.address === 'string' ? p.address : `${p.cityname || ''}${p.adname || ''}`).trim(),
          lng: ll.lng,
          lat: ll.lat,
          city: String(p.cityname || city || '').trim(),
          adcode: String(p.adcode || '').trim(),
        };
      }
    }
  } catch {}

  try {
    const params = { address: kw };
    if (city) params.city = city;
    const data = await amapGet('/v3/geocode/geo', params, apiKey);
    if (data.status === '1' && Array.isArray(data.geocodes) && data.geocodes.length > 0) {
      const g = data.geocodes[0];
      const ll = parseLngLatStr(g.location);
      if (ll) {
        const cityStr = Array.isArray(g.city) ? (g.province || '') : (g.city || g.province || '');
        return {
          name: kw,
          address: String(g.formatted_address || kw).trim(),
          lng: ll.lng,
          lat: ll.lat,
          city: String(cityStr || city || '').trim(),
          adcode: String(g.adcode || '').trim(),
        };
      }
    }
  } catch {}

  return null;
}

export async function amapPlanRoute({ origin, originCoords, destination, city, modes, apiKey }) {
  const effectiveCity = String(city || '').trim();
  let orig = null;
  if (originCoords && Number.isFinite(Number(originCoords.lat)) && Number.isFinite(Number(originCoords.lng))) {
    const lng = Number(originCoords.lng);
    const lat = Number(originCoords.lat);
    let regeoInfo = null;
    try {
      regeoInfo = await amapRegeo(lng, lat, apiKey);
    } catch {}
    orig = {
      name: originCoords.name || regeoInfo?.formattedAddress || '当前位置',
      address: regeoInfo?.formattedAddress || '',
      lng,
      lat,
      city: regeoInfo?.city || effectiveCity,
      adcode: regeoInfo?.adcode || '',
    };
  } else if (origin) {
    orig = await amapResolvePlace(origin, effectiveCity, apiKey);
  }

  const dest = destination ? await amapResolvePlace(destination, orig?.city || effectiveCity, apiKey) : null;
  if (!dest) {
    return {
      ok: false,
      configured: true,
      kind: 'route',
      destinationName: destination,
      error: `没有在高德找到「${destination}」，可以加上城市名再试试`,
    };
  }

  if (!orig) {
    const link = buildAmapDeepLinks({
      destName: dest.name,
      destLng: dest.lng,
      destLat: dest.lat,
      mode: 'driving',
    });
    return {
      ok: false,
      configured: true,
      kind: 'route',
      needsLocation: true,
      destinationName: dest.name,
      destinationAddress: dest.address,
      destinationLat: dest.lat,
      destinationLng: dest.lng,
      city: dest.city,
      routes: [
        {
          mode: 'driving',
          label: '驾车导航',
          summary: '待确认起点后可计算实时耗时',
          deepLinkUrl: link.deepLinkUrl,
          fallbackUrl: link.fallbackUrl,
        },
      ],
      error: '未获取到当前位置，请授予定位权限或在消息中说明出发地',
    };
  }

  const crowDist = amapHaversineMeters(orig.lat, orig.lng, dest.lat, dest.lng);
  const originStr = `${orig.lng.toFixed(6)},${orig.lat.toFixed(6)}`;
  const destStr = `${dest.lng.toFixed(6)},${dest.lat.toFixed(6)}`;
  const wantedModes = Array.isArray(modes) && modes.length > 0
    ? modes
    : ['driving', 'transit', ...(crowDist <= 30_000 ? ['bicycling'] : []), ...(crowDist <= 15_000 ? ['walking'] : [])];

  const tasks = [];
  if (wantedModes.includes('driving')) {
    tasks.push((async () => {
      const data = await amapGet('/v3/direction/driving', {
        origin: originStr,
        destination: destStr,
        extensions: 'base',
        strategy: '10',
      }, apiKey);
      if (data.status !== '1') throw new Error(translateAmapError(data.infocode, data.info));
      const path0 = data?.route?.paths?.[0];
      if (!path0) return null;
      const dist = Number(path0.distance) || 0;
      const dur = Number(path0.duration) || 0;
      const taxi = Number(data?.route?.taxi_cost) || undefined;
      const tolls = Number(path0.tolls) || 0;
      const lights = Number(path0.traffic_lights) || 0;
      const roads = Array.isArray(path0.steps)
        ? Array.from(new Set(path0.steps.map((s) => String(s.road || '').trim()).filter(Boolean))).slice(0, 4)
        : [];
      const link = buildAmapDeepLinks({
        originName: orig.name, originLng: orig.lng, originLat: orig.lat,
        destName: dest.name, destLng: dest.lng, destLat: dest.lat, mode: 'driving',
      });
      const parts = [formatDurationMinutes(dur), formatMeters(dist)];
      if (taxi) parts.push(`打车约 ${Math.round(taxi)} 元`);
      if (tolls > 0) parts.push(`过路费约 ${Math.round(tolls)} 元`);
      if (lights > 0) parts.push(`${lights} 个红绿灯`);
      if (roads.length > 0) parts.push(`途经 ${roads.join(' → ')}`);
      return {
        mode: 'driving',
        label: '驾车 / 打车',
        distanceMeters: dist,
        durationSeconds: dur,
        taxiCostYuan: taxi ? Math.round(taxi) : undefined,
        trafficLights: lights || undefined,
        tollsYuan: tolls > 0 ? Math.round(tolls) : undefined,
        summary: parts.join(' · '),
        steps: roads,
        deepLinkUrl: link.deepLinkUrl,
        fallbackUrl: link.fallbackUrl,
      };
    })());
  }

  if (wantedModes.includes('transit')) {
    tasks.push((async () => {
      const originCity = orig.city || effectiveCity || dest.city || '北京';
      const destCity = dest.city || originCity;
      const data = await amapGet('/v3/direction/transit/integrated', {
        origin: originStr,
        destination: destStr,
        city: originCity,
        cityd: destCity,
        strategy: '0',
      }, apiKey);
      if (data.status !== '1') throw new Error(translateAmapError(data.infocode, data.info));
      const transits = Array.isArray(data?.route?.transits) ? data.route.transits.slice(0, 2) : [];
      if (transits.length === 0) return null;
      const t0 = transits[0];
      const dist = Number(t0.distance) || 0;
      const dur = Number(t0.duration) || 0;
      const cost = Number(t0.cost) || 0;
      const walkDist = Number(t0.walking_distance) || 0;
      const describeTransit = (tr) => {
        const legs = [];
        for (const seg of tr.segments || []) {
          const line = seg?.bus?.buslines?.[0];
          if (line?.name) {
            const cleanName = String(line.name).replace(/\([^)]*\)/g, '').trim();
            const dep = line.departure_stop?.name || '';
            const arr = line.arrival_stop?.name || '';
            const stops = line.via_num ? `(${Number(line.via_num) + 1}站)` : '';
            legs.push(`${cleanName}${dep && arr ? ` ${dep}→${arr}` : ''}${stops}`);
          } else if (seg?.railway?.name) {
            legs.push(`${seg.railway.name} ${seg.railway.departure_stop?.name || ''}→${seg.railway.arrival_stop?.name || ''}`.trim());
          }
        }
        return legs;
      };
      const legs0 = describeTransit(t0);
      const steps = transits.map((tr, i) => {
        const ls = describeTransit(tr);
        const c = Number(tr.cost) > 0 ? ` · ${Math.round(Number(tr.cost))}元` : '';
        return `方案${i + 1}：${formatDurationMinutes(tr.duration)}${c}${ls.length ? `（${ls.join(' → ')}）` : ''}`;
      });
      const link = buildAmapDeepLinks({
        originName: orig.name, originLng: orig.lng, originLat: orig.lat,
        destName: dest.name, destLng: dest.lng, destLat: dest.lat, mode: 'transit',
      });
      const parts = [formatDurationMinutes(dur), formatMeters(dist)];
      if (cost > 0) parts.push(`票价约 ${Math.round(cost)} 元`);
      if (walkDist > 0) parts.push(`步行 ${formatMeters(walkDist)}`);
      if (legs0.length > 0) parts.push(legs0.join(' → '));
      return {
        mode: 'transit',
        label: '公交 / 地铁',
        distanceMeters: dist,
        durationSeconds: dur,
        transitCostYuan: cost > 0 ? Math.round(cost) : undefined,
        summary: parts.join(' · '),
        steps,
        deepLinkUrl: link.deepLinkUrl,
        fallbackUrl: link.fallbackUrl,
      };
    })());
  }

  if (wantedModes.includes('bicycling') && crowDist <= 30_000) {
    tasks.push((async () => {
      const data = await amapGet('/v4/direction/bicycling', {
        origin: originStr,
        destination: destStr,
      }, apiKey);
      if (data.errcode !== 0) throw new Error(data.errmsg || '骑行路线查询失败');
      const p0 = data?.data?.paths?.[0];
      if (!p0) return null;
      const dist = Number(p0.distance) || 0;
      const dur = Number(p0.duration) || 0;
      const link = buildAmapDeepLinks({
        originName: orig.name, originLng: orig.lng, originLat: orig.lat,
        destName: dest.name, destLng: dest.lng, destLat: dest.lat, mode: 'bicycling',
      });
      return {
        mode: 'bicycling',
        label: '骑行',
        distanceMeters: dist,
        durationSeconds: dur,
        summary: `${formatDurationMinutes(dur)} · ${formatMeters(dist)}`,
        deepLinkUrl: link.deepLinkUrl,
        fallbackUrl: link.fallbackUrl,
      };
    })());
  }

  if (wantedModes.includes('walking') && crowDist <= 15_000) {
    tasks.push((async () => {
      const data = await amapGet('/v3/direction/walking', {
        origin: originStr,
        destination: destStr,
      }, apiKey);
      if (data.status !== '1') throw new Error(translateAmapError(data.infocode, data.info));
      const p0 = data?.route?.paths?.[0];
      if (!p0) return null;
      const dist = Number(p0.distance) || 0;
      const dur = Number(p0.duration) || 0;
      const link = buildAmapDeepLinks({
        originName: orig.name, originLng: orig.lng, originLat: orig.lat,
        destName: dest.name, destLng: dest.lng, destLat: dest.lat, mode: 'walking',
      });
      return {
        mode: 'walking',
        label: '步行',
        distanceMeters: dist,
        durationSeconds: dur,
        summary: `${formatDurationMinutes(dur)} · ${formatMeters(dist)}`,
        deepLinkUrl: link.deepLinkUrl,
        fallbackUrl: link.fallbackUrl,
      };
    })());
  }

  const settled = await Promise.allSettled(tasks);
  const routes = settled
    .filter((s) => s.status === 'fulfilled' && s.value)
    .map((s) => s.value);

  const summaryLines = [
    `起点：${orig.name}（${orig.lat.toFixed(5)}, ${orig.lng.toFixed(5)}）`,
    `终点：${dest.name}${dest.address ? `（${dest.address}）` : ''}（${dest.lat.toFixed(5)}, ${dest.lng.toFixed(5)}）`,
    ...routes.map((r) => `- ${r.label}：${r.summary}`),
  ];

  return {
    ok: routes.length > 0,
    configured: true,
    kind: 'route',
    originName: orig.name,
    originLat: orig.lat,
    originLng: orig.lng,
    destinationName: dest.name,
    destinationAddress: dest.address,
    destinationLat: dest.lat,
    destinationLng: dest.lng,
    city: dest.city || orig.city,
    routes,
    summaryText: summaryLines.join('\n'),
    ...(routes.length === 0 ? { error: '暂未规划出可行路线，可点击跳转高德查看' } : {}),
  };
}

export async function amapSearchPoi({ keywords, location, city, radius = 3000, apiKey }) {
  const kw = String(keywords || '').trim() || '美食';
  let data;
  if (location && Number.isFinite(Number(location.lat)) && Number.isFinite(Number(location.lng))) {
    data = await amapGet('/v3/place/around', {
      location: `${Number(location.lng).toFixed(6)},${Number(location.lat).toFixed(6)}`,
      keywords: kw,
      radius: String(Math.min(20000, Math.max(500, Number(radius) || 3000))),
      sortrule: 'weight',
      offset: '6',
      extensions: 'all',
    }, apiKey);
  } else {
    const params = {
      keywords: kw,
      offset: '6',
      extensions: 'all',
    };
    if (city) params.city = city;
    data = await amapGet('/v3/place/text', params, apiKey);
  }
  if (data.status !== '1') {
    throw new Error(translateAmapError(data.infocode, data.info));
  }
  const pois = (Array.isArray(data.pois) ? data.pois : []).slice(0, 6).map((p) => {
    const ll = parseLngLatStr(p.location);
    const link = buildAmapDeepLinks({
      originLng: location?.lng, originLat: location?.lat, originName: '当前位置',
      destName: p.name, destLng: ll?.lng, destLat: ll?.lat, mode: 'walking',
    });
    const rating = typeof p?.biz_ext?.rating === 'string' && p.biz_ext.rating ? p.biz_ext.rating : undefined;
    const cost = typeof p?.biz_ext?.cost === 'string' && p.biz_ext.cost ? p.biz_ext.cost : undefined;
    const dist = Number(p.distance);
    return {
      name: String(p.name || kw).trim(),
      address: String(typeof p.address === 'string' ? p.address : `${p.cityname || ''}${p.adname || ''}`).trim(),
      distanceMeters: Number.isFinite(dist) && dist > 0 ? Math.round(dist) : undefined,
      rating,
      cost,
      tel: typeof p.tel === 'string' && p.tel ? p.tel : undefined,
      lat: ll?.lat,
      lng: ll?.lng,
      deepLinkUrl: link.deepLinkUrl,
      fallbackUrl: link.fallbackUrl,
    };
  });

  const summaryLines = pois.map((p, i) => {
    const meta = [
      p.distanceMeters ? formatMeters(p.distanceMeters) : '',
      p.rating ? `评分 ${p.rating}` : '',
      p.cost ? `人均 ¥${p.cost}` : '',
    ].filter(Boolean).join(' · ');
    return `${i + 1}. ${p.name}${meta ? `（${meta}）` : ''} — ${p.address}`;
  });

  return {
    ok: true,
    configured: true,
    kind: 'poi',
    city: city || undefined,
    pois,
    summaryText: summaryLines.length > 0 ? summaryLines.join('\n') : `附近暂未找到「${kw}」`,
  };
}

export async function amapWeather({ city, location, apiKey }) {
  let adcode = '';
  let labelCity = String(city || '').trim();
  if (location && Number.isFinite(Number(location.lat)) && Number.isFinite(Number(location.lng))) {
    try {
      const r = await amapRegeo(location.lng, location.lat, apiKey);
      adcode = r.adcode;
      labelCity = labelCity || r.city || r.district;
    } catch {}
  }
  if (!adcode && labelCity) {
    const place = await amapResolvePlace(labelCity, '', apiKey);
    adcode = place?.adcode || labelCity;
    labelCity = place?.city || labelCity;
  }
  if (!adcode) {
    throw new Error('缺少城市或定位信息');
  }
  const [liveRes, forecastRes] = await Promise.allSettled([
    amapGet('/v3/weather/weatherInfo', { city: adcode, extensions: 'base' }, apiKey),
    amapGet('/v3/weather/weatherInfo', { city: adcode, extensions: 'all' }, apiKey),
  ]);
  const lines = [];
  let now = null;
  let forecast3d = [];
  if (liveRes.status === 'fulfilled' && liveRes.value?.status === '1') {
    const l = liveRes.value?.lives?.[0];
    if (l) {
      labelCity = labelCity || `${l.city}`;
      now = {
        text: l.weather || '',
        temp: Number.isFinite(Number(l.temperature)) ? Math.round(Number(l.temperature)) : l.temperature,
        windDir: l.winddirection ? `${l.winddirection}风` : '',
        windScale: l.windpower || '',
        humidity: Number.isFinite(Number(l.humidity)) ? Math.round(Number(l.humidity)) : l.humidity,
      };
      lines.push(`实时天气（${l.province}${l.city}）：${l.weather}，${l.temperature}°C，${l.winddirection}风 ${l.windpower}级，湿度 ${l.humidity}%`);
    }
  }
  if (forecastRes.status === 'fulfilled' && forecastRes.value?.status === '1') {
    const casts = forecastRes.value?.forecasts?.[0]?.casts || [];
    forecast3d = casts.slice(0, 3).map((c) => ({
      fxDate: c.date,
      textDay: c.dayweather || '',
      textNight: c.nightweather || '',
      tempMin: Number.isFinite(Number(c.nighttemp)) ? Math.round(Number(c.nighttemp)) : c.nighttemp,
      tempMax: Number.isFinite(Number(c.daytemp)) ? Math.round(Number(c.daytemp)) : c.daytemp,
    }));
    for (const c of casts.slice(0, 3)) {
      lines.push(`- ${c.date}：白天 ${c.dayweather} / 夜间 ${c.nightweather}，${c.nighttemp}~${c.daytemp}°C`);
    }
  }
  const weatherSummary = lines.join('\n');
  return {
    ok: lines.length > 0,
    configured: true,
    kind: 'weather',
    city: labelCity,
    now,
    forecast3d,
    weatherSummary,
    summaryText: weatherSummary || '暂无天气数据',
  };
}

export function cleanPlacePhrase(raw) {
  return String(raw || '')
    .trim()
    .replace(/^(一下|下|帮我|请问|我想|我要|现在|明天|今天|待会|一会|查一下|看看|查查|算一下|规划一下|规划|去|到|从)+/, '')
    .replace(/(怎么走|怎么去|如何去|如何走|路线规划|路线|导航|最[快近省]|要多久|多久|多远|距离|打车多少钱|打车费|坐什么车|坐地铁|坐公交|打车还是地铁|还是地铁|还是打车|还是公交|骑行|步行|驾车|的路线|吧|呀|啊|呢|嘛|\?|？|。|，|,)+$/g, '')
    .replace(/[「」『』“”"'‘’]/g, '')
    .trim()
    .slice(0, 40);
}

export function parseAmapIntent(text) {
  const s = String(text || '').trim();
  if (!s) return null;

  // 1. Explicit from A to B
  const mFromTo = s.match(/从\s*([^，。,;\n去到]{1,30}?)\s*(?:到|去|前往|出发去|出发到)\s*([^，。,;\n]{1,40})/);
  if (mFromTo) {
    const origin = cleanPlacePhrase(mFromTo[1]);
    const destination = cleanPlacePhrase(mFromTo[2]);
    if (destination) return { kind: 'route', origin, destination };
  }

  // 2. A到B怎么走 / 路线 / 多久 / 多远
  const mAB = s.match(/([^，。,;\n]{1,25}?)\s*(?:到|去)\s*([^，。,;\n]{1,30}?)\s*(?:怎么走|怎么去|路线|多久|多远|打车|地铁|公交|骑行|步行|驾车|导航)/);
  if (mAB) {
    const rawA = cleanPlacePhrase(mAB[1]);
    const destination = cleanPlacePhrase(mAB[2]);
    const isFillerA = !rawA || /^(帮我|请问|我想|我要|明天|今天|现在|待会|去|规划|查|看|算)$/.test(rawA);
    if (destination) {
      return { kind: 'route', origin: isFillerA ? '' : rawA, destination };
    }
  }

  // 3. Plan/go to B
  const mPlan = s.match(/(?:帮我|请)?(?:规划|查|看|算|导航|怎么)?(?:去|到|前往)\s*([^，。,;\n]{1,35})/);
  if (mPlan && /(路线|怎么走|怎么去|导航|多久|多远|坐什么车|打车|地铁|公交|骑行|步行|驾车)/.test(s)) {
    const destination = cleanPlacePhrase(mPlan[1]);
    if (destination) return { kind: 'route', origin: '', destination };
  }

  // 4. Nearby POI
  const mPoi = s.match(/(?:附近|周边|离我最近)(?:有|有什么|有哪些|找|查|推荐|哪家|哪个)?(?:的)?\s*([^，。,;\n？?]{1,24})/);
  if (mPoi) {
    const kw = cleanPlacePhrase(mPoi[1]).replace(/^(好的|好吃的|不错的|便宜的)+/, '').trim() || '美食';
    return { kind: 'poi', keywords: kw };
  }

  // 5. Weather
  if (/天气|下雨|气温|冷不冷|热不热/.test(s)) {
    const mCity = s.match(/([^\s，。,;\n]{2,8}?)(?:明天|今天|后天|这周|现在)?(?:的)?(?:天气|会不会下雨|下雨吗|气温)/);
    const cityGuess = mCity ? cleanPlacePhrase(mCity[1]).replace(/^(今天|明天|后天|现在|这周|查|看|问)$/, '') : '';
    return { kind: 'weather', city: cityGuess };
  }

  return null;
}

export async function amapAutoResolve({ text, location, defaultCity }) {
  const cfg = await getAmapConfig();
  const normLoc = normalizeIncomingLocation(location);
  const city = String(defaultCity || cfg.defaultCity || '').trim();

  if (normLoc) {
    let enriched = normLoc;
    if (cfg.enabled && cfg.apiKey) {
      try {
        const regeo = await amapRegeo(normLoc.lng, normLoc.lat, cfg.apiKey);
        enriched = { ...normLoc, ...regeo };
      } catch {}
    }
    await saveLocationContext(enriched).catch(() => {});
  }

  const intent = parseAmapIntent(text);
  if (!cfg.enabled || !cfg.apiKey) {
    return {
      ok: false,
      configured: false,
      kind: 'fallback',
      destinationName: intent?.kind === 'route' ? intent.destination : undefined,
      error: cfg.enabled ? '未配置高德 Web 服务 Key' : '高德地图连接器已关闭',
    };
  }

  if (!intent) {
    return {
      ok: false,
      configured: true,
      kind: 'fallback',
      error: '未识别到明确的路线、周边或天气查询',
    };
  }

  const effectiveLoc = normLoc || (await readJsonFile(LOCATION_CONTEXT_PATH, null));
  const locIsFresh = effectiveLoc && Number.isFinite(Number(effectiveLoc.lat)) && Number.isFinite(Number(effectiveLoc.lng))
    && (normLoc || Date.now() - Number(effectiveLoc.updatedAt || effectiveLoc.timestamp || 0) <= 6 * 3600_000);
  const usableLoc = locIsFresh ? { lat: Number(effectiveLoc.lat), lng: Number(effectiveLoc.lng), name: effectiveLoc.formattedAddress || '当前位置' } : null;

  if (intent.kind === 'route') {
    return amapPlanRoute({
      origin: intent.origin || undefined,
      originCoords: !intent.origin && usableLoc ? usableLoc : undefined,
      destination: intent.destination,
      city,
      apiKey: cfg.apiKey,
    });
  }

  if (intent.kind === 'poi') {
    return amapSearchPoi({
      keywords: intent.keywords,
      location: usableLoc || undefined,
      city: city || effectiveLoc?.city || '',
      apiKey: cfg.apiKey,
    });
  }

  if (intent.kind === 'weather') {
    const qwConn = await getConnectorById('qweather');
    if (qwConn && qwConn.access !== 'off' && qwConn.config?.apiKey) {
      const qw = await queryQWeather({
        apiKey: qwConn.config.apiKey,
        apiHost: qwConn.config.apiHost,
        city: intent.city || qwConn.config.defaultCity || city || effectiveLoc?.city || '',
        location: !intent.city && usableLoc ? usableLoc : null,
        curlFetchOnce,
      }).catch(() => null);
      if (qw?.ok) return qw;
    }
    return amapWeather({
      city: intent.city || city || effectiveLoc?.city || '',
      location: !intent.city && usableLoc ? usableLoc : undefined,
      apiKey: cfg.apiKey,
    });
  }

  return { ok: false, configured: true, kind: 'fallback' };
}
