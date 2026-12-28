import type { BuildItemCategory } from "@/domain/build/types";

/**
 * 消费级 PC 硬件一二线品牌名录（纯字典 + 匹配纯函数）。
 *
 * 用于从开源零售库（BuildCores OpenDB）中按品牌准入并补充中文名别名与规范厂商名，
 * 过滤掉冷门贴牌/山寨/服务器专用品牌，保证扩容数据全部来自常见一二线零售品牌。
 */

export type Tier12Brand = {
  canonical: string;
  zh: string;
  aliases: readonly string[];
};

export const TIER12_BRANDS: readonly Tier12Brand[] = [
  // CPU / 芯片
  { canonical: "AMD", zh: "AMD", aliases: ["amd", "advanced micro devices"] },
  { canonical: "Intel", zh: "英特尔", aliases: ["intel"] },
  { canonical: "NVIDIA", zh: "英伟达", aliases: ["nvidia"] },

  // 主板 / 显卡
  { canonical: "ASUS", zh: "华硕", aliases: ["asus", "rog", "tuf gaming", "proart", "华硕"] },
  { canonical: "MSI", zh: "微星", aliases: ["msi", "micro-star", "微星"] },
  { canonical: "Gigabyte", zh: "技嘉", aliases: ["gigabyte", "aorus", "技嘉"] },
  { canonical: "ASRock", zh: "华擎", aliases: ["asrock", "华擎"] },
  { canonical: "Colorful", zh: "七彩虹", aliases: ["colorful", "igame", "七彩虹"] },
  { canonical: "Maxsun", zh: "铭瑄", aliases: ["maxsun", "铭瑄"] },
  { canonical: "Zotac", zh: "索泰", aliases: ["zotac", "索泰"] },
  { canonical: "GALAX", zh: "影驰", aliases: ["galax", "kfa2", "影驰"] },
  { canonical: "Inno3D", zh: "映众", aliases: ["inno3d", "映众"] },
  { canonical: "Sapphire", zh: "蓝宝石", aliases: ["sapphire", "蓝宝石"] },
  { canonical: "PowerColor", zh: "撼讯", aliases: ["powercolor", "撼讯"] },
  { canonical: "XFX", zh: "讯景", aliases: ["xfx", "讯景"] },
  { canonical: "PNY", zh: "必恩威", aliases: ["pny", "必恩威"] },
  { canonical: "Palit", zh: "同德", aliases: ["palit", "同德"] },
  { canonical: "Gainward", zh: "耕升", aliases: ["gainward", "耕升"] },
  { canonical: "Yeston", zh: "盈通", aliases: ["yeston", "盈通"] },
  { canonical: "EVGA", zh: "EVGA", aliases: ["evga"] },
  { canonical: "Biostar", zh: "映泰", aliases: ["biostar", "映泰"] },

  // 内存 / 存储
  { canonical: "Kingston", zh: "金士顿", aliases: ["kingston", "金士顿"] },
  { canonical: "G.Skill", zh: "芝奇", aliases: ["g.skill", "gskill", "芝奇"] },
  { canonical: "Corsair", zh: "海盗船", aliases: ["corsair", "海盗船", "美商海盗船"] },
  { canonical: "Crucial", zh: "英睿达", aliases: ["crucial", "英睿达"] },
  { canonical: "TEAMGROUP", zh: "十铨", aliases: ["teamgroup", "team group", "team", "t-force", "十铨"] },
  { canonical: "ADATA", zh: "威刚", aliases: ["adata", "xpg", "威刚"] },
  { canonical: "Lexar", zh: "雷克沙", aliases: ["lexar", "雷克沙"] },
  { canonical: "Patriot", zh: "博帝", aliases: ["patriot", "viper", "博帝"] },
  { canonical: "Biwin", zh: "佰维", aliases: ["biwin", "佰维"] },
  { canonical: "Gloway", zh: "光威", aliases: ["gloway", "光威"] },
  { canonical: "Asgard", zh: "阿斯加特", aliases: ["asgard", "阿斯加特"] },
  { canonical: "KingBank", zh: "金百达", aliases: ["kingbank", "金百达"] },
  { canonical: "Apacer", zh: "宇瞻", aliases: ["apacer", "宇瞻"] },
  { canonical: "KLEVV", zh: "科赋", aliases: ["klevv", "科赋"] },
  { canonical: "Samsung", zh: "三星", aliases: ["samsung", "三星"] },
  { canonical: "Western Digital", zh: "西部数据", aliases: ["western digital", "wd", "wd_black", "sandisk", "西部数据", "西数"] },
  { canonical: "SK Hynix", zh: "海力士", aliases: ["sk hynix", "hynix", "海力士"] },
  { canonical: "Kioxia", zh: "铠侠", aliases: ["kioxia", "铠侠"] },
  { canonical: "Solidigm", zh: "Solidigm", aliases: ["solidigm"] },
  { canonical: "Seagate", zh: "希捷", aliases: ["seagate", "firecuda", "希捷"] },
  { canonical: "Sabrent", zh: "Sabrent", aliases: ["sabrent"] },
  { canonical: "Acer", zh: "宏碁", aliases: ["acer", "predator", "宏碁"] },
  { canonical: "Zhitai", zh: "致态", aliases: ["zhitai", "致态"] },
  { canonical: "Fanxiang", zh: "梵想", aliases: ["fanxiang", "梵想"] },
  { canonical: "Netac", zh: "朗科", aliases: ["netac", "朗科"] },

  // 电源 / 散热 / 机箱
  { canonical: "Seasonic", zh: "海韵", aliases: ["seasonic", "海韵"] },
  { canonical: "Super Flower", zh: "振华", aliases: ["super flower", "振华"] },
  { canonical: "Thermaltake", zh: "曜越", aliases: ["thermaltake", "tt", "曜越"] },
  { canonical: "FSP", zh: "全汉", aliases: ["fsp", "fsp group", "全汉"] },
  { canonical: "be quiet!", zh: "德商德静界", aliases: ["be quiet!", "be quiet", "德商德静界"] },
  { canonical: "NZXT", zh: "恩杰", aliases: ["nzxt", "恩杰"] },
  { canonical: "Lian Li", zh: "联力", aliases: ["lian li", "lian-li", "联力"] },
  { canonical: "Cooler Master", zh: "酷冷至尊", aliases: ["cooler master", "酷冷至尊"] },
  { canonical: "Antec", zh: "安钛克", aliases: ["antec", "安钛克"] },
  { canonical: "DeepCool", zh: "九州风神", aliases: ["deepcool", "九州风神"] },
  { canonical: "SilverStone", zh: "银欣", aliases: ["silverstone", "银欣"] },
  { canonical: "Great Wall", zh: "长城", aliases: ["great wall", "长城"] },
  { canonical: "Huntkey", zh: "航嘉", aliases: ["huntkey", "航嘉"] },
  { canonical: "SAMA", zh: "先马", aliases: ["sama", "先马"] },
  { canonical: "1stPlayer", zh: "首席玩家", aliases: ["1stplayer", "首席玩家"] },
  { canonical: "Segotep", zh: "鑫谷", aliases: ["segotep", "鑫谷"] },
  { canonical: "Thermalright", zh: "利民", aliases: ["thermalright", "利民"] },
  { canonical: "Noctua", zh: "猫头鹰", aliases: ["noctua", "猫头鹰"] },
  { canonical: "ARCTIC", zh: "ARCTIC", aliases: ["arctic"] },
  { canonical: "Phanteks", zh: "追风者", aliases: ["phanteks", "追风者"] },
  { canonical: "Fractal Design", zh: "分形工艺", aliases: ["fractal design", "fractal", "分形工艺"] },
  { canonical: "Valkyrie", zh: "瓦尔基里", aliases: ["valkyrie", "瓦尔基里"] },
  { canonical: "ID-COOLING", zh: "ID-COOLING", aliases: ["id-cooling", "idcooling"] },
  { canonical: "Jonsbo", zh: "乔思伯", aliases: ["jonsbo", "乔思伯"] },
  { canonical: "Montech", zh: "君主", aliases: ["montech", "君主"] },
  { canonical: "HYTE", zh: "HYTE", aliases: ["hyte"] },
  { canonical: "Scythe", zh: "大镰刀", aliases: ["scythe", "大镰刀"] },
  { canonical: "Zalman", zh: "思民", aliases: ["zalman", "思民"] },
  { canonical: "Geometric Future", zh: "几何未来", aliases: ["geometric future", "几何未来"] },
];

