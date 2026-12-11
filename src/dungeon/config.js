// Dungeon system tuning values (phase 1). Every number that may be rebalanced lives here (SA NFR-6).

export const STATS = ['str', 'con', 'int', 'agi', 'def', 'eva'];

export const config = {
    unlockCost: 15,

    // Reset tier by the `end` string the game passes to tagEvent('reset').
    resets: {
        'mad': 1,
        'bioseed': 2, 'cataclysm': 2,
        'blackhole': 3, 'vacuum': 3,
        'ascend': 4, 'descension': 4, 'terraform': 4, 'ai apocalypse': 4,
        'apotheosis': 5, 'matrix': 5, 'retired': 5, 'eden': 5
    },
    tierExp: { 1: 100, 2: 250, 3: 600, 4: 1500, 5: 3000 },

    exp: { base: 100, growth: 1.15 },
    caps: [20, 40, 60, 80, 100],
    // capBreak[i] unlocks caps[i]; `any` lists alternative [prestige resource, amount] pairs.
    capBreak: {
        1: { open: true, any: [['Phage', 20], ['AntiPlasmid', 20]] },
        2: { open: true, any: [['Dark', 1]] },
        3: { open: false, any: [['Harmony', 1], ['AICore', 1]] },
        4: { open: false, any: [['Artifact', 1], ['Blood_Stone', 1], ['Supercoiled', 1]] }
    },

    classBase: 5,
    classMaxLevel: 20,
    trainCost: { base: 5, growth: 1.25 },
    promote: { heroLevel: 20, classLevel: 10, proof: 1 },
    classes: {
        warrior:   { base: true, dmg: 'phys', main: ['str', 'con'], growth: [3, 1], skills: ['smash', 'taunt'], adv: ['berserker', 'knight'] },
        mage:      { base: true, dmg: 'magic', main: ['int'], growth: [3, 1], skills: ['fireball', 'heal'], adv: ['elementalist', 'priest'] },
        ranger:    { base: true, dmg: 'phys', main: ['agi', 'eva'], growth: [3, 1], skills: ['combo', 'dodge'], adv: ['assassin', 'archer'] },
        guard:     { base: true, dmg: 'phys', main: ['def', 'con'], growth: [3, 1], skills: ['block', 'protect'], adv: ['paladin', 'bastion'] },
        berserker: { from: 'warrior', dmg: 'phys', main: ['str', 'con'], growth: [4, 1], skills: ['smash', 'rage'] },
        knight:    { from: 'warrior', dmg: 'phys', main: ['str', 'def'], growth: [4, 1], skills: ['smash', 'taunt'] },
        elementalist: { from: 'mage', dmg: 'magic', main: ['int'], growth: [4, 1], skills: ['fireball', 'storm'] },
        priest:    { from: 'mage', dmg: 'magic', main: ['int', 'con'], growth: [4, 1], skills: ['heal', 'blessing'] },
        assassin:  { from: 'ranger', dmg: 'phys', main: ['agi', 'str'], growth: [4, 1], skills: ['combo', 'backstab'] },
        archer:    { from: 'ranger', dmg: 'phys', main: ['agi', 'eva'], growth: [4, 1], skills: ['combo', 'volley'] },
        paladin:   { from: 'guard', dmg: 'phys', main: ['def', 'con'], growth: [4, 1], skills: ['block', 'heal'] },
        bastion:   { from: 'guard', dmg: 'phys', main: ['def', 'eva'], growth: [4, 1], skills: ['block', 'protect'] }
    },
    // Skill slots: first skill at class level 5, second at 10.
    skillLevels: [5, 10],
    skillCost: [1, 3],  // arcane materials
    // Effects used by the combat simulation.
    skills: {
        smash:    { every: 3, mult: 2 },
        taunt:    { dmgTaken: 0.85 },
        fireball: { every: 3, mult: 2.2 },
        heal:     { hpBelow: 0.5, heal: 0.3, once: true },
        combo:    { every: 2, hits: 2, mult: 0.7 },
        dodge:    { evaMult: 1.25 },
        block:    { dmgTaken: 0.75 },
        protect:  { hpBelow: 0.3, shield: 0.5, once: true },
        rage:     { hpBelow: 0.5, atkMult: 1.5 },
        storm:    { every: 4, mult: 3 },
        blessing: { regen: 0.05 },
        backstab: { first: 3 },
        volley:   { every: 3, hits: 3, mult: 0.8 }
    },

    rarity: {
        1: { affixes: 1, range: [1, 3], decomposeExp: 20 },
        2: { affixes: 2, range: [2, 5], decomposeExp: 50 },
        3: { affixes: 3, range: [4, 8], decomposeExp: 120 },
        4: { affixes: 4, range: [6, 12], decomposeExp: 300 },
        5: { affixes: 5, range: [10, 18], decomposeExp: 600 }
    },
    genusStat: {
        giant: 'str', carnivore: 'str', heat: 'str', demonic: 'str',
        herbivore: 'con', omnivore: 'con', plant: 'con', polar: 'con',
        fey: 'int', angelic: 'int', synthetic: 'int', eldritch: 'int',
        avian: 'agi', insectoid: 'agi',
        reptilian: 'def', fungi: 'def', sand: 'def',
        small: 'eva', aquatic: 'eva'
        // humanoid, hybrid and unknown genera roll a random stat
    },
    relicSlots: { base: 1, every: 10, max: 6 },

    achievement: { starsPerPercent: 50, cap: 0.30 },

    dungeon: {
        floors: 5,
        floorMs: 120000,
        maxRounds: 30,
        floorHeal: 0.2,
        difficulty: { normal: 1, hard: 2, hell: 4 },
        monster: { str: 8, con: 6, int: 0, agi: 6, def: 4, eva: 4, dmg: 'phys' },
        floorGrowth: 0.15,
        bossHp: 3,
        historyMax: 10
    },
    rewards: {
        floorCoins: 10, floorTrain: 1, arcaneFrom: 'hard',
        bossCoins: 50, bossProof: 1,
        firstClear: 100, dailyCap: 500
    },
    shop: {
        card_small: { price: 60, card: 'small' },
        card_mid:   { price: 200, card: 'mid', daily: 3 },
        card_large: { price: 550, card: 'large', weekly: 2 },
        train_pack: { price: 120, mats: { train: 10 } }
    },
    // Phase 3 rooms.
    party: {
        maxMembers: 4,
        musterMs: 30 * 60 * 1000,
        earlyStartMin: 2,
        hpPerMember: 1,
        bonusPerMember: 0.10,
        codeChars: 'ABCDEFGHJKMNPQRSTUVWXYZ23456789',
        codeLength: 6,
        joinFailsPerMinute: 10,
        keepDays: 7,
        ticketMs: 60000
    },
    cards: { small: 360, mid: 1440, large: 4320 },
    cardPoolMax: 103680,

    // Phase 2 backend. `url` is set after the first deploy; localStorage.dungeonServer overrides it for local dev.
    server: {
        url: 'https://evolve-dungeon.evolve-dungeon-server.workers.dev',
        timeoutMs: 10000,
        syncMs: 60000,
        migrateCap: { coins: 10000, train: 1000, arcane: 1000, proof: 1000 },
        signupsPerIpDay: 5,
        maxAccounts: 200,
        requestsPerMinute: 60,
        snapshotStatMax: 10000,
        claimedItemsKeep: 200
    }
};
