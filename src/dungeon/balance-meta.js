// Labels, units and limits for the balance table form (SD 4a section 4.2). A field without an entry here
// still shows up, labelled by its path. `*` matches one path segment; `**` at the end matches the rest.
import { config, STATS } from './config.js';

export const NAMES = {
    str: '力量', con: '體質', int: '智力', agi: '敏捷', def: '防禦', eva: '閃避',
    warrior: '戰士', mage: '法師', ranger: '遊俠', guard: '守衛', berserker: '狂戰士', knight: '騎士',
    elementalist: '元素使', priest: '祭司', assassin: '刺客', archer: '弓箭手', paladin: '聖騎士', bastion: '堡壘',
    smash: '重擊', taunt: '挑釁', fireball: '火球', heal: '治療', combo: '連擊', dodge: '閃身', block: '格擋',
    protect: '守護', rage: '狂怒', storm: '風暴', blessing: '祝福', backstab: '背刺', volley: '齊射',
    normal: '普通', hard: '困難', hell: '地獄',
    card_small: '小加速卡', card_mid: '中加速卡', card_large: '大加速卡', train_pack: '訓練手冊包',
    mad: 'MAD', bioseed: '生物播種', cataclysm: '大災變', blackhole: '黑洞', vacuum: '真空崩潰',
    ascend: '飛升', descension: '降臨', terraform: '地球化', 'ai apocalypse': 'AI 末日',
    apotheosis: '神化', matrix: '矩陣', retired: '退休', eden: '伊甸',
    giant: '巨人', carnivore: '肉食', heat: '炎熱', demonic: '惡魔', herbivore: '草食', omnivore: '雜食', plant: '植物',
    polar: '極地', fey: '妖精', angelic: '天使', synthetic: '合成', eldritch: '異界', avian: '鳥類', insectoid: '昆蟲',
    reptilian: '爬蟲', fungi: '真菌', sand: '沙', small: '小型', aquatic: '水生'
};

export const GROUPS = [
    { id: 'shop', label: '商店', paths: ['shop.**'] },
    { id: 'rewards', label: '獎勵與加速卡', paths: ['rewards.**', 'cards.**', 'cardPoolMax'] },
    { id: 'monster', label: '怪物與副本', paths: ['dungeon.**'] },
    { id: 'party', label: '組隊', paths: ['party.**'] },
    { id: 'hero', label: '英雄等級', paths: ['unlockCost', 'resets.**', 'tierExp.**', 'exp.**', 'caps.**', 'capBreak.**'] },
    { id: 'class', label: '職業', paths: ['classBase', 'classMaxLevel', 'trainCost.**', 'promote.**', 'classes.**', 'skillLevels.**', 'skillCost.**'] },
    { id: 'skill', label: '技能', paths: ['skills.**'] },
    { id: 'relic', label: '遺物與成就', paths: ['rarity.**', 'genusStat.**', 'relicSlots.**', 'achievement.**'] }
];

// Technical values that are not balance (SD 4.1).
export const EXCLUDE = [
    'server.**', 'party.codeChars', 'party.codeLength', 'party.joinFailsPerMinute', 'party.ticketMs', 'party.keepDays',
    'classes.*.base', 'dungeon.historyMax'
];

// String fields that may be changed, with their options.
export const ENUMS = {
    'rewards.arcaneFrom': () => Object.keys(config.dungeon.difficulty),
    'genusStat.*': () => STATS.slice()
};

const MIN = 60000;
const CARD_MIN = 24; // card pool units: 1 game day = 2.5 seconds, so 24 per minute