function startsWithAlias(text: string, alias: string): boolean {
  if (text === alias) return true;
  if (!text.startsWith(alias)) return false;
  const next = text[alias.length];
  if (!next) return true;
  // 词边界守卫：避免 "team" 误命中 "teamx" 或 "tt" 误命中 "ttk"
  return /[\s\-_/.:()（）]/.test(next);
}

/** 匹配一二线品牌：优先精确/前缀匹配 manufacturer，缺失或未命中时再看 name 开头 */
export function matchTier12Brand(
  manufacturer?: string | null,
  name?: string | null,
): { canonical: string; zh: string } | null {
  const maker = manufacturer?.trim().toLowerCase() ?? "";
  if (maker) {
    for (const brand of TIER12_BRANDS) {
      if (brand.aliases.some((alias) => maker === alias || startsWithAlias(maker, alias))) {
        return { canonical: brand.canonical, zh: brand.zh };
      }
    }
  }
  const title = name?.trim().toLowerCase() ?? "";
  if (title) {
    for (const brand of TIER12_BRANDS) {
      // 中文品牌名普遍为 2 个汉字（华硕/微星/技嘉/华擎/海韵/利民…），放行 ≥2 汉字或 ≥3 英文字符
      if (brand.aliases.some((alias) => (alias.length >= 3 || /[\u4e00-\u9fff]{2}/.test(alias)) && startsWithAlias(title, alias))) {
        return { canonical: brand.canonical, zh: brand.zh };
      }
    }
  }
  return null;
}

