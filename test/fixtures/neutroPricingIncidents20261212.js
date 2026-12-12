"use strict";
// Production-shaped regression data from the 12 Dec 2026 incidents.
// No contact identifiers, provider IDs or customer profile details.
// Preserve the original copy, relative timing and configured aliases.
const adCreative={
  "headline": "1次就能看到明显效果✨",
  "body": "#中医小颜术  到底有什么帮助🤔 真的有效吗？\n它 是通过中医徒手方式💆 把骨头之间到缝隙变小，把移位了的肌肉归位🧩 \n\n做完 #中医小颜术 后，你会得到\n💛 脸型被矫正balance了，不再歪斜\n💛 脸整体小了一圈，显得小巧立体\n💛 改善了嘴凸下巴后缩，双下巴问题\n💛 下颚线变得紧致，线条明显\n💛 归位高颧骨，法令纹明显困扰\n💛 T区变明显了！高鼻梁，眉弓提升\n\n1⃣次还能放松头皮紧绷，压力问题，长期坚持还可以有效解决 头痛/偏头痛问题💯\n\n尤其是有做医美的姐妹，更要坚持这个项目‼️ 它可以让你的医美效果更加持久😍\n\n想要无痛无副作用小脸效果的，一定要做🔥\n想要解决头痛/偏头痛的，更加要做🔥 保证解决止痛药烦\n\n赶快联系Neutro Sense TCM吧\n Wa.me/60122972817",
  "ad_name": "小颜术 5",
  "source": "meta_ads"
};
const services=[{"name":"1对1体态评估"},{"name":"徒手体态调理"},{"name":"3D 小颜术"},{"name":"9D 逆龄抗衰"},{"name":"3D + 9D 组合"},{"name":"骨盆调理"},{"name":"脉冲波调理"},{"name":"产后调理"},{"name":"子宫调理"},{"name":"艾灸"},{"name":"草药胸部疏通乳腺护理"}];
const serviceAliases=[{"alias":"体态评估","officialService":"1对1体态评估"},{"alias":"身体评估","officialService":"1对1体态评估"},{"alias":"1对1评估","officialService":"1对1体态评估"},{"alias":"posture assessment","officialService":"1对1体态评估"},{"alias":"徒手调理","officialService":"徒手体态调理"},{"alias":"体态调整","officialService":"徒手体态调理"},{"alias":"整骨","officialService":"徒手体态调理"},{"alias":"posture adjustment","officialService":"徒手体态调理"},{"alias":"body alignment","officialService":"徒手体态调理"},{"alias":"小颜术","officialService":"3D 小颜术"},{"alias":"3D小颜","officialService":"3D 小颜术"},{"alias":"3D小脸","officialService":"3D 小颜术"},{"alias":"3D调整","officialService":"3D 小颜术"},{"alias":"3D小颜术","officialService":"3D 小颜术"},{"alias":"整骨小颜术","officialService":"3D 小颜术"},{"alias":"小颜整骨","officialService":"3D 小颜术"},{"alias":"美颜整骨","officialService":"3D 小颜术"},{"alias":"3D face bone correction","officialService":"3D 小颜术"},{"alias":"9D","officialService":"9D 逆龄抗衰"},{"alias":"9D抗衰","officialService":"9D 逆龄抗衰"},{"alias":"9D紧致","officialService":"9D 逆龄抗衰"},{"alias":"Firm & Lift","officialService":"9D 逆龄抗衰"},{"alias":"9D逆龄抗衰","officialService":"9D 逆龄抗衰"},{"alias":"9D逆龄抗衰精雕","officialService":"9D 逆龄抗衰"},{"alias":"9D逆龄精雕","officialService":"9D 逆龄抗衰"},{"alias":"9D抗衰精雕","officialService":"9D 逆龄抗衰"},{"alias":"9D提拉","officialService":"9D 逆龄抗衰"},{"alias":"3D+9D","officialService":"3D + 9D 组合"},{"alias":"9D+3D","officialService":"3D + 9D 组合"},{"alias":"3D + 9D","officialService":"3D + 9D 组合"},{"alias":"9D + 3D","officialService":"3D + 9D 组合"},{"alias":"3D9D组合","officialService":"3D + 9D 组合"},{"alias":"9D3D组合","officialService":"3D + 9D 组合"},{"alias":"3D 9D 组合","officialService":"3D + 9D 组合"},{"alias":"9D 3D 组合","officialService":"3D + 9D 组合"},{"alias":"骨盆","officialService":"骨盆调理"},{"alias":"骨盆调整","officialService":"骨盆调理"},{"alias":"骨盆调理","officialService":"骨盆调理"},{"alias":"骨盆矫正","officialService":"骨盆调理"},{"alias":"骨盘","officialService":"骨盆调理"},{"alias":"骨盘调理","officialService":"骨盆调理"},{"alias":"pelvic adjustment","officialService":"骨盆调理"},{"alias":"脉冲波","officialService":"脉冲波调理"},{"alias":"脉冲","officialService":"脉冲波调理"},{"alias":"脉冲波塑形","officialService":"脉冲波调理"},{"alias":"pulse wave","officialService":"脉冲波调理"},{"alias":"pulsewave","officialService":"脉冲波调理"},{"alias":"智能减脂","officialService":"脉冲波调理"},{"alias":"中医减脂","officialService":"脉冲波调理"},{"alias":"脉冲波减脂","officialService":"脉冲波调理"},{"alias":"body contouring","officialService":"脉冲波调理"},{"alias":"产后","officialService":"产后调理"},{"alias":"产后修复","officialService":"产后调理"},{"alias":"产后恢复","officialService":"产后调理"},{"alias":"postpartum recovery","officialService":"产后调理"},{"alias":"postpartum care","officialService":"产后调理"},{"alias":"子宫","officialService":"子宫调理"},{"alias":"子宫护理","officialService":"子宫调理"},{"alias":"womb care","officialService":"子宫调理"},{"alias":"艾灸调理","officialService":"艾灸"},{"alias":"moxibustion","officialService":"艾灸"},{"alias":"胸部护理","officialService":"草药胸部疏通乳腺护理"},{"alias":"草药胸部护理","officialService":"草药胸部疏通乳腺护理"},{"alias":"乳腺护理","officialService":"草药胸部疏通乳腺护理"},{"alias":"胸部疏通","officialService":"草药胸部疏通乳腺护理"},{"alias":"herbal breast care","officialService":"草药胸部疏通乳腺护理"},{"alias":"中医智能减脂","officialService":"脉冲波调理"},{"alias":"中医智能脉冲波","officialService":"脉冲波调理"},{"alias":"脉冲波治疗","officialService":"脉冲波调理"},{"alias":"中医徒手整骨","officialService":"徒手体态调理"},{"alias":"中医徒手整骨调理","officialService":"徒手体态调理"},{"alias":"徒手矫正","officialService":"徒手体态调理"},{"alias":"脊椎侧弯脉冲波","officialService":"脉冲波调理"},{"alias":"脊椎侧弯脉冲波治疗","officialService":"脉冲波调理"},{"alias":"3D","officialService":"3D 小颜术"},{"alias":"全身整骨","officialService":"徒手体态调理"},{"alias":"脸部整骨","officialService":"3D 小颜术"},{"alias":"骨盆整骨","officialService":"骨盆调理"},{"alias":"face alignment","officialService":"3D 小颜术"},{"alias":"facial alignment","officialService":"3D 小颜术"},{"alias":"Pelvic","officialService":"骨盆调理"},{"alias":"Pelvic Care","officialService":"骨盆调理"},{"alias":"Pelvic Treatment","officialService":"骨盆调理"},{"alias":"Pelvis","officialService":"骨盆调理"},{"alias":"脉冲能量波","officialService":"脉冲波调理"},{"alias":"脈衝能量波","officialService":"脉冲波调理"},{"alias":"脉冲能量波护理","officialService":"脉冲波调理"},{"alias":"脉冲能量波调理","officialService":"脉冲波调理"},{"alias":"脉冲波护理","officialService":"脉冲波调理"},{"alias":"pulse energy wave","officialService":"脉冲波调理"},{"alias":"pulse wave treatment","officialService":"脉冲波调理"},{"alias":"rawatan pulse wave","officialService":"脉冲波调理"},{"alias":"gelombang denyutan","officialService":"脉冲波调理"},{"alias":"黄金脉冲技术","officialService":"脉冲波调理"}];
const engagedTurns=[
  {
    "role": "user",
    "content": "其他护理",
    "offsetMs": 34159377
  },
  {
    "role": "assistant",
    "content": "请问你对我们的那一个护理有兴趣呢？",
    "offsetMs": 34097409,
    "pricingDeliveredBotMessage": true
  },
  {
    "role": "user",
    "content": "瘦身",
    "offsetMs": 3434686
  },
  {
    "role": "assistant",
    "content": "关于瘦身塑形方面，我们主要有脉冲波调理（也就是中医智能减脂），属于全身护理配合针对性加强；另外如果主要是小腹凸出或久坐体态问题，也可以从骨盆和体态调理来了解 😊\n\n请问你目前主要是在意全身减重，还是腹部、腰臀等局部线条呢？",
    "offsetMs": 3429377,
    "pricingDeliveredBotMessage": true
  },
  {
    "role": "user",
    "content": "全身",
    "offsetMs": 3402970
  },
  {
    "role": "assistant",
    "content": "如果是整体想瘦身，我们的脉冲波调理（中医智能减脂）属于全身护理疗程，结合中医理念与仪器辅助，中医师也会按你的情况在指定部位加强线条管理 😊 不过它主要着重在局部线条和身体调理，不是直接保证减多少kg的减重疗程哦～\n\n你可以先让中医师了解你的情况，看看怎样的调理方向比较适合你。你平时主要是想改善紧绷水肿，还是比较在意体态线条呢？",
    "offsetMs": 3397656,
    "pricingDeliveredBotMessage": true
  },
  {
    "role": "user",
    "content": "2种都在意",
    "offsetMs": 41883
  },
  {
    "role": "assistant",
    "content": "了解～脉冲波调理在这两方面都很适合了解哦 😊 它是全身性的护理，能帮助放松身体紧绷疲劳，同时中医师也会根据你在意的部位针对性加强线条调理与经络养生。\n\n我们可以先为你安排让中医师做1对1的咨询与评估，了解你的身体状态后再看适合怎样搭配调理 ❤️ 请问你一般比较方便安排平日还是周末过来呢？",
    "offsetMs": 35237,
    "pricingDeliveredBotMessage": true
  },
  {
    "role": "user",
    "content": "什么价格呢",
    "offsetMs": 0
  }
];
function engagedHistory(now=Date.now()){
 return engagedTurns.map(({offsetMs,...turn})=>({...turn,pricingCreatedAtMs:now-offsetMs}));
}
function normalizedAd({promotions,now=Date.now(),...overrides}={}){
 return require("../../src/services/metaAdReplyContextService").normalizeMetaAdReplyContext(
  {...adCreative,attributed_at:new Date(now-1000).toISOString(),...overrides},
  {services,aliases:serviceAliases,promotions});
}
// Returning price enquiry following delivered automated follow-ups.
const returningPriceTurns=[
  {
    "role": "user",
    "content": "Hi～我对 Neutro Sense TCM 黄金脉冲技术有兴趣，可以跟进我，有优惠也发我看看 😊",
    "offsetMs": 47850407
  },
  {
    "role": "assistant",
    "content": "您好亲爱的 😊\n\nNeutro Sense TCM 的脉冲波调理属于全身护理，结合传统中医调理理念与现代脉冲设备辅助护理，帮助身体放松。中医师会根据你的身体状况和需求，加强指定部位的护理。\n\n✨ 可咨询的护理方向：\n• 身体线条及体态管理\n• 肌肉紧绷、僵硬及疲劳放松\n• 产后体态护理及日常养生（需先评估适合度）\n\n亲爱的，你目前最想了解的是身体线条、肌肉放松，还是产后体态护理呢？💕",
    "offsetMs": 47848012,
    "pricingDeliveredBotMessage": true
  },
  {
    "role": "assistant",
    "content": "这是 Neutro Sense 脉冲波调理顾客的 Before & After 参考图 😊\n这是个别护理案例，实际变化因人而异，无法保证每个人都有相同效果。",
    "offsetMs": 47845983,
    "pricingDeliveredBotMessage": true
  },
  {
    "role": "assistant",
    "content": "再分享一组 Neutro Sense 脉冲波调理的顾客 Before & After 参考图 😊\n图片仅供个别案例参考，是否适合调理及实际变化需由中医师评估。",
    "offsetMs": 47842458,
    "pricingDeliveredBotMessage": true
  },
  {
    "role": "assistant",
    "content": "Hi～你之前想了解脉冲波调理对吗 😊 中医师会先了解你最在意的部位，再评估适合的护理方式。你比较想知道当天的流程，还是到店怎样评估呢？",
    "offsetMs": 15454115,
    "pricingDeliveredBotMessage": true
  },
  {
    "role": "assistant",
    "content": "您好 😊 如果您想继续了解脉冲波调理，我们可以先说明护理流程和到店评估怎样安排。您比较想先了解哪一部分呢？",
    "offsetMs": 1052066,
    "pricingDeliveredBotMessage": true
  },
  {
    "role": "user",
    "content": "价位会在多少呢",
    "offsetMs": 0
  }
];
function returningPriceHistory(now=Date.now()){
 return returningPriceTurns.map(({offsetMs,...turn})=>({...turn,pricingCreatedAtMs:now-offsetMs}));
}
module.exports={adCreative,services,serviceAliases,engagedHistory,normalizedAd,returningPriceHistory};
