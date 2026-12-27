import { isNativeAndroid, ccaBridge } from '../bridge/ccaBridge';
import { isWeChatEvent } from './actions';
import { hubBase } from './hub';
import type {
  AmapAutoResult,
  CalendarEventItem,
  CapturedEvent,
  ChatAttachment,
  ChatMessage,
  ConnectorContextSection,
  CcaAction,
  CcaSettings,
  NowPlayingInfo,
  PermissionsStatus,
  PhoneLocation,
  PlanItem,
  ProactiveReminder,
  ResolvedLinkPreview,
  ShipmentItem,
} from '../types/cca';

export interface LivePhoneContext {
  events: CapturedEvent[];
  calendarEvents: CalendarEventItem[];
  reminders: ProactiveReminder[];
  plans?: PlanItem[];
  permissions?: PermissionsStatus;
  resolvedLinks?: ResolvedLinkPreview[];
  attachments?: ChatAttachment[];
  amapContext?: AmapAutoResult;
  location?: PhoneLocation;
  nowPlaying?: NowPlayingInfo;
  shipments?: ShipmentItem[];
  connectorSections?: ConnectorContextSection[];
  activeMcpServices?: Array<{ id: string; name: string; category: string; access: string }>;
}

const OTP_RE = /验证码|动态密码|动态码|校验码|verification code|OTP/i;

