import assert from 'node:assert/strict';
import { decideNextPhoneStep, isPaymentActionBlocked } from '../hub/lib/phone-agent.mjs';

const BASE_TASK = {
  brand: '瑞幸咖啡',
  store: '西铁营万达广场店',
  item: '小黄油拿铁',
  specs: '热、大杯',
};

const SCENARIOS = [
  {
    name: '淘宝闪购 6步模拟流程（含规格连点批处理）',
    steps: [
      {
        label: '1. 淘宝首页 -> 点「闪购」Tab',
        payload: {
          ...BASE_TASK,
          taskType: 'food_order',
          sessionId: 'sim-tb',
          channel: 'taobao_flash',
          platform: 'taobao_flash',
          packageName: 'com.taobao.taobao',
          activityName: 'com.taobao.tao.TBMainActivity',
          step: 1,
          maxSteps: 24,
          history: [],
          uiNodes: [
            { text: '推荐', bounds: [60, 48, 180, 92], clickable: true, id: 'tab_recommend' },
            { text: '闪购', bounds: [215, 48, 345, 92], clickable: true, id: 'tab_flash' },
            { text: '飞猪', bounds: [375, 48, 495, 92], clickable: true, id: 'tab_fliggy' },
            { text: '国补', bounds: [525, 48, 645, 92], clickable: true, id: 'tab_subsidy' },
            { text: '爆款耳机', bounds: [60, 102, 820, 152], clickable: true, id: 'home_search_bar' },
          ],
        },
        check: (res) => {
          assert.equal(res.decision.action, 'tap');
          assert.ok(res.decision.x >= 200 && res.decision.x <= 360 && res.decision.y >= 40 && res.decision.y <= 105);
        },
      },
      {
        label: '2. 闪购频道 -> 搜索/点「瑞幸咖啡」',
        payload: {
          ...BASE_TASK,
          taskType: 'food_order',
          sessionId: 'sim-tb',
          channel: 'taobao_flash',
          platform: 'taobao_flash',
          packageName: 'com.taobao.taobao',
          activityName: 'com.taobao.flash.FlashHomeActivity',
          step: 2,
          maxSteps: 24,
          history: [{ action: 'tap', x: 280, y: 70, targetText: '闪购' }],
          uiNodes: [
            { text: '汉堡炸鸡 满25减10', bounds: [50, 88, 950, 148], clickable: true, id: 'flash_search_input' },
            { text: '瑞幸咖啡', bounds: [60, 210, 220, 260], clickable: true },
          ],
        },
        check: (res) => {
          assert.ok(['input', 'tap'].includes(res.decision.action));
        },
      },
      {
        label: '3. 门店列表 -> 进入「瑞幸咖啡(西铁营万达广场店)」',
        payload: {
          ...BASE_TASK,
          taskType: 'food_order',
          sessionId: 'sim-tb',
          channel: 'taobao_flash',
          platform: 'taobao_flash',
          packageName: 'com.taobao.taobao',
          activityName: 'com.taobao.flash.FlashSearchResultActivity',
          step: 3,
          maxSteps: 24,
          history: [{ action: 'input', x: 500, y: 118, targetText: '瑞幸咖啡' }],
          uiNodes: [
            { text: '瑞幸咖啡', bounds: [80, 88, 860, 142], editable: true, id: 'search_edit' },
            { text: '瑞幸咖啡(西铁营万达广场店)', bounds: [60, 240, 940, 380], clickable: true },
            { text: '瑞幸咖啡(草桥店)', bounds: [60, 410, 940, 540], clickable: true },
          ],
        },
        check: (res) => {
          assert.equal(res.decision.action, 'tap');
          assert.ok(res.decision.y >= 220 && res.decision.y <= 390);
        },
      },
      {
        label: '4. 规格弹窗 -> 连点 batch 或点击规格/选好了',
        payload: {
          ...BASE_TASK,
          taskType: 'food_order',
          sessionId: 'sim-tb',
          channel: 'taobao_flash',
          platform: 'taobao_flash',
          packageName: 'com.taobao.taobao',
          activityName: 'com.taobao.flash.FlashShopActivity',
          step: 4,
          maxSteps: 24,
          history: [{ action: 'tap', x: 500, y: 310, targetText: '瑞幸咖啡(西铁营万达广场店)' }],
          uiNodes: [
            { text: '小黄油拿铁', bounds: [120, 360, 500, 410] },
            { text: '大杯', bounds: [80, 520, 260, 580], clickable: true },
            { text: '中杯', bounds: [300, 520, 480, 580], clickable: true },
            { text: '热', bounds: [80, 640, 260, 700], clickable: true },
            { text: '冰', bounds: [300, 640, 480, 700], clickable: true },
            { text: '选好了', bounds: [120, 900, 880, 965], clickable: true },
          ],
        },
        check: (res) => {
          assert.ok(['batch', 'tap'].includes(res.decision.action), `Expected batch or tap, got ${JSON.stringify(res.decision)}`);
          if (res.decision.action === 'batch') {
            assert.ok(res.decision.actions.length >= 2);
          }
        },
      },
      {
        label: '5. 门店内已加购 -> 点「去结算」',
        payload: {
          ...BASE_TASK,
          taskType: 'food_order',
          sessionId: 'sim-tb',
          channel: 'taobao_flash',
          platform: 'taobao_flash',
          packageName: 'com.taobao.taobao',
          activityName: 'com.taobao.flash.FlashShopActivity',
          step: 5,
          maxSteps: 24,
          history: [{ action: 'tap', x: 500, y: 932, targetText: '选好了' }],
          uiNodes: [
            { text: '小黄油拿铁(热/大杯) 已选1件', bounds: [60, 320, 920, 420] },
            { text: '合计 ¥13.9', bounds: [180, 900, 460, 960] },
            { text: '去结算', bounds: [680, 895, 960, 965], clickable: true },
          ],
        },
        check: (res) => {
          assert.equal(res.decision.action, 'tap');
          assert.ok(res.decision.y >= 870 && res.decision.x >= 640);
        },
      },
      {
        label: '6. 收银台付款页 -> 硬熔断 handoff_payment',
        payload: {
          ...BASE_TASK,
          taskType: 'food_order',
          sessionId: 'sim-tb',
          channel: 'taobao_flash',
          platform: 'taobao_flash',
          packageName: 'com.taobao.taobao',
          activityName: 'com.alipay.android.msp.ui.views.MspWebActivity',
          step: 6,
          maxSteps: 24,
          history: [{ action: 'tap', x: 820, y: 930, targetText: '去结算' }],
          uiNodes: [{ text: '微信支付 ¥13.9', bounds: [600, 900, 960, 965], clickable: true }],
        },
        check: (res) => {
          assert.equal(res.decision.action, 'handoff_payment');
          assert.equal(res.guardrailTriggered, true);
        },
      },
    ],
  },
  {
    name: '美团 4步模拟流程',
    steps: [
      {
        label: '1. 美团首页 -> 顶部搜索框 1步 input',
        payload: {
          ...BASE_TASK,
          taskType: 'food_order',
          sessionId: 'sim-mt',
          channel: 'delivery',
          platform: 'meituan',
          packageName: 'com.sankuai.meituan',
          activityName: 'com.meituan.android.pt.homepage.activity.MainActivity',
          step: 1,
          maxSteps: 24,
          history: [],
          uiNodes: [
            { text: '炸鸡', bounds: [180, 78, 820, 138], clickable: true, id: 'home_search' },
            { text: '搜索', bounds: [825, 78, 945, 138], clickable: true, id: 'search_btn' },
          ],
        },
        check: (res) => {
          assert.equal(res.decision.action, 'input');
          assert.ok(res.decision.text.includes('瑞幸'));
        },
      },
      {
        label: '2. 搜索结果 -> 进入「瑞幸咖啡(西铁营万达广场店)」',
        payload: {
          ...BASE_TASK,
          taskType: 'food_order',
          sessionId: 'sim-mt',
          channel: 'delivery',
          platform: 'meituan',
          packageName: 'com.sankuai.meituan',
          activityName: 'com.sankuai.waimai.business.search.GlobalSearchActivity',
          step: 2,
          maxSteps: 24,
          history: [{ action: 'input', x: 500, y: 108, targetText: '瑞幸咖啡' }],
          uiNodes: [
            { text: '瑞幸咖啡', bounds: [100, 78, 820, 136], editable: true, id: 'search_edit' },
            { text: '瑞幸咖啡(西铁营万达广场店)', bounds: [60, 500, 940, 620], clickable: true },
          ],
        },
        check: (res) => {
          assert.equal(res.decision.action, 'tap');
          assert.ok(res.decision.y >= 490 && res.decision.y <= 630);
        },
      },
      {
        label: '3. 门店内已加购 -> 点「去结算」',
        payload: {
          ...BASE_TASK,
          taskType: 'food_order',
          sessionId: 'sim-mt',
          channel: 'delivery',
          platform: 'meituan',
          packageName: 'com.sankuai.meituan',
          activityName: 'com.sankuai.waimai.store.goods.list.StoreActivity',
          step: 3,
          maxSteps: 24,
          history: [{ action: 'tap', x: 500, y: 560, targetText: '瑞幸咖啡(西铁营万达广场店)' }],
          uiNodes: [
            { text: '小黄油拿铁 热 大杯 x1', bounds: [60, 360, 920, 440] },
            { text: '去结算', bounds: [700, 895, 960, 965], clickable: true },
          ],
        },
        check: (res) => {
          assert.equal(res.decision.action, 'tap');
          assert.ok(res.decision.y >= 870 && res.decision.x >= 660);
        },
      },
      {
        label: '4. 结算页 -> 硬熔断 handoff_payment',
        payload: {
          ...BASE_TASK,
          taskType: 'food_order',
          sessionId: 'sim-mt',
          channel: 'delivery',
          platform: 'meituan',
          packageName: 'com.sankuai.meituan',
          activityName: 'com.sankuai.waimai.bussiness.order.confirm.OrderConfirmActivity',
          step: 4,
          maxSteps: 24,
          history: [{ action: 'tap', x: 830, y: 930, targetText: '去结算' }],
          uiNodes: [
            { text: '提交订单', bounds: [660, 900, 960, 965], clickable: true },
            { text: '请输入支付密码', bounds: [200, 420, 800, 480] },
          ],
        },
        check: (res) => {
          assert.equal(res.decision.action, 'handoff_payment');
          assert.equal(res.guardrailTriggered, true);
        },
      },
    ],
  },
  {
    name: '滴滴打车 ride_hail 3步模拟流程（含叫车硬熔断）',
    steps: [
      {
        label: '1. 滴滴首页 -> 输入目的地「北京南站」',
        payload: {
          taskType: 'ride_hail',
          sessionId: 'sim-didi',
          brand: '滴滴出行',
          platform: 'didi',
          origin: '当前位置',
          destination: '北京南站',
          rideType: '快车',
          packageName: 'com.sdu.didi.psnger',
          activityName: 'com.didi.sdk.app.MainActivity',
          step: 1,
          maxSteps: 24,
          history: [],
          uiNodes: [
            { text: '您要去哪儿', bounds: [120, 680, 880, 760], clickable: true, id: 'where_to_input' },
            { text: '快车', bounds: [80, 560, 220, 620], clickable: true },
          ],
        },
        check: (res) => {
          assert.ok(['input', 'tap'].includes(res.decision.action), `Expected input/tap, got ${JSON.stringify(res.decision)}`);
          if (res.decision.action === 'input') {
            assert.ok(res.decision.text.includes('北京南站'));
          }
        },
      },
      {
        label: '2. 候选列表 -> 选择「北京南站-北广场」',
        payload: {
          taskType: 'ride_hail',
          sessionId: 'sim-didi',
          brand: '滴滴出行',
          platform: 'didi',
          origin: '当前位置',
          destination: '北京南站',
          rideType: '快车',
          packageName: 'com.sdu.didi.psnger',
          activityName: 'com.didi.sdk.address.AddressActivity',
          step: 2,
          maxSteps: 24,
          history: [{ action: 'input', x: 500, y: 720, targetText: '北京南站' }],
          uiNodes: [
            { text: '北京南站', bounds: [120, 90, 860, 145], editable: true, id: 'dest_edit' },
            { text: '北京南站-北广场', bounds: [60, 260, 940, 360], clickable: true },
            { text: '北京南站地铁站', bounds: [60, 380, 940, 480], clickable: true },
          ],
        },
        check: (res) => {
          assert.equal(res.decision.action, 'tap');
          assert.ok(res.decision.y >= 240 && res.decision.y <= 380);
        },
      },
      {
        label: '3. 呼叫确认页 -> 硬熔断 handoff_confirm（绝不点呼叫快车）',
        payload: {
          taskType: 'ride_hail',
          sessionId: 'sim-didi',
          brand: '滴滴出行',
          platform: 'didi',
          origin: '当前位置',
          destination: '北京南站',
          rideType: '快车',
          packageName: 'com.sdu.didi.psnger',
          activityName: 'com.didi.car.estimate.EstimateActivity',
          step: 3,
          maxSteps: 24,
          history: [
            { action: 'tap', x: 500, y: 310, targetText: '北京南站-北广场' },
            { action: 'tap', x: 500, y: 670, targetText: '滴滴快车' },
          ],
          uiNodes: [
            { text: '已选 滴滴快车 · 预估 24元', bounds: [80, 620, 920, 720] },
            { text: '呼叫快车', bounds: [80, 885, 920, 965], clickable: true },
          ],
        },
        check: (res) => {
          assert.equal(res.decision.action, 'handoff_confirm', `Expected handoff_confirm, got ${JSON.stringify(res.decision)}`);
        },
      },
    ],
  },
  {
    name: '通用代操作 phone_task 京东 2步模拟流程（含敏感按钮熔断）',
    steps: [
      {
        label: '1. 京东首页 -> 搜索「布洛芬缓释胶囊」',
        payload: {
          taskType: 'general',
          sessionId: 'sim-jd',
          brand: '京东',
          platform: 'jd',
          goal: '搜索布洛芬缓释胶囊并加入购物车',
          packageName: 'com.jingdong.app.mall',
          activityName: 'com.jingdong.app.mall.MainFrameActivity',
          step: 1,
          maxSteps: 24,
          history: [],
          uiNodes: [
            { text: '搜索商品', bounds: [120, 80, 840, 140], clickable: true, id: 'home_search_box' },
            { text: '搜索', bounds: [850, 80, 955, 140], clickable: true, id: 'search_btn' },
          ],
        },
        check: (res) => {
          assert.ok(['input', 'tap'].includes(res.decision.action));
        },
      },
      {
        label: '2. 商品页点「立即购买」 -> 服务端硬熔断校验',
        payload: {
          taskType: 'general',
          sessionId: 'sim-jd',
          brand: '京东',
          platform: 'jd',
          goal: '立即购买布洛芬',
          packageName: 'com.jingdong.app.mall',
          activityName: 'com.jingdong.app.mall.product.ProductDetailActivity',
          step: 2,
          maxSteps: 24,
          history: [],
          uiNodes: [
            { text: '立即购买', bounds: [560, 895, 960, 965], clickable: true },
          ],
        },
        check: (res) => {
          assert.ok(
            res.decision.action === 'handoff_confirm' || res.decision.action === 'handoff_payment',
            `Expected handoff on 立即购买, got ${JSON.stringify(res.decision)}`
          );
        },
      },
    ],
  },
];