export type CnBrandMarketTier = "cn_tier1" | "cn_tier2" | "overseas" | "neutral";

const CN_BRAND_TIERS: Partial<
  Record<BuildItemCategory, { cn_tier1: readonly string[]; cn_tier2: readonly string[]; overseas: readonly string[] }>
> = {
  motherboard: {
    cn_tier1: ["ASUS", "MSI", "Gigabyte"],
    cn_tier2: ["Colorful", "Maxsun"],
    overseas: ["ASRock", "Biostar", "EVGA", "NZXT", "Sapphire"],
  },
  gpu: {
    cn_tier1: ["ASUS", "MSI", "Gigabyte", "Colorful", "NVIDIA", "AMD"],
    cn_tier2: ["Sapphire", "GALAX", "Zotac", "Inno3D", "Yeston", "Maxsun", "PowerColor", "XFX", "Intel"],
    overseas: ["PNY", "Palit", "Gainward", "EVGA", "ASRock"],
  },
  ram: {
    cn_tier1: ["Kingston", "G.Skill", "Corsair", "ADATA", "Gloway", "KingBank"],
    cn_tier2: ["TEAMGROUP", "Crucial", "Lexar", "Asgard", "Biwin", "Apacer"],
    overseas: ["Patriot", "KLEVV", "PNY"],
  },
  storage: {
    cn_tier1: ["Samsung", "Zhitai", "Western Digital", "Kioxia", "Kingston", "SK Hynix"],
    cn_tier2: ["Crucial", "Lexar", "Fanxiang", "Acer", "Biwin", "ADATA", "TEAMGROUP", "Netac", "Seagate"],
    overseas: ["Sabrent", "Solidigm", "Corsair", "PNY", "Patriot"],
  },
  psu: {
    cn_tier1: ["Seasonic", "Super Flower", "ASUS", "MSI", "Gigabyte", "Great Wall", "Huntkey", "Corsair"],
    cn_tier2: ["FSP", "SAMA", "Segotep", "DeepCool", "Thermalright", "Lian Li", "Cooler Master", "1stPlayer", "Antec", "Thermaltake"],
    overseas: ["EVGA", "be quiet!", "NZXT", "SilverStone"],
  },
  cooler: {
    cn_tier1: ["Thermalright", "DeepCool", "Valkyrie", "ASUS", "MSI", "Jonsbo"],
    cn_tier2: ["Cooler Master", "Lian Li", "Noctua", "ID-COOLING", "Phanteks", "Corsair", "SAMA"],
    overseas: ["ARCTIC", "be quiet!", "NZXT", "Thermaltake", "Scythe", "Zalman", "SilverStone"],
  },
  case: {
    cn_tier1: ["Lian Li", "Phanteks", "Jonsbo", "ASUS", "MSI", "SAMA", "Huntkey"],
    cn_tier2: ["DeepCool", "Valkyrie", "Cooler Master", "Corsair", "Fractal Design", "NZXT", "Antec", "Thermaltake", "Geometric Future"],
    overseas: ["HYTE", "Montech", "be quiet!", "SilverStone"],
  },
};

const CN_BRAND_SCORE: Record<CnBrandMarketTier, number> = {
  cn_tier1: 4,
  cn_tier2: 2,
  neutral: 0,
  overseas: -4,
};

/**
 * 中国大陆零售主流度微调分（+4 / +2 / 0 / -4）：
 * - 仅在默认推荐排序中让御三家与国内高频品牌优先、偏海外/小众品牌靠后；
 * - 绝不盖过兼容阻断、预算控制、世代优先与用户明确点名。
 */
export function cnBrandMarketScore(
  category: BuildItemCategory,
  manufacturer?: string | null,
  name?: string | null,
): { score: number; tier: CnBrandMarketTier; brand: string | null } {
  const matched = matchTier12Brand(manufacturer, name);
  if (!matched) return { score: 0, tier: "neutral", brand: null };
  const table = CN_BRAND_TIERS[category];
  if (!table) return { score: 0, tier: "neutral", brand: matched.canonical };
  if (table.cn_tier1.includes(matched.canonical)) {
    return { score: CN_BRAND_SCORE.cn_tier1, tier: "cn_tier1", brand: matched.canonical };
  }
  if (table.cn_tier2.includes(matched.canonical)) {
    return { score: CN_BRAND_SCORE.cn_tier2, tier: "cn_tier2", brand: matched.canonical };
  }
  if (table.overseas.includes(matched.canonical)) {
    return { score: CN_BRAND_SCORE.overseas, tier: "overseas", brand: matched.canonical };
  }
  return { score: 0, tier: "neutral", brand: matched.canonical };
}