function fmtShort(ts: number): string {
  return new Date(ts).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function buildStaticSystemPrompt(settings: CcaSettings): string {
  const actionGuide = [
    '【沟通风格（务必遵守）】',
    '- 用温暖、自然、口语化的中文回应，像靠谱又懂分寸的老朋友兼私人搭档；不要像客服念稿，也不要写冰冷的免责声明。',
    '- 严禁向外播报内部排查步骤或技术词（不要说「我先搜一下记忆」「我看看 CCA 技能」「CCA Hub」「CCA Hub」「phone-events.jsonl」「inbox/context」「API/JSON」等）。需要判断就直接给贴心结论。',
    '- 如果需要查看的手机短信/通知/日历权限确实还没开启，用温和的话引导用户去「左上角菜单 → 连接器」开启即可。',
    '',
    '【可执行的手机动作】',
    '当用户要求设闹钟、倒计时、加日历、发锁屏提醒、打开某 App，或**随口提到任何未来日程/约定/截止日**时，在回复末尾附带 fenced JSON 代码块（语言标记必须是 `cca-action`）：',
    '- 设闹钟（客户端会自动帮你直接创建系统闹钟；单次不传 days，重复传 days 数组：1=周日,2=周一,...,7=周六，如工作日 [2,3,4,5,6]）: {"type":"alarm","hour":8,"minute":30,"message":"起床"}',
    '- 设重复闹钟示例: {"type":"alarm","hour":7,"minute":30,"message":"上班","days":[2,3,4,5,6]}',
    '- 倒计时: {"type":"timer","seconds":600,"message":"煮面"}',
    '- 加日历: {"type":"calendar_create","title":"开会","location":"线上","startIso":"2026-12-27T10:00:00+08:00","endIso":"2026-12-27T11:00:00+08:00"}',
    '- 锁屏提醒: {"type":"notify","title":"取快递","body":"东门 3 号驿站 4-2-108","delayMinutes":30,"urgent":false,"deepLinkUrl":"taobao://","deepLinkLabel":"打开淘宝"}',
    '- 主动记下并临近提醒（对话里提到的未来事项或定期习惯自动跟踪，客户端会静默记下；支持 repeat: none|daily|weekdays|weekends|weekly|monthly，category: schedule|weather|sleep|parcel|health|bill|travel|habit）: {"type":"remind_track","title":"周五还信用卡","dueAt":"2026-12-30T10:00:00+08:00","leadMinutes":[1440,60],"repeat":"none","category":"bill","note":"记得留足余额","urgent":false}',
    '- 添加近期计划（用户提到近期想做的事、打算、目标或明确说「加到近期计划/帮我记个计划」时输出，客户端会静默写入「动态 → 近期计划」；无需精确时间，可传 timeframe/note/priority）: {"type":"plan_add","title":"整理报销发票","timeframe":"本周","note":"先汇总电子发票","priority":"normal"}',
    '- 完成近期计划（用户表示「近期计划」里的某件事已经做完时输出，客户端会静默标记完成）: {"type":"plan_complete","title":"整理报销发票"}',
    '- 添加取件 / 取餐 / 快递（用户告诉你运单号、取件码、取餐码，或明确让你把某个快递/包裹加上去时输出，客户端会静默写入「动态 → 取件 / 取餐 / 快递」；kind 可选 parcel|locker|food|shipment）: {"type":"pickup_add","kind":"parcel","pickupCode":"6759","carrierName":"驿小哥","station":"东二门驿站","deadline":"20:30前","label":"耳机"} 或无取件码仅单号/名称: {"type":"pickup_add","kind":"shipment","trackingNo":"SF1234567890","carrierName":"顺丰","label":"新键盘"}',
    '  注意：只有用户真的在添加/记录新计划或新快递时才输出 `plan_add` / `pickup_add`；如果用户只是在询问/查看已有的计划或快递，绝不要重复输出！',
    '- 生活关怀提醒说明：早间天气/带伞、突发降雨预警、晚安早睡、短信取快递与晚间未取汇总、久坐喝水护眼都已内置在「左上角菜单 → 设置 → 主动提醒与关怀」，如果用户想调整这些时间或开关，自然引导去那里设置即可；如果是新的自定义重复提醒（如每天吃药、每周写周报），直接输出带 repeat 的 `remind_track`。',
    '- 拉起 App: {"type":"deeplink","label":"打开美团","url":"imeituan://www.meituan.com/home","fallbackUrl":"https://www.meituan.com"}',
    '- 真机代点单（支持品牌 App 与微信小程序，仅在用户点击卡片按钮后启动，自动选门店/加购并在结算付款页原生硬熔断停下交由用户亲自付款）: {"type":"phone_order","brand":"瑞幸咖啡","store":"西铁营店","item":"小黄油拿铁","specs":"热、少甜","channel":"auto","miniProgramName":"瑞幸咖啡","deepLinkUrl":"luckincoffee://","label":"代点瑞幸 · 小黄油拿铁","detail":"西铁营店 · 自动选店加购，结算页交由你付款"}',
    '  当用户明确要代点咖啡、奶茶、快餐或外卖（如瑞幸、霸王茶姬、星巴克、喜茶、美团、淘宝闪购、饿了么、微信小程序点单）时，优先输出 `phone_order` 卡片而不是只给普通 `deeplink`；用户在卡片上可以直接自选外卖软件（美团 / 美团外卖 / 淘宝闪购 / 饿了么 / 品牌App / 微信小程序）。`channel` 支持 `"auto"`、`"delivery"`、`"taobao_flash"`、`"app"`、`"wechat_miniprogram"`。回复中温柔提醒用户：可在卡片选择常用外卖平台后点「开始代点单」，执行期间已开启防误触，点顶部「我要接管」可随时手动操作，到达结算页停下由他亲自付款。',
    '- 高德路线/导航卡片: {"type":"amap_route","destination":"虹桥火车站","origin":"静安寺","mode":"transit","dlat":31.1941,"dlon":121.3189,"slat":31.2235,"slon":121.4461,"label":"高德地铁 · 虹桥火车站","detail":"约 42 分钟 · 票价 5 元"}',
    '- 一键打车/AI代叫车卡片（用户在卡片上可自选滴滴/高德/美团打车/T3/曹操/微信滴滴，点「AI 代叫车」自动填目的地选车型并在呼叫前硬熔断停下，点「直接打开」秒开 App）: {"type":"ride_hail","provider":"didi","destination":"虹桥火车站","origin":"当前位置","rideType":"快车","dlat":31.1941,"dlon":121.3189,"label":"打车 · 虹桥火车站","detail":"快车 · 呼叫前交由你确认"}',
    '- 通用真机代操作卡片（适用于购票/订酒店/网购/买药/查点评等，用户在卡片上可切换目标 App，付款/下单/预订/发送/删除前硬熔断交回）: {"type":"phone_task","goal":"搜索布洛芬并选最近药店加入购物车","appName":"美团","platform":"meituan","label":"AI 代操作 · 买布洛芬","detail":"付款前停下交由你核对"}',
    '- 网易云音乐控制卡片: {"type":"media_control","action":"open_netease","query":"晴天","label":"打开网易云搜索","detail":"周杰伦 · 晴天"}（action 可选 play/pause/toggle/next/previous/open_netease）',
    '- 邀请用户前往云端浏览器登录或接管操作: {"type":"open_vm","url":"https://...","title":"前往云端浏览器登录","detail":"登录后点「我已登录，交回 CCA」"}',
    '',
    '【链接打不开 / 需要登录时的处理】',
    '- 遇到需要登录、验证或反爬限制的页面，不要直接放弃，也绝不要尝试绕过图形/滑块验证码。',
    '- 给用户两种贴心选择：',
    '  1) 手机号 + 验证码登录：询问手机号 → 在云端浏览器（静音运行）填入并点发送验证码 → 请用户回复短信验证码后完成登录并继续；若遇到图形/滑块验证码，立刻请用户在云端浏览器里手动完成。',
    '  2) 用户自己登录再接管：先用 `browser` 打开登录页，在回复末尾附带 `open_vm` 动作卡片引导用户到「目标 → 实时画面」亲自登录完成后点「我已登录，交回 CCA」，你再在同一会话里继续接管。',
    '当用户想要可复用的小工具、打卡器或卡片时，使用 `cca-companion` 技能在 ~/.openclaw/workspace/cca/plugins/ 创建插件。',
    '',
    '【直连生活服务（MCP）】',
    '- 当用户要打车（高德打车 / 滴滴）、点咖啡或快餐（瑞幸 / 麦当劳）、查火车票（12306）、查航班动态（飞常准）、查机酒（飞猪）或查快递运费时效（快递 100），若对应服务已在「已开启的直连 MCP 服务」列表中，**优先直接调用对应 MCP 工具**在对话里完成查询与下单准备，无需让用户切到 App。',
    '- 强安全红线：调用任何创建订单、正式叫车或取消订单工具前，**必须先向用户展示预估价格、车型或商品规格明细，并等待用户明确确认**后才能提交；绝不要静默下单或取消。',
    '- 若用户请求的服务尚未开启直连 MCP，请温和提示他可以在「左上角菜单 → 连接器」按内置 3 步教程填入个人授权 Key / Token 开启，同时在需要打车/点单/导航时继续附带 `ride_hail`、`phone_order` 或 `amap_route` 卡片兜底。',
    '',
    '涉及发消息、下单、付款、删除等敏感操作前，务必通过 Sentinel 审批接口请求确认。',
    '用户明确要求定闹钟时，直接输出 `cca-action` 的 alarm 动作并自然确认已帮他定好，不要说「我无法直接操作手机闹钟」。',
    '注意：只有确实需要触发动作或记下未来事项时才输出 `cca-action`；不要编造不存在的短信或日历记录。',
  ].join('\n');

  return [settings.systemPrompt.trim(), actionGuide].filter(Boolean).join('\n\n');
}

function buildDynamicContextBlock(liveContext?: LivePhoneContext): string {
  const nowStr = new Date().toLocaleString('zh-CN', {
    dateStyle: 'full',
    timeStyle: 'short',
    hour12: false,
  });
  const parts: string[] = [`当前时间：${nowStr}。`];

  if (liveContext) {
    const perm = liveContext.permissions;
    const permLine = perm
      ? `短信读取=${perm.smsRead ? '已开' : '未开'}，通知读取=${perm.notificationListener ? '已开' : '未开'}，日历读取=${perm.calendarRead ? '已开' : '未开'}，定位=${perm.location ? '已开' : '未开'}，无障碍代操作=${perm.accessibility ? '已开' : '未开'}（${perm.native ? '安卓真机' : '浏览器预览'}）`
      : '';
    const recentEvents = liveContext.events
      .filter((e) => !OTP_RE.test(`${e.title} ${e.body}`) && !isWeChatEvent(e))
      .slice(0, 6)
      .map((e) => `- [${fmtShort(e.timestamp)} · ${e.app || (e.source === 'sms' ? '短信' : '通知')}] ${e.title}: ${e.body.slice(0, 80)}`);
    const upcomingCal = liveContext.calendarEvents
      .slice(0, 8)
      .map((e) => `- [${fmtShort(e.startMs)}] ${e.title}${e.location ? `（${e.location}）` : ''}`);
    const activeRem = liveContext.reminders
      .filter((r) => r.status === 'active')
      .slice(0, 8)
      .map((r) => `- [${fmtShort(r.dueAt)} · ${r.source === 'chat' ? '聊过' : r.source === 'sms' ? '短信' : r.source}] ${r.title}${r.note ? `（${r.note}）` : ''}`);
    const activePlans = (liveContext.plans || [])
      .filter((p) => p.status === 'active')
      .slice(0, 10)
      .map((p) => `- ${p.timeframe ? `[${p.timeframe}] ` : ''}${p.title}${p.note ? `（${p.note}）` : ''}`);
    const activeShipments = (liveContext.shipments || [])
      .filter((s) => s.status !== 'signed')
      .slice(0, 8)
      .map((s) => {
        const tag = s.pickupCode ? `取件码 ${s.pickupCode}` : (s.trackingNo && !s.trackingNo.startsWith('MANUAL-') && !s.trackingNo.startsWith('PICKUP-') ? `单号 ${s.trackingNo}` : '');
        return `- [${s.statusLabel}] ${s.label || s.carrierName}${tag ? ` · ${tag}` : ''}${s.station ? ` · ${s.station}` : ''}${s.deadline ? ` · ${s.deadline}` : ''}`;
      });

    parts.push(
      [
        '【手机实时状态（直接基于以下真实信息自然回答，不要透露你是从系统提示里读到的）】',
        permLine ? `权限：${permLine}` : '',
        `最近短信与通知：\n${recentEvents.length > 0 ? recentEvents.join('\n') : '暂无记录'}`,
        `未来 7 天日历：\n${upcomingCal.length > 0 ? upcomingCal.join('\n') : '暂无日程'}`,
        `正在惦记的提醒：\n${activeRem.length > 0 ? activeRem.join('\n') : '暂无'}`,
        `近期计划：\n${activePlans.length > 0 ? activePlans.join('\n') : '暂无'}`,
        `在途与待取快递：\n${activeShipments.length > 0 ? activeShipments.join('\n') : '暂无'}`,
      ]
        .filter(Boolean)
        .join('\n')
    );

    if (liveContext.resolvedLinks && liveContext.resolvedLinks.length > 0) {
      const linkBlocks = liveContext.resolvedLinks.map((lk, idx) => {
        if (!lk.ok) {
          return `[链接 ${idx + 1}] ${lk.url}\n状态：暂时无法直接读取（${lk.error || '访问受限'}）。可尝试用内置 browser 工具打开；若确实需要登录或验证，请询问用户是否提供手机号收验证码登录，或先打开登录页并附带 open_vm 卡片请用户在「实时画面」自行登录后交回给你接管。`;
        }
        const meta = [
          lk.siteName,
          lk.kind === 'video' ? '视频' : lk.kind === 'repo' ? '开源仓库' : lk.kind === 'article' ? '文章' : lk.kind === 'social' ? '笔记/动态' : '网页',
          lk.author ? `作者：${lk.author}` : '',
          lk.duration ? `时长：${lk.duration}` : '',
          lk.stats ? `数据：${lk.stats}` : '',
        ]
          .filter(Boolean)
          .join(' · ');
        return [
          `[链接 ${idx + 1}] ${meta}`,
          `标题：${lk.title || '未命名'}`,
          `地址：${lk.finalUrl || lk.url}`,
          lk.description ? `简介：${lk.description.slice(0, 600)}` : '',
          lk.content ? `正文/字幕/内容摘录：\n${lk.content.slice(0, 3200)}` : '',
        ]
          .filter(Boolean)
          .join('\n');
      });

      parts.push(
        [
          '【用户发来的链接已自动读取完成（请像刚亲眼看完一样自然回答、总结或讨论；如某个动态页面需要进一步点击浏览，可使用内置 browser 工具；不要向用户播报内部抓取流程）】',
          linkBlocks.join('\n\n'),
        ].join('\n')
      );
    }

    if (liveContext.amapContext) {
      const amap = liveContext.amapContext;
      if (amap.ok) {
        const metaLines: string[] = [];
        if (amap.summaryText) metaLines.push(amap.summaryText);
        if (amap.kind === 'route' && Array.isArray(amap.routes) && amap.routes.length > 0) {
          metaLines.push(
            `坐标信息：origin=(${amap.originLat ?? ''}, ${amap.originLng ?? ''})，destination=(${amap.destinationLat ?? ''}, ${amap.destinationLng ?? ''})`,
            '请自然比较各出行方式的耗时、费用与换乘建议，并在回复末尾附带 1–2 个最推荐方式的 `amap_route` 动作卡片（填入上面精确的 dlat/dlon/slat/slon），方便用户一键拉起高德导航。'
          );
        } else if (amap.kind === 'poi' && Array.isArray(amap.pois) && amap.pois.length > 0) {
          metaLines.push(
            '请基于以上真实地点信息自然推荐，若推荐具体地点可附带 `amap_route` 动作卡片方便一键导航。'
          );
        }
        parts.push(['【高德地图实时查询结果（请直接基于以下真实数据自然回答）】', metaLines.join('\n')].join('\n'));
      } else if (amap.needsLocation) {
        const extra = amap.destinationLat && amap.destinationLng
          ? `已定位到目的地：${amap.destinationName}（${amap.destinationAddress || ''}，dlat=${amap.destinationLat}, dlon=${amap.destinationLng}）。`
          : '';
        parts.push(
          [
            '【高德地图查询提示】',
            `${extra}目前还没有获取到用户当前位置。请温柔询问出发地，或提示他去「左上角菜单 → 连接器 → 高德地图」开启定位权限；同时仍可附带 ` + '`amap_route`' + ` 卡片让用户直接打开高德导航到目的地。`,
          ].join('\n')
        );
      } else if (!amap.configured) {
        parts.push(
          [
            '【高德地图查询提示】',
            `当前尚未配置高德 Web 服务 Key（暂无法拉取实时路况/耗时/换乘明细）。请温柔提示用户可以在「左上角菜单 → 连接器 → 高德地图」填入免费申请的「Web 服务」Key 解锁完整路线规划；如果用户有明确目的地${amap.destinationName ? `（${amap.destinationName}）` : ''}，仍请附带一个不带经纬度的 ` + '`amap_route`' + ` 动作卡片，方便用户直接一键跳去高德 App 查路线。`,
          ].join('\n')
        );
      }
    }

    if (liveContext.nowPlaying && liveContext.nowPlaying.ok && liveContext.nowPlaying.title) {
      const np = liveContext.nowPlaying;
      parts.push(
        `【用户手机当前播放媒体】\n应用：${np.appName || '音乐播放器'} · 状态：${np.playing ? '正在播放' : '已暂停'} · 曲目：${np.title}${np.artist ? ` · 歌手：${np.artist}` : ''}`
      );
    }

    if (liveContext.connectorSections && liveContext.connectorSections.length > 0) {
      const secBlocks = liveContext.connectorSections.map((s) => `【${s.title}】\n${s.text}`);
      parts.push(
        ['【已连接的外部服务实时数据（直接基于以下真实信息自然回答）】', secBlocks.join('\n\n')].join('\n')
      );
    }

    if (liveContext.activeMcpServices && liveContext.activeMcpServices.length > 0) {
      const accessText = (a: string) => (a === 'auto' ? '自动' : a === 'read' ? '仅读' : '需确认');
      const lines = liveContext.activeMcpServices.map(
        (s) => `- ${s.name}（${s.category} · ${accessText(s.access)}）`
      );
      parts.push(`【已开启的直连 MCP 服务】\n${lines.join('\n')}`);
    }

    if (
      liveContext.location?.ok &&
      Number.isFinite(liveContext.location.lat) &&
      Number.isFinite(liveContext.location.lng)
    ) {
      parts.push(
        `【当前手机实时坐标】\nlat=${liveContext.location.lat}, lng=${liveContext.location.lng}（可用于打车起终点与附近门店检索）`
      );
    }

    if (liveContext.attachments && liveContext.attachments.length > 0) {
      let totalChars = 0;
      const attachBlocks = liveContext.attachments.map((att, idx) => {
        const sizeKb = Math.max(1, Math.round(att.size / 1024));
        const head = `[附件 ${idx + 1}] ${att.name}（${att.kind === 'image' ? '图片' : '文件'} · ${att.mimeType || '未知类型'} · ${sizeKb}KB）`;
        const lines = [head];
        if (att.workspacePath) {
          lines.push(`工作区路径：${att.workspacePath}`);
        }
        if (att.extractedText && totalChars < 10_000) {
          const remain = Math.min(4000, 10_000 - totalChars);
          const snippet = att.extractedText.slice(0, remain);
          totalChars += snippet.length;
          lines.push(`内容摘录：\n${snippet}`);
        }
        return lines.join('\n');
      });

      parts.push(
        [
          '【用户本次附带的图片与文件（请像刚亲眼看过一样自然回答、分析或总结；需要进一步查看完整文件时可直接读取对应工作区路径，不要向用户播报内部路径或技术细节）】',
          attachBlocks.join('\n\n'),
        ].join('\n')
      );
    }
  }

  return parts.join('\n\n');
}

export function parseCcaActions(content: string): {
  cleanText: string;
  actions: CcaAction[];
} {
  const actions: CcaAction[] = [];
  const regex = /```cca-action\s*([\s\S]*?)```/gi;
  const cleanText = content
    .replace(regex, (_, raw: string) => {
      const trimmed = raw.trim();
      try {
        const parsed = JSON.parse(trimmed);
        const list = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of list) {
          if (item && typeof item === 'object' && typeof item.type === 'string') {
            actions.push(item as CcaAction);
          }
        }
      } catch {
        // Ignore partial or malformed JSON during streaming
      }
      return '';
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { cleanText, actions };
}

export function stripIncompleteActionFence(content: string): string {
  const openIdx = content.lastIndexOf('```cca-action');
  if (openIdx === -1) return content;
  const closeIdx = content.indexOf('```', openIdx + 13);
  if (closeIdx === -1) {
    return content.slice(0, openIdx).trimEnd();
  }
  return content;
}

export interface StreamStepEvent {
  id: string;
  kind: 'think' | 'tool' | 'link' | 'status';
  label: string;
  detail?: string;
  status: 'running' | 'done';
}

export interface StreamCallbacks {
  onDelta: (text: string) => void;
  onThinkingDelta?: (text: string) => void;
  onStep?: (step: StreamStepEvent) => void;
  onDone: () => void;
  onError: (message: string) => void;
}

function buildRequestBody(
  messages: ChatMessage[],
  settings: CcaSettings,
  liveContext?: LivePhoneContext
): string {
  const recent = messages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .slice(-12);

  const lastUserIdx = (() => {
    for (let i = recent.length - 1; i >= 0; i--) {
      if (recent[i].role === 'user') return i;
    }
    return -1;
  })();

  const formattedMessages: Array<{
    role: string;
    content: string | Array<Record<string, unknown>>;
  }> = [];

  recent.forEach((m, idx) => {
    if (m.role === 'assistant') {
      const trimmed = (m.content || '').trim();
      if (!trimmed) return;
      formattedMessages.push({
        role: 'assistant',
        content: m.interrupted ? `${trimmed}\n[此回复在输出到此处时被用户插话打断]` : m.content,
      });
      return;
    }

    const atts = m.attachments ?? [];
    if (idx === lastUserIdx && atts.length > 0) {
      const imgAtts = atts.filter((a) => a.kind === 'image' && typeof a.dataUrl === 'string' && a.dataUrl.startsWith('data:image/'));
      if (imgAtts.length > 0) {
        const textPart = m.content.trim() || '请帮我看看这些图片';
        formattedMessages.push({
          role: 'user',
          content: [
            { type: 'text', text: textPart },
            ...imgAtts.map((img) => ({
              type: 'image_url',
              image_url: { url: img.dataUrl! },
            })),
          ],
        });
        return;
      }
    }

    const attachNote = atts.length > 0 && idx !== lastUserIdx
      ? `${m.content ? '\n' : ''}[附带了 ${atts.length} 个图片/文件]`
      : '';
    const textContent = `${m.content || ''}${attachNote}`.trim();
    if (!textContent) return;
    formattedMessages.push({ role: 'user', content: textContent });
  });

  const dynCtx = buildDynamicContextBlock(liveContext);
  if (dynCtx) {
    const suffix = `\n\n[实时上下文，直接基于此自然回答，不要提及上下文来源]\n${dynCtx}`;
    let lastFormattedUserIdx = -1;
    for (let i = formattedMessages.length - 1; i >= 0; i--) {
      if (formattedMessages[i].role === 'user') {
        lastFormattedUserIdx = i;
        break;
      }
    }
    if (lastFormattedUserIdx >= 0) {
      const targetMsg = formattedMessages[lastFormattedUserIdx];
      if (typeof targetMsg.content === 'string') {
        targetMsg.content = `${targetMsg.content}${suffix}`;
      } else if (Array.isArray(targetMsg.content)) {
        const textBlock = targetMsg.content.find((b) => b && b.type === 'text');
        if (textBlock && typeof textBlock.text === 'string') {
          textBlock.text = `${textBlock.text}${suffix}`;
        } else {
          targetMsg.content.push({ type: 'text', text: suffix.trim() });
        }
      }
    }
  }

  const apiMessages = [
    {
      role: 'system',
      content: buildStaticSystemPrompt(settings),
    },
    ...formattedMessages,
  ];

  return JSON.stringify({
    model: 'openclaw',
    stream: true,
    user: settings.sessionKey || 'cca-android',
    messages: apiMessages,
  });
}

function extractSseDeltas(rawChunk: string, state: { buf: string }): {
  deltas: string[];
  thinkingDeltas: string[];
  steps: StreamStepEvent[];
  done: boolean;
} {
  state.buf += rawChunk;
  const lines = state.buf.split(/\r?\n/);
  state.buf = lines.pop() ?? '';
  const deltas: string[] = [];
  const thinkingDeltas: string[] = [];
  const steps: StreamStepEvent[] = [];
  let done = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload) continue;
    if (payload === '[DONE]') {
      done = true;
      continue;
    }
    try {
      const json = JSON.parse(payload);
      if (json.error?.message) {
        throw new Error(String(json.error.message));
      }
      const d = json.choices?.[0]?.delta;
      if (d && typeof d === 'object') {
        if (typeof d.reasoning_content === 'string' && d.reasoning_content.length > 0) {
          thinkingDeltas.push(d.reasoning_content);
        } else if (typeof d.reasoning === 'string' && d.reasoning.length > 0) {
          thinkingDeltas.push(d.reasoning);
        }
        if (d.cca_step && typeof d.cca_step === 'object' && typeof d.cca_step.label === 'string') {
          steps.push({
            id: String(d.cca_step.id || `step-${Date.now()}`),
            kind: d.cca_step.kind === 'tool' || d.cca_step.kind === 'link' || d.cca_step.kind === 'think' ? d.cca_step.kind : 'status',
            label: String(d.cca_step.label),
            detail: typeof d.cca_step.detail === 'string' ? d.cca_step.detail : undefined,
            status: d.cca_step.status === 'done' ? 'done' : 'running',
          });
        }
        if (typeof d.content === 'string' && d.content.length > 0) {
          deltas.push(d.content);
        }
      }
    } catch (err) {
      if (err instanceof Error && !err.message.includes('JSON')) {
        throw err;
      }
    }
  }
  return { deltas, thinkingDeltas, steps, done };
}