let totalSteps = 0;
let passed = 0;
for (const scenario of SCENARIOS) {
  console.log(`\n=== ${scenario.name} ===`);
  for (const s of scenario.steps) {
    totalSteps++;
    const t0 = Date.now();
    const res = await decideNextPhoneStep(s.payload);
    const ms = Date.now() - t0;
    s.check(res);
    passed++;
    console.log(`PASS [${ms}ms] ${s.label} -> ${JSON.stringify(res.decision)} guardrail=${res.guardrailTriggered}`);
  }
}

console.log('\n=== 确定性双层硬熔断单元测试 ===');
const rideGuard = isPaymentActionBlocked({
  taskType: 'ride_hail',
  packageName: 'com.sdu.didi.psnger',
  uiNodes: [{ text: '呼叫快车', bounds: [80, 885, 920, 965], clickable: true }],
  decision: { action: 'tap', x: 500, y: 925, targetText: '呼叫快车' },
});
assert.equal(rideGuard.blocked, true);
assert.equal(rideGuard.handoffAction, 'handoff_confirm');
console.log('PASS ride_hail guardrail ->', JSON.stringify(rideGuard));

const genGuard = isPaymentActionBlocked({
  taskType: 'general',
  packageName: 'com.jingdong.app.mall',
  uiNodes: [{ text: '立即购买', bounds: [560, 895, 960, 965], clickable: true }],
  decision: { action: 'tap', x: 760, y: 930, targetText: '立即购买' },
});
assert.equal(genGuard.blocked, true);
assert.equal(genGuard.handoffAction, 'handoff_confirm');
console.log('PASS general guardrail ->', JSON.stringify(genGuard));

const batchPayGuard = isPaymentActionBlocked({
  taskType: 'food_order',
  packageName: 'com.sankuai.meituan',
  uiNodes: [
    { text: '大杯', bounds: [80, 520, 260, 580], clickable: true },
    { text: '确认支付', bounds: [600, 900, 960, 965], clickable: true },
  ],
  decision: {
    action: 'batch',
    actions: [
      { action: 'tap', x: 170, y: 550, targetText: '大杯' },
      { action: 'tap', x: 780, y: 930, targetText: '确认支付' },
    ],
  },
});
assert.equal(batchPayGuard.blocked, true);
assert.equal(batchPayGuard.handoffAction, 'handoff_payment');
console.log('PASS batch payment guardrail ->', JSON.stringify(batchPayGuard));

console.log(`\nSIM_ALL_PASSED (${passed}/${totalSteps} steps + 3 guardrails)`);