export const FIELDS = {
    // shop
    'shop.*.price': { label: '{1}價格', unit: '幣', int: true },
    'shop.*.daily': { label: '{1}每日限購', unit: '個', int: true },
    'shop.*.weekly': { label: '{1}每週限購', unit: '個', int: true },
    'shop.*.mats.train': { label: '{1}內含訓練手冊', unit: '本', int: true },
    // rewards
    'rewards.floorCoins': { label: '每層獎勵幣（× 難度倍率）', unit: '幣' },
    'rewards.floorTrain': { label: '每層訓練手冊（× 難度倍率）', unit: '本' },
    'rewards.arcaneFrom': { label: '從哪個難度開始掉奧術粉塵' },
    'rewards.bossCoins': { label: '首領獎勵幣（× 難度倍率）', unit: '幣' },
    'rewards.bossProof': { label: '首領勇氣之證', unit: '個', int: true },
    'rewards.firstClear': { label: '每日首次通關獎勵', unit: '幣', int: true },
    'rewards.dailyCap': { label: '每日獎勵幣上限', unit: '幣', int: true },
    'cards.small': { label: '小加速卡時間', unit: '分鐘', scale: CARD_MIN, int: true, min: 1 },
    'cards.mid': { label: '中加速卡時間', unit: '分鐘', scale: CARD_MIN, int: true, min: 1 },
    'cards.large': { label: '大加速卡時間', unit: '分鐘', scale: CARD_MIN, int: true, min: 1 },
    'cardPoolMax': { label: '加速池上限', unit: '分鐘', scale: CARD_MIN, int: true, min: 1 },
    // dungeon
    'dungeon.floors': { label: '副本層數（最後一層是首領）', unit: '層', int: true, min: 1, max: 10 },
    'dungeon.floorMs': { label: '每層時間', unit: '分鐘', scale: MIN, int: true, min: 1000, max: 3600000 },
    'dungeon.maxRounds': { label: '每層回合上限（超過算失敗）', unit: '回合', int: true, min: 1, max: 1000 },
    'dungeon.floorHeal': { label: '每過一層回復（最大血量比例）', max: 1 },
    'dungeon.difficulty.*': { label: '{1}怪物倍率', min: 0.01, max: 1000 },
    'dungeon.monster.*': { label: '怪物基礎{1}' },
    'dungeon.floorGrowth': { label: '每層怪物成長（比例）', max: 10 },
    'dungeon.bossHp': { label: '首領血量倍率', min: 0.01, max: 1000 },
    // party
    'party.maxMembers': { label: '房間人數上限', unit: '人', int: true, min: 1, max: 4 },
    'party.musterMs': { label: '集結時間', unit: '分鐘', scale: MIN, int: true, min: 1000, max: 86400000 },
    'party.earlyStartMin': { label: '至少幾人才能提早出發', unit: '人', int: true, min: 1, max: 4 },
    'party.hpPerMember': { label: '每多一人怪物血量增加（倍）', max: 10 },
    'party.bonusPerMember': { label: '每多一人獎勵加成（比例）', max: 10 },
    // hero
    'unlockCost': { label: '解鎖地下城所需質體', int: true },
    'resets.*': { label: '{1}的重置等級', int: true, min: 1, max: 5 },
    'tierExp.*': { label: '重置等級 {1} 的英雄經驗', int: true },
    'exp.base': { label: '升級經驗基礎值', int: true, min: 1 },
    'exp.growth': { label: '升級經驗每級成長倍率', min: 1, max: 10 },
    'caps.*': { label: '等級上限第 {1} 段', int: true, min: 1, max: 1000 },
    'capBreak.*.open': { label: '開放第 {1} 次突破' },
    'capBreak.*.any.*.1': { label: '第 {1} 次突破所需資源（選項 {2}）數量', int: true, min: 1 },
    // classes
    'classBase': { label: '職業基礎屬性', int: true },
    'classMaxLevel': { label: '職業等級上限', int: true, min: 1, max: 100 },
    'trainCost.base': { label: '訓練費用基礎值（訓練手冊）', int: true, min: 1 },
    'trainCost.growth': { label: '訓練費用每級成長倍率', min: 1, max: 10 },
    'promote.heroLevel': { label: '轉職所需英雄等級', int: true, min: 1 },
    'promote.classLevel': { label: '轉職所需原職業等級', int: true, min: 1 },
    'promote.proof': { label: '轉職所需勇氣之證', int: true },
    'classes.*.growth.0': { label: '{1}主屬性每級成長', max: 100 },
    'classes.*.growth.1': { label: '{1}其他屬性每級成長', max: 100 },
    'skillLevels.*': { label: '第 {1} 個技能（從 0 起算）所需職業等級', int: true, min: 1 },
    'skillCost.*': { label: '第 {1} 個技能（從 0 起算）所需奧術粉塵', int: true },
    // skills
    'skills.*.every': { label: '{1}：每幾回合發動', unit: '回合', int: true, min: 1, max: 100 },
    'skills.*.mult': { label: '{1}：傷害倍率', max: 100 },
    'skills.*.hits': { label: '{1}：攻擊次數', int: true, min: 1, max: 20 },
    'skills.*.dmgTaken': { label: '{1}：受到傷害倍率', max: 10 },
    'skills.*.hpBelow': { label: '{1}：血量低於此比例時發動', max: 1 },
    'skills.*.heal': { label: '{1}：治療量（最大血量比例）', max: 10 },
    'skills.*.once': { label: '{1}：每層只發動一次' },
    'skills.*.evaMult': { label: '{1}：閃避倍率', max: 10 },
    'skills.*.shield': { label: '{1}：護盾（最大血量比例）', max: 10 },
    'skills.*.atkMult': { label: '{1}：攻擊倍率', max: 100 },
    'skills.*.regen': { label: '{1}：每回合回血（最大血量比例）', max: 1 },
    'skills.*.first': { label: '{1}：前幾回合雙倍傷害', unit: '回合', int: true, max: 100 },
    // relics and achievements
    'rarity.*.affixes': { label: '{1} 星遺物詞條數', int: true, max: 20 },
    'rarity.*.range.0': { label: '{1} 星遺物詞條最小值', int: true },
    'rarity.*.range.1': { label: '{1} 星遺物詞條最大值', int: true },
    'rarity.*.decomposeExp': { label: '{1} 星遺物分解經驗', int: true },
    'genusStat.*': { label: '{1}種族遺物的第一個詞條' },
    'relicSlots.base': { label: '遺物欄位基礎數', int: true },
    'relicSlots.every': { label: '每幾級英雄等級多一個遺物欄', int: true, min: 1 },
    'relicSlots.max': { label: '遺物欄位上限', int: true, max: 20 },
    'achievement.starsPerPercent': { label: '每幾顆成就星 +1% 屬性', int: true, min: 1 },
    'achievement.cap': { label: '成就加成上限（比例）', max: 10 }
};