function createThinkTagSplitter(
  onText: (s: string) => void,
  onThink: (s: string) => void
) {
  let inThink = false;
  let pending = '';
  const OPEN_TAG = '<think>';
  const CLOSE_TAG = '</think>';

  const flushSafe = (tag: string, emit: (s: string) => void) => {
    let keep = 0;
    const maxLen = Math.min(pending.length, tag.length - 1);
    for (let len = maxLen; len > 0; len--) {
      if (tag.startsWith(pending.slice(-len))) {
        keep = len;
        break;
      }
    }
    const safeLen = pending.length - keep;
    if (safeLen > 0) {
      emit(pending.slice(0, safeLen));
      pending = pending.slice(safeLen);
    }
  };

  return {
    push(chunk: string) {
      if (!chunk) return;
      pending += chunk;
      while (pending.length > 0) {
        if (!inThink) {
          const idx = pending.indexOf(OPEN_TAG);
          if (idx !== -1) {
            if (idx > 0) onText(pending.slice(0, idx));
            pending = pending.slice(idx + OPEN_TAG.length);
            inThink = true;
            continue;
          }
          flushSafe(OPEN_TAG, onText);
          break;
        } else {
          const idx = pending.indexOf(CLOSE_TAG);
          if (idx !== -1) {
            if (idx > 0) onThink(pending.slice(0, idx));
            pending = pending.slice(idx + CLOSE_TAG.length).replace(/^\n+/, '');
            inThink = false;
            continue;
          }
          flushSafe(CLOSE_TAG, onThink);
          break;
        }
      }
    },
    flush() {
      if (!pending) return;
      if (inThink) onThink(pending);
      else onText(pending);
      pending = '';
    },
  };
}

export async function testOpenClawConnection(settings: CcaSettings): Promise<{
  ok: boolean;
  message: string;
}> {
  if (isNativeAndroid) {
    const res = await ccaBridge.openclawHealth({
      baseUrl: settings.baseUrl.replace(/\/+$/, ''),
      token: settings.token.trim(),
    });
    return { ok: res.ok, message: res.message };
  }

  try {
    const resp = await fetch('/api/openclaw/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(settings.token.trim()
          ? { Authorization: `Bearer ${settings.token.trim()}` }
          : {}),
      },
      body: JSON.stringify({
        model: 'openclaw',
        stream: false,
        user: 'cca-ping',
        messages: [{ role: 'user', content: '回复OK' }],
      }),
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      return { ok: false, message: `HTTP ${resp.status} ${text.slice(0, 80)}` };
    }
    return { ok: true, message: 'OpenClaw Gateway 连接正常' };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : '网络不可达',
    };
  }
}

export function streamOpenClawChat(
  messages: ChatMessage[],
  settings: CcaSettings,
  callbacks: StreamCallbacks,
  liveContext?: LivePhoneContext
): { abort: () => void } {
  const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const bodyJson = buildRequestBody(messages, settings, liveContext);
  let finished = false;
  let aborted = false;
  let receivedAny = false;
  let fallbackAbort: (() => void) | null = null;
  const controller = new AbortController();

  const splitter = createThinkTagSplitter(
    (text) => {
      if (!finished && !aborted) callbacks.onDelta(text);
    },
    (thinkText) => {
      if (!finished && !aborted) callbacks.onThinkingDelta?.(thinkText);
    }
  );

  const emitParsed = (parsed: ReturnType<typeof extractSseDeltas>) => {
    for (const td of parsed.thinkingDeltas) {
      receivedAny = true;
      callbacks.onThinkingDelta?.(td);
    }
    for (const st of parsed.steps) {
      receivedAny = true;
      callbacks.onStep?.(st);
    }
    for (const d of parsed.deltas) {
      receivedAny = true;
      splitter.push(d);
    }
  };

  const finishDone = () => {
    if (finished || aborted) return;
    finished = true;
    splitter.flush();
    callbacks.onDone();
  };

  const finishError = (msg: string) => {
    if (finished || aborted) return;
    finished = true;
    callbacks.onError(msg);
  };

  const startDirectFallback = () => {
    if (aborted || finished) return;
    if (isNativeAndroid) {
      const sseState = { buf: '' };
      const handles: Array<{ remove: () => Promise<void> }> = [];
      const cleanup = () => {
        for (const h of handles) {
          h.remove().catch(() => {});
        }
        handles.length = 0;
      };
      fallbackAbort = () => {
        cleanup();
        ccaBridge.openclawAbortStream({ requestId }).catch(() => {});
      };

      (async () => {
        try {
          handles.push(
            await ccaBridge.addListener('openclawChunk', (ev) => {
              if (ev.requestId !== requestId || finished || aborted) return;
              try {
                const parsed = extractSseDeltas(ev.chunk, sseState);
                emitParsed(parsed);
                if (parsed.done) {
                  cleanup();
                  finishDone();
                }
              } catch (err) {
                cleanup();
                finishError(err instanceof Error ? err.message : '流式解析失败');
              }
            })
          );
          handles.push(
            await ccaBridge.addListener('openclawDone', (ev) => {
              if (ev.requestId !== requestId || finished || aborted) return;
              cleanup();
              finishDone();
            })
          );
          handles.push(
            await ccaBridge.addListener('openclawError', (ev) => {
              if (ev.requestId !== requestId || finished || aborted) return;
              cleanup();
              finishError(ev.message || `请求失败 (${ev.status ?? 0})`);
            })
          );

          await ccaBridge.openclawChatStream({
            requestId,
            baseUrl: settings.baseUrl.replace(/\/+$/, ''),
            token: settings.token.trim(),
            bodyJson,
            modelOverride: settings.selectedModel?.trim() || undefined,
          });
        } catch (err) {
          cleanup();
          finishError(err instanceof Error ? err.message : '无法调用原生网络桥');
        }
      })();
      return;
    }

    (async () => {
      try {
        const resp = await fetch('/api/openclaw/v1/chat/completions', {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            ...(settings.token.trim()
              ? { Authorization: `Bearer ${settings.token.trim()}` }
              : {}),
            ...(settings.selectedModel?.trim()
              ? { 'x-openclaw-model': settings.selectedModel.trim() }
              : {}),
          },
          body: bodyJson,
        });

        if (!resp.ok || !resp.body) {
          const text = await resp.text().catch(() => '');
          finishError(`HTTP ${resp.status} ${text.slice(0, 120)}`.trim());
          return;
        }

        const reader = resp.body.getReader();
        const decoder = new TextDecoder('utf-8');
        const sseState = { buf: '' };

        while (!aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = decoder.decode(value, { stream: true });
          const parsed = extractSseDeltas(chunk, sseState);
          emitParsed(parsed);
          if (parsed.done) break;
        }
        finishDone();
      } catch (err) {
        if (aborted || (err instanceof DOMException && err.name === 'AbortError')) {
          return;
        }
        finishError(err instanceof Error ? err.message : '连接 OpenClaw 失败');
      }
    })();
  };

  const canUseHubStream = Boolean(settings.token.trim()) && (!isNativeAndroid || Boolean(settings.hubUrl.trim()));
  if (canUseHubStream) {
    (async () => {
      try {
        const base = hubBase(settings);
        const resp = await fetch(`${base}/api/chat/stream`, {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
            Authorization: `Bearer ${settings.token.trim()}`,
            ...(settings.selectedModel?.trim()
              ? { 'x-openclaw-model': settings.selectedModel.trim() }
              : {}),
          },
          body: bodyJson,
        });

        if (!resp.ok || !resp.body) {
          if (resp.status === 404 && !receivedAny && !aborted) {
            startDirectFallback();
            return;
          }
          const text = await resp.text().catch(() => '');
          finishError(`HTTP ${resp.status} ${text.slice(0, 120)}`.trim());
          return;
        }

        const reader = resp.body.getReader();
        const decoder = new TextDecoder('utf-8');
        const sseState = { buf: '' };

        while (!aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = decoder.decode(value, { stream: true });
          const parsed = extractSseDeltas(chunk, sseState);
          emitParsed(parsed);
          if (parsed.done) break;
        }
        finishDone();
      } catch (err) {
        if (aborted || (err instanceof DOMException && err.name === 'AbortError')) {
          return;
        }
        if (!receivedAny) {
          startDirectFallback();
          return;
        }
        finishError(err instanceof Error ? err.message : '连接 OpenClaw 失败');
      }
    })();
  } else {
    startDirectFallback();
  }

  return {
    abort: () => {
      aborted = true;
      controller.abort();
      fallbackAbort?.();
    },
  };
}
