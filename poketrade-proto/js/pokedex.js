// ==========================================================================
// PokéTrade Board — PokeAPI 1,025 Species Cache, Multilingual Search & Forms
// Read-only GET fetch (zero user data sent). Full offline fallback included.
// ==========================================================================

import { getFormLabel } from './i18n.js';
import { shouldUseSilhouette, getSilhouetteUrl } from './display-images.js';

export const POKEDEX_SCHEMA_VERSION = 2;
export const SPRITE_CACHE_NAME = 'poketrade-sprites-v1';
const POKEDEX_CACHE_KEY = `poketrade_board_pokedex_v${POKEDEX_SCHEMA_VERSION}`;
const BUNDLED_POKEDEX_URL = './data/pokedex-bundle.json';
const BUNDLED_THAI_NAMES_URL = './data/pokedex-th.json';
const POKEAPI_CSV_URL =
  'https://raw.githubusercontent.com/PokeAPI/pokeapi/master/data/v2/csv/pokemon_species_names.csv';
const POKEAPI_SPECIES_CSV_URL =
  'https://raw.githubusercontent.com/PokeAPI/pokeapi/master/data/v2/csv/pokemon_species.csv';

// Fixed Ultra Beasts list (11 species — PokeAPI has no dedicated UB column)
export const ULTRA_BEAST_DEX = new Set([
  793, // Nihilego / ウツロイド
  794, // Buzzwole / マッシブーン
  795, // Pheromosa / フェローチェ
  796, // Xurkitree / デンジュモク
  797, // Celesteela / テッカグヤ
  798, // Kartana / カミツルギ
  799, // Guzzlord / アクジキング
  803, // Poipole / ベベノム
  804, // Naganadel / アーゴヨン
  805, // Stakataka / ツンデツンデ
  806  // Blacephalon / ズガドーン
]);

// Exceptions: The ONLY Mythical Pokémon tradable in Pokémon GO
export const TRADABLE_MYTHICAL_DEX = new Set([
  808, // Meltan / メルタン
  809  // Melmetal / メルメタル
]);

// Complete Gen 1-9 offline fallback sets (overridden/synced by PokeAPI pokemon_species.csv)
const FALLBACK_LEGENDARY_DEX = [
  144, 145, 146, 150, 243, 244, 245, 249, 250,
  377, 378, 379, 380, 381, 382, 383, 384,
  480, 481, 482, 483, 484, 485, 486, 487, 488,
  638, 639, 640, 641, 642, 643, 644, 645, 646,
  716, 717, 718, 772, 773, 785, 786, 787, 788, 789, 790, 791, 792, 800,
  888, 889, 890, 891, 892, 894, 895, 896, 897, 898, 905,
  1001, 1002, 1003, 1004, 1007, 1008, 1014, 1015, 1016, 1017, 1024
];

const FALLBACK_MYTHICAL_DEX = [
  151, 251, 385, 386, 489, 490, 491, 492, 493, 494,
  647, 648, 649, 719, 720, 721, 801, 802, 807, 808, 809, 893, 1025
];

// Popular trade Pokémon IDs for Rapid-Tap mode
// Generation / Region Dex ranges (add a single row here for future generations)
export const POKEDEX_REGIONS = [
  { id: 'gen1', i18nKey: 'regionGen1', start: 1, end: 151 },
  { id: 'gen2', i18nKey: 'regionGen2', start: 152, end: 251 },
  { id: 'gen3', i18nKey: 'regionGen3', start: 252, end: 386 },
  { id: 'gen4', i18nKey: 'regionGen4', start: 387, end: 493 },
  { id: 'gen5', i18nKey: 'regionGen5', start: 494, end: 649 },
  { id: 'gen6', i18nKey: 'regionGen6', start: 650, end: 721 },
  { id: 'gen7', i18nKey: 'regionGen7', start: 722, end: 809 },
  { id: 'gen8', i18nKey: 'regionGen8', start: 810, end: 905 },
  { id: 'gen9', i18nKey: 'regionGen9', start: 906, end: 1025 }
];

export const POPULAR_TRADE_DEX = [
  25, 131, 144, 145, 146, 150, 201, 249, 250, 382, 383, 384,
  448, 483, 484, 487, 643, 644, 666, 676, 716, 717, 800, 888, 889, 892
];

// Built-in Thai names (PokeAPI CSV omits Thai) + offline boot dictionary
// Compact format: [dex, ja, en, zhTW, zhCN, ko, de, th]
const BUILTIN_ROWS = [
  [1, 'フシギダネ', 'Bulbasaur', '妙蛙種子', '妙蛙种子', '이상해씨', 'Bisasam', 'ฟุชิกิดาเนะ'],
  [3, 'フシギバナ', 'Venusaur', '妙蛙花', '妙蛙花', '이상해꽃', 'Bisaflor', 'ฟุชิกิบานะ'],
  [4, 'ヒトカゲ', 'Charmander', '小火龍', '小火龙', '파이리', 'Glumanda', 'ฮิโตคาเงะ'],
  [6, 'リザードン', 'Charizard', '噴火龍', '喷火龙', '리자몽', 'Glurak', 'ลิซาร์ดอน'],
  [7, 'ゼニガメ', 'Squirtle', '傑尼龜', '杰尼龟', '꼬부기', 'Schiggy', 'เซนิกาเมะ'],
  [9, 'カメックス', 'Blastoise', '水箭龜', '水箭龟', '거북왕', 'Turtok', 'คาเม็กซ์'],
  [25, 'ピカチュウ', 'Pikachu', '皮卡丘', '皮卡丘', '피카츄', 'Pikachu', 'พิคาชู'],
  [94, 'ゲンガー', 'Gengar', '耿鬼', '耿鬼', '팬텀', 'Gengar', 'เก็งกา'],
  [115, 'ガルーラ', 'Kangaskhan', '袋獸', '袋兽', '캥카', 'Kangama', 'การูรา'],
  [122, 'バリヤード', 'Mr. Mime', '魔牆人偶', '魔墙人偶', '마임맨', 'Pantimos', 'บาร์เรียด'],
  [128, 'ケンタロス', 'Tauros', '肯泰羅', '肯泰罗', '켄타로스', 'Tauros', 'เคนเทารอส'],
  [130, 'ギャラドス', 'Gyarados', '暴鯉龍', '暴鲤龙', '갸라도스', 'Garados', 'เกียราดอส'],
  [131, 'ラプラス', 'Lapras', '拉普拉斯', '拉普拉斯', '라프라스', 'Lapras', 'ลาพลาซ'],
  [133, 'イーブイ', 'Eevee', '伊布', '伊布', '이브이', 'Evoli', 'อีวุย'],
  [143, 'カビゴン', 'Snorlax', '卡比獸', '卡比兽', '잠만보', 'Relaxo', 'คาบิกอน'],
  [144, 'フリーザー', 'Articuno', '急凍鳥', '急冻鸟', '프리져', 'Arktos', 'ฟรีเซอร์'],
  [145, 'サンダー', 'Zapdos', '閃電鳥', '闪电鸟', '썬더', 'Zapdos', 'ธันเดอร์'],
  [146, 'ファイヤー', 'Moltres', '火焰鳥', '火焰鸟', '파이어', 'Lavados', 'ไฟเยอร์'],
  [149, 'カイリュー', 'Dragonite', '快龍', '快龙', '망나뇽', 'Dragoran', 'ไคริว'],
  [150, 'ミュウツー', 'Mewtwo', '超夢', '超梦', '뮤츠', 'Mewtu', 'มิวทู'],
  [201, 'アンノーン', 'Unown', '未知圖騰', '未知图腾', '안농', 'Icognito', 'อันโนน'],
  [214, 'ヘラクロス', 'Heracross', '赫拉克羅斯', '赫拉克罗斯', '헤라크로스', 'Skaraborn', 'เฮราครอส'],
  [222, 'サニーゴ', 'Corsola', '太陽珊瑚', '太阳珊瑚', '코산호', 'Corasonn', 'ซันนีโก'],
  [243, 'ライコウ', 'Raikou', '雷公', '雷公', '라이코', 'Raikou', 'ไรโค'],
  [244, 'エンテイ', 'Entei', '炎帝', '炎帝', '앤테이', 'Entei', 'เอ็นเต'],
  [245, 'スイクン', 'Suicune', '水君', '水君', '스이쿤', 'Suicune', 'ซุยคูน'],
  [248, 'バンギラス', 'Tyranitar', '班基拉斯', '班基拉斯', '마기라스', 'Despotar', 'บันกิราส'],
  [249, 'ルギア', 'Lugia', '洛奇亞', '洛奇亚', '루기아', 'Lugia', 'ลูเกีย'],
  [250, 'ホウオウ', 'Ho-Oh', '鳳王', '凤王', '칠색조', 'Ho-Oh', 'โฮโอ'],
  [282, 'サーナイト', 'Gardevoir', '沙奈朵', '沙奈朵', '가디안', 'Guardevoir', 'เซอไนท์'],
  [324, 'コータス', 'Torkoal', '煤炭龜', '煤炭龟', '코터스', 'Qurtel', 'โคทอยซ์'],
  [327, 'パッチール', 'Spinda', '晃晃斑', '晃晃斑', '얼루기', 'Pandir', 'พัทชีล'],
  [357, 'トロピウス', 'Tropius', '熱帶龍', '热带龙', '트로피우스', 'Tropius', 'โทรพิอุส'],
  [369, 'ジーランス', 'Relicanth', '古空棘魚', '古空棘鱼', '시라칸', 'Relicanth', 'จีแลนซ์'],
  [376, 'メタグロス', 'Metagross', '巨金怪', '巨金怪', '메타그로스', 'Metagross', 'เมทากรอส'],
  [380, 'ラティアス', 'Latias', '拉帝亞斯', '拉帝亚斯', '라티아스', 'Latias', 'ลาทิอาส'],
  [381, 'ラティオス', 'Latios', '拉帝歐斯', '拉帝欧斯', '라티오스', 'Latios', 'ลาทิโอส'],
  [382, 'カイオーガ', 'Kyogre', '蓋歐卡', '盖欧卡', '가이오가', 'Kyogre', 'ไคออกา'],
  [383, 'グラードン', 'Groudon', '固拉多', '固拉多', '그란돈', 'Groudon', 'กราดอน'],
  [384, 'レックウザ', 'Rayquaza', '烈空坐', '烈空坐', '레쿠쟈', 'Rayquaza', 'เร็คควอซา'],
  [417, 'パチリス', 'Pachirisu', '帕奇利茲', '帕奇利兹', '파치리스', 'Pachirisu', 'พาจิริซึ'],
  [441, 'ペラップ', 'Chatot', '聒噪鳥', '聒噪鸟', '페라페', 'Plaudagei', 'เพแรป'],
  [445, 'ガブリアス', 'Garchomp', '烈咬陸鯊', '烈咬陆鲨', '한카리아스', 'Knakrack', 'กาเบรียส'],
  [448, 'ルカリオ', 'Lucario', '路卡利歐', '路卡利欧', '루카리오', 'Lucario', 'ลูคาริโอ'],
  [455, 'マスキッパ', 'Carnivine', '尖牙籠', '尖牙笼', '무스틈니', 'Venuflibis', 'มัสคิปปา'],
  [483, 'ディアルガ', 'Dialga', '帝牙盧卡', '帝牙卢卡', '디아루가', 'Dialga', 'ดีอัลกา'],
  [484, 'パルキア', 'Palkia', '帕路奇亞', '帕路奇亚', '펄기아', 'Palkia', 'พัลเกีย'],
  [487, 'ギラティナ', 'Giratina', '騎拉帝納', '骑拉帝纳', '기라티나', 'Giratina', 'กิราตินา'],
  [488, 'クレセリア', 'Cresselia', '克雷色利亞', '克雷色利亚', '크레세리아', 'Cresselia', 'เครเซเลีย'],
  [561, 'シンボラー', 'Sigilyph', '象徵鳥', '象征鸟', '심보러', 'Symvolara', 'ซิมโบลา'],
  [626, 'バッフロン', 'Bouffalant', '爆炸頭水牛', '爆炸头水牛', '버프론', 'Bisofank', 'บัฟฟรอน'],
  [643, 'レシラム', 'Reshiram', '萊希拉姆', '莱希拉姆', '레시라무', 'Reshiram', 'เรชิรัม'],
  [644, 'ゼクロム', 'Zekrom', '捷克羅姆', '捷克罗姆', '제크로무', 'Zekrom', 'เซครอม'],
  [646, 'キュレム', 'Kyurem', '酋雷姆', '酋雷姆', '큐레무', 'Kyurem', 'คิวเรม'],
  [666, 'ビビヨン', 'Vivillon', '彩粉蝶', '彩粉蝶', '비비용', 'Vivillon', 'วิวิญอง'],
  [669, 'フラベベ', 'Flabébé', '花蓓蓓', '花蓓蓓', '플라베베', 'Flabébé', 'ฟลาเบเบ'],
  [676, 'トリミアン', 'Furfrou', '多麗米亞', '多丽米亚', '트리미앙', 'Coiffwaff', 'ทริมเมียน'],
  [701, 'ルチャブル', 'Hawlucha', '摔角鷹人', '摔角鹰人', '루차불', 'Resladero', 'ลูจาบูล'],
  [707, 'クレッフィ', 'Klefki', '鑰圈兒', '钥圈儿', '클레피', 'Clavion', 'เคลฟฟี'],
  [716, 'ゼルネアス', 'Xerneas', '哲爾尼亞斯', '哲尔尼亚斯', '제르네아스', 'Xerneas', 'เซอเนียส'],
  [717, 'イベルタル', 'Yveltal', '伊裴爾塔爾', '伊裴尔塔尔', '이벨타르', 'Yveltal', 'อีเวลทอล'],
  [741, 'オドリドリ', 'Oricorio', '花舞鳥', '花舞鸟', '춤추새', 'Choreogel', 'โอโดริโดริ'],
  [764, 'キュワワー', 'Comfey', '花療環環', '花疗环环', '큐아링', 'Curelei', 'คิววะวา'],
  [791, 'ソルガレオ', 'Solgaleo', '索爾迦雷歐', '索尔迦雷欧', '솔가레오', 'Solgaleo', 'โซลกาเลโอ'],
  [792, 'ルナアーラ', 'Lunala', '露奈雅拉', '露奈雅拉', '루나아라', 'Lunala', 'ลูนาอาลา'],
  [800, 'ネクロズマ', 'Necrozma', '奈克洛茲瑪', '奈克洛兹玛', '네크로즈마', 'Necrozma', 'เนครอสมา'],
  [812, 'ゴリランダー', 'Rillaboom', '轟擂金剛猩', '轰擂金刚猩', '고릴타', 'Gortrom', 'กอริลลันดา'],
  [815, 'エースバーン', 'Cinderace', '閃焰王牌', '闪焰王牌', '에이스번', 'Liberlo', 'เอสเบิร์น'],
  [818, 'インテレオン', 'Inteleon', '千面避役', '千面避役', '인텔리레온', 'Intelleon', 'อินเทเลียน'],
  [874, 'イシヘンジン', 'Stonjourner', '巨石丁', '巨石丁', '돌헨진', 'Humanolith', 'อิชิเฮนจิน'],
  [888, 'ザシアン', 'Zacian', '蒼響', '苍响', '자시안', 'Zacian', 'ซาเชียน'],
  [889, 'ザマゼンタ', 'Zamazenta', '藏瑪然特', '藏玛然特', '자마젠타', 'Zamazenta', 'ซามาเซนตา'],
  [892, 'ウーラオス', 'Urshifu', '武道熊師', '武道熊师', '우라오스', 'Wulaosu', 'วูลาโอส'],
  [151, 'ミュウ', 'Mew', '夢幻', '梦幻', '뮤', 'Mew', 'มิว'],
  [251, 'セレビィ', 'Celebi', '時拉比', '时拉比', '세레비', 'Celebi', 'เซเลบี'],
  [491, 'ダークライ', 'Darkrai', '達克萊伊', '达克莱伊', '다크라이', 'Darkrai', 'ดาร์กไร'],
  [793, 'ウツロイド', 'Nihilego', '虛吾伊德', '虚吾伊德', '텅비드', 'Anego', 'อุทซึรอยด์'],
  [794, 'マッシブーン', 'Buzzwole', '爆肌蚊', '爆肌蚊', '매시붕', 'Masskito', 'มัสชิบูน'],
  [795, 'フェローチェ', 'Pheromosa', '費洛美螂', '费洛美螂', '페로코체', 'Schabelle', 'เฟโรเช'],
  [796, 'デンジュモク', 'Xurkitree', '電束木', '电束木', '전수목', 'Voltriant', 'เด็นจูโมคุ'],
  [797, 'テッカグヤ', 'Celesteela', '鐵火輝夜', '铁火辉夜', '철화구야', 'Kaguron', 'เท็คคากูยะ'],
  [798, 'カミツルギ', 'Kartana', '紙御劍', '纸御剑', '종이신도', 'Katagami', 'คามิทซึรูกิ'],
  [799, 'アクジキング', 'Guzzlord', '惡食大王', '恶食大王', '악식킹', 'Schlingking', 'อคูจิคิง'],
  [803, 'ベベノム', 'Poipole', '毒貝比', '毒贝比', '베베놈', 'Venicro', 'เบเวนอม'],
  [804, 'アーゴヨン', 'Naganadel', '四顎針龍', '四颚针龙', '아고용', 'Agoyon', 'อาโกโยง'],
  [805, 'ツンデツンデ', 'Stakataka', '壘磊石', '垒磊石', '차곡차곡', 'Muramura', 'สึนเดะสึนเดะ'],
  [806, 'ズガドーン', 'Blacephalon', '砰頭小丑', '砰头小丑', '두파팡', 'Kopplosio', 'ซุกะโด้ง'],
  [808, 'メルタン', 'Meltan', '美錄坦', '美录坦', '멜탄', 'Meltan', 'เมลตัน'],
  [809, 'メルメタル', 'Melmetal', '美錄梅塔', '美录梅塔', '멜메탈', 'Melmetal', 'เมลเมทัล'],
  [901, 'ガチグマ', 'Ursaluna', '月月熊', '月月熊', '다투곰', 'Ursaluna', 'กาจิกุมะ']
];

const THAI_BY_DEX = new Map(BUILTIN_ROWS.map((r) => [r[0], r[7]]));

// Dedicated Visual Pickers for Special Species (Q6 Option 1)
const VIVILLON_ITEMS = [
  { code: 'viv_icy', swatch: '#E2F1F8' },
  { code: 'viv_polar', swatch: '#3B5998' },
  { code: 'viv_tundra', swatch: '#89CFF0' },
  { code: 'viv_continental', swatch: '#EAB308' },
  { code: 'viv_garden', swatch: '#16A34A' },
  { code: 'viv_elegant', swatch: '#7C3AED' },
  { code: 'viv_meadow', swatch: '#EC4899' },
  { code: 'viv_modern', swatch: '#EF4444' },
  { code: 'viv_marine', swatch: '#2563EB' },
  { code: 'viv_archipelago', swatch: '#B45309' },
  { code: 'viv_highplains', swatch: '#D97706' },
  { code: 'viv_sandstorm', swatch: '#D6B88D' },
  { code: 'viv_river', swatch: '#92400E' },
  { code: 'viv_monsoon', swatch: '#475569' },
  { code: 'viv_savanna', swatch: '#0EA5E9' },
  { code: 'viv_sun', swatch: '#F97316' },
  { code: 'viv_ocean', swatch: '#F43F5E' },
  { code: 'viv_jungle', swatch: '#15803D' }
];

const FLABEBE_ITEMS = [
  { code: 'fla_red', swatch: '#EF4444' },
  { code: 'fla_yellow', swatch: '#EAB308' },
  { code: 'fla_orange', swatch: '#F97316' },
  { code: 'fla_blue', swatch: '#3B82F6' },
  { code: 'fla_white', swatch: '#F8FAFC' }
];

const BURMY_ITEMS = [
  { code: 'bur_plant', swatch: '#16A34A' },
  { code: 'bur_sandy', swatch: '#D97706' },
  { code: 'bur_trash', swatch: '#EC4899' }
];

const SHELLOS_ITEMS = [
  { code: 'sh_west', swatch: '#EC4899' },
  { code: 'sh_east', swatch: '#0EA5E9' }
];

const DEERLING_ITEMS = [
  { code: 'sea_spring', swatch: '#F472B6' },
  { code: 'sea_summer', swatch: '#16A34A' },
  { code: 'sea_autumn', swatch: '#EA580C' },
  { code: 'sea_winter', swatch: '#94A3B8' }
];

const FORCES_ITEMS = [
  { code: 'incarnate', swatch: '#0F766E', hasArt: true },
  { code: 'therian', swatch: '#1E3A5F', hasArt: true }
];

const PUMPKABOO_ITEMS = [
  { code: 'size_s', swatch: '#F59E0B' },
  { code: 'size_m', swatch: '#EA580C' },
  { code: 'size_l', swatch: '#C2410C' },
  { code: 'size_xl', swatch: '#7C2D12' }
];

const SINISTEA_ITEMS = [
  { code: 'sin_phony', swatch: '#64748B' },
  { code: 'sin_antique', swatch: '#7C3AED' }
];

const POLTCHAGEIST_ITEMS = [
  { code: 'pol_counterfeit', swatch: '#64748B' },
  { code: 'pol_artisan', swatch: '#15803D' }
];

const GENDER_ART_ITEMS = [
  { code: 'gender_m', swatch: '#2563EB', hasArt: true },
  { code: 'gender_f', swatch: '#EC4899', hasArt: true }
];

const GENDER_SWATCH_ITEMS = [
  { code: 'gender_m', swatch: '#2563EB' },
  { code: 'gender_f', swatch: '#EC4899' }
];

const REGION_SWATCH = {
  normal: '#64748B',
  alola: '#0284C7',
  galar: '#9333EA',
  hisui: '#C2410C',
  paldea: '#D97706',
  origin: '#1E3A5F'
};

export const SPECIAL_PICKERS = {
  // Unown (A-Z, !, ? — multi-select)
  201: {
    multi: true,
    allowCostume: false,
    items: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ!?'.split('').map((ch) => ({
      code: ch,
      label: ch,
      swatch: '#14171F'
    }))
  },
  // Paldean Tauros (3 breeds + Normal)
  128: {
    multi: false,
    allowCostume: true,
    defaultCode: 'normal',
    items: [
      { code: 'normal', swatch: '#64748B', hasArt: true },
      { code: 'pal_combat', swatch: '#D97706', hasArt: true },
      { code: 'pal_blaze', swatch: '#DC2626', hasArt: true },
      { code: 'pal_aqua', swatch: '#2563EB', hasArt: true }
    ]
  },
  // Spinda (#1-9 + Heart)
  327: {
    multi: false,
    allowCostume: true,
    items: [
      ...Array.from({ length: 9 }, (_, i) => ({
        code: `spinda_${i + 1}`,
        swatch: '#F87171'
      })),
      { code: 'spinda_heart', swatch: '#EC4899' }
    ]
  },
  // Castform (4 weather forms)
  351: {
    multi: false,
    allowCostume: true,
    defaultCode: 'normal',
    items: [
      { code: 'normal', swatch: '#94A3B8', hasArt: true },
      { code: 'cas_sunny', swatch: '#EF4444', hasArt: true },
      { code: 'cas_rainy', swatch: '#3B82F6', hasArt: true },
      { code: 'cas_snowy', swatch: '#38BDF8', hasArt: true }
    ]
  },
  // Burmy & Wormadam (3 cloaks)
  412: { multi: false, allowCostume: true, items: BURMY_ITEMS },
  413: {
    multi: false,
    allowCostume: true,
    items: BURMY_ITEMS.map((it) => ({ ...it, hasArt: true }))
  },
  // Combee (Gender — Female evolves to Vespiquen)
  415: { multi: false, allowCostume: true, items: GENDER_SWATCH_ITEMS },
  // Cherrim (2 forms)
  421: {
    multi: false,
    allowCostume: true,
    items: [
      { code: 'che_overcast', swatch: '#7C3AED' },
      { code: 'che_sunshine', swatch: '#F472B6' }
    ]
  },
  // Shellos & Gastrodon (West / East Sea)
  422: { multi: false, allowCostume: true, items: SHELLOS_ITEMS },
  423: { multi: false, allowCostume: true, items: SHELLOS_ITEMS },
  // Rotom (6 forms)
  479: {
    multi: false,
    allowCostume: true,
    defaultCode: 'normal',
    items: [
      { code: 'normal', swatch: '#F97316', hasArt: true },
      { code: 'rot_heat', swatch: '#DC2626', hasArt: true },
      { code: 'rot_wash', swatch: '#2563EB', hasArt: true },
      { code: 'rot_frost', swatch: '#38BDF8', hasArt: true },
      { code: 'rot_fan', swatch: '#EAB308', hasArt: true },
      { code: 'rot_mow', swatch: '#16A34A', hasArt: true }
    ]
  },
  // Basculin (3 stripes)
  550: {
    multi: false,
    allowCostume: true,
    items: [
      { code: 'bas_red', swatch: '#EF4444', hasArt: true },
      { code: 'bas_blue', swatch: '#2563EB', hasArt: true },
      { code: 'bas_white', swatch: '#E2E8F0', hasArt: true }
    ]
  },
  // Deerling & Sawsbuck (4 seasons)
  585: { multi: false, allowCostume: true, items: DEERLING_ITEMS },
  586: { multi: false, allowCostume: true, items: DEERLING_ITEMS },
  // Forces of Nature (Tornadus, Thundurus, Landorus, Enamorus)
  641: { multi: false, allowCostume: true, defaultCode: 'incarnate', items: FORCES_ITEMS },
  642: { multi: false, allowCostume: true, defaultCode: 'incarnate', items: FORCES_ITEMS },
  645: { multi: false, allowCostume: true, defaultCode: 'incarnate', items: FORCES_ITEMS },
  905: { multi: false, allowCostume: true, defaultCode: 'incarnate', items: FORCES_ITEMS },
  // Scatterbug / Spewpa / Vivillon (18 patterns)
  664: { multi: false, allowCostume: true, items: VIVILLON_ITEMS },
  665: { multi: false, allowCostume: true, items: VIVILLON_ITEMS },
  666: { multi: false, allowCostume: true, items: VIVILLON_ITEMS },
  // Flabébé / Floette / Florges (5 colors)
  669: { multi: false, allowCostume: true, items: FLABEBE_ITEMS },
  670: { multi: false, allowCostume: true, items: FLABEBE_ITEMS },
  671: { multi: false, allowCostume: true, items: FLABEBE_ITEMS },
  // Furfrou (10 trims)
  676: {
    multi: false,
    allowCostume: true,
    items: [
      { code: 'fur_natural', swatch: '#F3F4F6' },
      { code: 'fur_heart', swatch: '#F472B6' },
      { code: 'fur_star', swatch: '#60A5FA' },
      { code: 'fur_diamond', swatch: '#FACC15' },
      { code: 'fur_debutante', swatch: '#FBBF24' },
      { code: 'fur_matron', swatch: '#A855F7' },
      { code: 'fur_dandy', swatch: '#22C55E' },
      { code: 'fur_lareine', swatch: '#3B82F6' },
      { code: 'fur_kabuki', swatch: '#DC2626' },
      { code: 'fur_pharaoh', swatch: '#CA8A04' }
    ]
  },
  // Meowstic (Male / Female)
  678: { multi: false, allowCostume: true, items: GENDER_ART_ITEMS },
  // Pumpkaboo & Gourgeist (4 sizes)
  710: { multi: false, allowCostume: true, items: PUMPKABOO_ITEMS },
  711: { multi: false, allowCostume: true, items: PUMPKABOO_ITEMS },
  // Oricorio (4 styles)
  741: {
    multi: false,
    allowCostume: true,
    items: [
      { code: 'ori_baile', swatch: '#DC2626', hasArt: true },
      { code: 'ori_pompom', swatch: '#FACC15', hasArt: true },
      { code: 'ori_pau', swatch: '#F472B6', hasArt: true },
      { code: 'ori_sensu', swatch: '#7C3AED', hasArt: true }
    ]
  },
  // Lycanroc (3 forms)
  745: {
    multi: false,
    allowCostume: true,
    items: [
      { code: 'lyc_midday', swatch: '#D97706', hasArt: true },
      { code: 'lyc_midnight', swatch: '#DC2626', hasArt: true },
      { code: 'lyc_dusk', swatch: '#F97316', hasArt: true }
    ]
  },
  // Salandit (Gender — Female evolves to Salazzle)
  757: { multi: false, allowCostume: true, items: GENDER_SWATCH_ITEMS },
  // Minior (7 Core Colors)
  774: {
    multi: false,
    allowCostume: false,
    defaultCode: 'min_red',
    items: [
      { code: 'min_red', swatch: '#EF4444' },
      { code: 'min_orange', swatch: '#F97316' },
      { code: 'min_yellow', swatch: '#EAB308' },
      { code: 'min_green', swatch: '#22C55E' },
      { code: 'min_blue', swatch: '#38BDF8' },
      { code: 'min_indigo', swatch: '#4F46E5' },
      { code: 'min_violet', swatch: '#A855F7' }
    ]
  },
  // Toxtricity (Amped / Low Key)
  849: {
    multi: false,
    allowCostume: true,
    items: [
      { code: 'tox_amped', swatch: '#EAB308', hasArt: true },
      { code: 'tox_lowkey', swatch: '#0284C7', hasArt: true }
    ]
  },
  // Sinistea & Polteageist (Phony / Antique)
  854: { multi: false, allowCostume: true, items: SINISTEA_ITEMS },
  855: { multi: false, allowCostume: true, items: SINISTEA_ITEMS },
  // Indeedee (Male / Female)
  876: { multi: false, allowCostume: true, items: GENDER_ART_ITEMS },
  // Urshifu (Single Strike / Rapid Strike)
  892: {
    multi: false,
    allowCostume: true,
    items: [
      { code: 'urs_single', swatch: '#1E293B', hasArt: true },
      { code: 'urs_rapid', swatch: '#2563EB', hasArt: true }
    ]
  },
  // Basculegion (Male / Female)
  902: { multi: false, allowCostume: true, items: GENDER_ART_ITEMS },
  // Oinkologne (Male / Female)
  916: { multi: false, allowCostume: true, items: GENDER_ART_ITEMS },
  // Maushold (Family of Four / Three)
  925: {
    multi: false,
    allowCostume: true,
    items: [
      { code: 'mau_four', swatch: '#94A3B8', hasArt: true },
      { code: 'mau_three', swatch: '#EAB308', hasArt: true }
    ]
  },
  // Squawkabilly (4 plumages)
  931: {
    multi: false,
    allowCostume: true,
    items: [
      { code: 'sq_green', swatch: '#16A34A', hasArt: true },
      { code: 'sq_blue', swatch: '#2563EB', hasArt: true },
      { code: 'sq_yellow', swatch: '#EAB308', hasArt: true },
      { code: 'sq_white', swatch: '#E2E8F0', hasArt: true }
    ]
  },
  // Tatsugiri (3 forms)
  978: {
    multi: false,
    allowCostume: true,
    items: [
      { code: 'tat_curly', swatch: '#F97316', hasArt: true },
      { code: 'tat_droopy', swatch: '#EC4899', hasArt: true },
      { code: 'tat_stretchy', swatch: '#EAB308', hasArt: true }
    ]
  },
  // Dudunsparce (Two / Three Segment)
  982: {
    multi: false,
    allowCostume: true,
    items: [
      { code: 'dud_two', swatch: '#EAB308', hasArt: true },
      { code: 'dud_three', swatch: '#0284C7', hasArt: true }
    ]
  },
  // Poltchageist & Sinistcha (Counterfeit / Artisan)
  1012: { multi: false, allowCostume: true, items: POLTCHAGEIST_ITEMS },
  1013: { multi: false, allowCostume: true, items: POLTCHAGEIST_ITEMS }
};

export function getSpecialPickerForDex(dex) {
  const id = Number(dex) || 0;
  if (!id) return null;
  if (SPECIAL_PICKERS[id]) return SPECIAL_PICKERS[id];

  // Dynamic regional / origin form picker from forms-artwork.json
  const avail = getAvailableFormsForDex(id);
  if (avail.length > 0) {
    return {
      multi: false,
      allowCostume: true,
      isRegional: true,
      defaultCode: 'normal',
      items: [
        { code: 'normal', swatch: REGION_SWATCH.normal, hasArt: true },
        ...avail.map((code) => ({
          code,
          swatch: REGION_SWATCH[code] || '#0F766E',
          hasArt: true
        }))
      ]
    };
  }
  return null;
}

export function getSpecialFormLabel(dex, code, lang = 'ja') {
  if (!code) return '';
  if (Number(dex) === 201) return String(code);
  const translated = getFormLabel(code, lang);
  if (translated && translated !== code) return translated;
  const picker = getSpecialPickerForDex(dex);
  if (!picker) return '';
  return picker.items.find((it) => it.code === code)?.label || code;
}

// Externalized regional / origin / Gigantamax artwork mapping (data/forms-artwork.json)
let FORMS_ARTWORK_MAP = { forms: {}, gmax: {} };

export async function loadFormsArtworkMap() {
  try {
    const res = await fetch('./data/forms-artwork.json');
    if (res.ok) {
      const json = await res.json();
      if (json && typeof json === 'object') {
        FORMS_ARTWORK_MAP = {
          forms: json.forms || {},
          gmax: json.gmax || {}
        };
      }
    }
  } catch {
    // Fallback gracefully to base dex artwork
  }
  return FORMS_ARTWORK_MAP;
}

export function getAvailableFormsForDex(dex) {
  const key = String(Number(dex) || 0);
  const entry = FORMS_ARTWORK_MAP.forms?.[key];
  return entry ? Object.keys(entry) : [];
}

export function hasGmaxForDex(dex) {
  const key = String(Number(dex) || 0);
  return Boolean(FORMS_ARTWORK_MAP.gmax?.[key]);
}

const FEMALE_HOME_ART_DEX = new Set([25, 449, 450, 521, 592, 593, 668]);

export function resolveArtworkDex(dex, opts = null) {
  const id = Number(dex) || 0;
  if (!id) return 0;
  if (opts && typeof opts === 'object') {
    const key = String(id);
    if (opts.gmax && FORMS_ARTWORK_MAP.gmax?.[key]) {
      return Number(FORMS_ARTWORK_MAP.gmax[key]);
    }
    const form = String(opts.form || '').toLowerCase();
    if (form && form !== 'normal' && FORMS_ARTWORK_MAP.forms?.[key]?.[form]) {
      return Number(FORMS_ARTWORK_MAP.forms[key][form]);
    }
    if ((!form || form === 'normal') && opts.gender === 'f' && FORMS_ARTWORK_MAP.forms?.[key]?.gender_f) {
      return Number(FORMS_ARTWORK_MAP.forms[key].gender_f);
    }
  }
  return id;
}

const VIVILLON_FORM_SLUG = {
  viv_icy: '666-icy-snow',
  viv_polar: '666-polar',
  viv_tundra: '666-tundra',
  viv_continental: '666-continental',
  viv_garden: '666-garden',
  viv_elegant: '666-elegant',
  viv_modern: '666-modern',
  viv_marine: '666-marine',
  viv_archipelago: '666-archipelago',
  viv_highplains: '666-high-plains',
  viv_sandstorm: '666-sandstorm',
  viv_river: '666-river',
  viv_monsoon: '666-monsoon',
  viv_savanna: '666-savanna',
  viv_sun: '666-sun',
  viv_ocean: '666-ocean',
  viv_jungle: '666-jungle'
};

const FURFROU_FORM_SLUG = {
  fur_heart: '676-heart',
  fur_star: '676-star',
  fur_diamond: '676-diamond',
  fur_debutante: '676-debutante',
  fur_matron: '676-matron',
  fur_dandy: '676-dandy',
  fur_lareine: '676-la-reine',
  fur_kabuki: '676-kabuki',
  fur_pharaoh: '676-pharaoh'
};
const FLABEBE_SUFFIX = {
  fla_red: 'red',
  fla_yellow: 'yellow',
  fla_orange: 'orange',
  fla_blue: 'blue',
  fla_white: 'white'
};
const SHELLOS_SUFFIX = { sh_west: 'west', sh_east: 'east' };
const DEERLING_SUFFIX = {
  sea_spring: 'spring',
  sea_summer: 'summer',
  sea_autumn: 'autumn',
  sea_winter: 'winter'
};
const BURMY_SUFFIX = { bur_plant: 'plant', bur_sandy: 'sandy', bur_trash: 'trash' };
const CHERRIM_SUFFIX = { che_overcast: 'overcast', che_sunshine: 'sunshine' };

function resolveVisualFormSlug(dex, opts) {
  if (!opts || typeof opts !== 'object') return '';
  const id = Number(dex) || 0;
  const f = String(opts.form || '').toLowerCase();
  if (!f || f === 'normal' || f === 'costume') return '';
  if (id === 666) return VIVILLON_FORM_SLUG[f] || '';
  if (id === 676) return FURFROU_FORM_SLUG[f] || '';
  if (id === 669 || id === 670 || id === 671) return FLABEBE_SUFFIX[f] ? `${id}-${FLABEBE_SUFFIX[f]}` : '';
  if (id === 422 || id === 423) return SHELLOS_SUFFIX[f] ? `${id}-${SHELLOS_SUFFIX[f]}` : '';
  if (id === 585 || id === 586) return DEERLING_SUFFIX[f] ? `${id}-${DEERLING_SUFFIX[f]}` : '';
  if (id === 412) return BURMY_SUFFIX[f] ? `412-${BURMY_SUFFIX[f]}` : '';
  if (id === 421) return CHERRIM_SUFFIX[f] ? `421-${CHERRIM_SUFFIX[f]}` : '';
  return '';
}

export function getArtworkUrl(dex, shiny = false, opts = null) {
  // Silhouette-by-default display mode (see display-images.js). The
  // conventional artwork is used when the user opted in, when no
  // silhouette source is configured yet, or when opts.conventional is
  // set by the image-load fallback after a silhouette failed to load.
  if (!opts?.conventional && shouldUseSilhouette()) {
    const silhouetteUrl = getSilhouetteUrl(dex);
    if (silhouetteUrl) return silhouetteUrl;
  }
  const formSlug = resolveVisualFormSlug(dex, opts);
  if (formSlug) {
    return shiny
      ? `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/home/shiny/${formSlug}.png`
      : `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/home/${formSlug}.png`;
  }
  const baseId = Number(dex) || 0;
  const fLower = String(opts?.form || '').toLowerCase();
  if (opts?.gender === 'f' && (!fLower || fLower === 'normal') && !opts?.gmax && FEMALE_HOME_ART_DEX.has(baseId)) {
    return shiny
      ? `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/home/shiny/female/${baseId}.png`
      : `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/home/female/${baseId}.png`;
  }
  const id = resolveArtworkDex(dex, opts);
  if (!id) return '';
  return shiny
    ? `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/official-artwork/shiny/${id}.png`
    : `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/official-artwork/${id}.png`;
}

export function getNormalArtworkUrl(dex, opts = null) {
  if (!opts?.conventional && shouldUseSilhouette()) {
    const silhouetteUrl = getSilhouetteUrl(dex);
    if (silhouetteUrl) return silhouetteUrl;
  }
  const formSlug = resolveVisualFormSlug(dex, opts);
  if (formSlug) {
    return `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/home/${formSlug}.png`;
  }
  const id = resolveArtworkDex(dex, opts);
  if (!id) return '';
  return `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/official-artwork/${id}.png`;
}

const DEFAULT_SPRITE_SLUGS = new Set([
  '422-west', '423-west', '585-spring', '586-spring', '412-plant', '421-overcast'
]);

export function getSpriteUrl(dex, shiny = false, opts = null) {
  if (!opts?.conventional && shouldUseSilhouette()) {
    const silhouetteUrl = getSilhouetteUrl(dex);
    if (silhouetteUrl) return silhouetteUrl;
  }
  const formSlug = resolveVisualFormSlug(dex, opts);
  if (formSlug && !DEFAULT_SPRITE_SLUGS.has(formSlug)) {
    return shiny
      ? `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/shiny/${formSlug}.png`
      : `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/${formSlug}.png`;
  }
  const id = resolveArtworkDex(dex, opts);
  if (!id) return '';
  return shiny
    ? `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/shiny/${id}.png`
    : `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/${id}.png`;
}

// 3-Stage Artwork Fallback: Shiny Artwork -> Normal Artwork -> Standard Sprite -> #Dex Badge
export function installPokeImgFallback() {
  window.__pokeImgFallback = function (img, dex) {
    const step = Number(img.dataset.fbStep || '0');
    // Silhouette mode must never fall back to conventional artwork:
    // a transient load error (lazy-load cancellation on re-render,
    // network hiccup) used to silently turn every silhouette back
    // into a real image, defeating the opt-out. Retry the silhouette
    // once, then show the dex badge instead.
    if (shouldUseSilhouette()) {
      if (step === 0) {
        img.dataset.fbStep = '1';
        img.loading = 'eager';
        const url = getSilhouetteUrl(dex);
        if (url) { img.src = `${url}?retry=1`; return; }
      }
      img.onerror = null;
      img.style.display = 'none';
      if (img.nextElementSibling) img.nextElementSibling.hidden = false;
      return;
    }
    if (step === 0) {
      img.dataset.fbStep = '1';
      img.src = getNormalArtworkUrl(dex, { conventional: true });
    } else if (step === 1) {
      img.dataset.fbStep = '2';
      img.src = getSpriteUrl(dex, false, { conventional: true });
    } else {
      img.onerror = null;
      img.style.display = 'none';
      if (img.nextElementSibling) img.nextElementSibling.hidden = false;
    }
  };
}

export const QUICK_SPECIAL_SPECIES = [
  { dex: 201, icon: '🔤', label: 'Unown (A–Z,!,?)' },
  { dex: 666, icon: '🦋', label: 'Vivillon (18)' },
  { dex: 676, icon: '🐩', label: 'Furfrou (10)' },
  { dex: 327, icon: '🐼', label: 'Spinda (#1–9+❤️)' },
  { dex: 741, icon: '🐦', label: 'Oricorio (4)' }
];

// Normalize Hiragana -> Katakana, remove diacritics/umlauts, lowercase
export function normalizeQuery(str) {
  if (!str) return '';
  let s = String(str).trim().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  // Convert Hiragana (U+3041..U+3096) to Katakana (U+30A1..U+30F6)
  s = s.replace(/[\u3041-\u3096]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0x60));
  // Handle German Eszett
  s = s.replace(/ß/g, 'ss');
  return s.toLowerCase().replace(/[\s\-_.'’]/g, '');
}

function rowToEntry(row) {
  const [dex, ja, en, zhTW, zhCN, ko, de, th] = row;
  const resolvedEn = en || ja || `#${dex}`;
  return {
    dex: Number(dex),
    names: {
      ja: ja || resolvedEn,
      en: resolvedEn,
      'zh-TW': zhTW || zhCN || resolvedEn,
      'zh-CN': zhCN || zhTW || resolvedEn,
      ko: ko || resolvedEn,
      de: de || resolvedEn,
      th: th || THAI_BY_DEX.get(Number(dex)) || resolvedEn
    }
  };
}

// Lightweight CSV line parser supporting quoted fields
function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

export class PokedexService {
  constructor() {
    this.byDex = new Map();
    this.list = [];
    this.nameIndex = new Map(); // normalizedName -> dex
    this.legendarySet = new Set(FALLBACK_LEGENDARY_DEX);
    this.mythicalSet = new Set(FALLBACK_MYTHICAL_DEX);
    this.source = 'builtin';
    this.updatedAt = null;
    this._thaiLoaded = false;
    this._thaiPromise = null;
    this._loadInitial();
  }

  _buildIndex(entries) {
    this.byDex.clear();
    this.nameIndex.clear();
    this.list = entries.sort((a, b) => a.dex - b.dex);

    for (const entry of this.list) {
      this.byDex.set(entry.dex, entry);
      for (const name of Object.values(entry.names)) {
        const key = normalizeQuery(name);
        if (key && !this.nameIndex.has(key)) {
          this.nameIndex.set(key, entry.dex);
        }
      }
    }
  }

  _loadInitial() {
    try {
      const raw = window.localStorage.getItem(POKEDEX_CACHE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.rows) && parsed.rows.length > 0) {
          this.source = parsed.source || 'api';
          this.updatedAt = parsed.updatedAt || null;
          if (Array.isArray(parsed.legendaryIds) && parsed.legendaryIds.length > 0) {
            this.legendarySet = new Set(parsed.legendaryIds.map(Number));
          }
          if (Array.isArray(parsed.mythicalIds) && parsed.mythicalIds.length > 0) {
            this.mythicalSet = new Set(parsed.mythicalIds.map(Number));
          }
          this._buildIndex(parsed.rows.map(rowToEntry));
          return;
        }
      }
    } catch {
      // Fall back to built-in
    }
    this.source = 'builtin';
    this._buildIndex(BUILTIN_ROWS.map(rowToEntry));
  }

  getStatus() {
    return {
      count: this.list.length,
      source: this.source,
      updatedAt: this.updatedAt,
      legendaryCount: this.legendarySet.size,
      mythicalCount: this.mythicalSet.size,
      ubCount: ULTRA_BEAST_DEX.size,
      tradableMythicalCount: TRADABLE_MYTHICAL_DEX.size
    };
  }

  isLegendary(dex) {
    const id = Number(dex);
    return this.legendarySet.has(id) && !ULTRA_BEAST_DEX.has(id);
  }

  isMythical(dex) {
    return this.mythicalSet.has(Number(dex));
  }

  isUltraBeast(dex) {
    return ULTRA_BEAST_DEX.has(Number(dex));
  }

  isTradableMythical(dex) {
    return TRADABLE_MYTHICAL_DEX.has(Number(dex));
  }

  isUntradableMythical(dex) {
    const id = Number(dex);
    return this.mythicalSet.has(id) && !TRADABLE_MYTHICAL_DEX.has(id);
  }

  getClassification(dex) {
    const id = Number(dex);
    const mythical = this.mythicalSet.has(id);
    const ub = ULTRA_BEAST_DEX.has(id);
    const legendary = this.legendarySet.has(id) && !ub;
    const tradableMythical = TRADABLE_MYTHICAL_DEX.has(id);
    return {
      legendary,
      mythical,
      ub,
      tradableMythical,
      untradableMythical: mythical && !tradableMythical
    };
  }

  getByDex(dex) {
    return this.byDex.get(Number(dex)) || null;
  }

  getNames(dex) {
    const entry = this.getByDex(dex);
    if (entry) return { ...entry.names };
    const fallback = `#${dex}`;
    return { ja: fallback, en: fallback, 'zh-TW': fallback, 'zh-CN': fallback, ko: fallback, th: fallback, de: fallback };
  }

  getPopularList() {
    return POPULAR_TRADE_DEX.map((d) => this.getByDex(d)).filter(Boolean);
  }

  // Returns regions that have entries in current dex + auto-catches future dex# > last end
  getAvailableRegions() {
    const out = [
      { id: 'popular', i18nKey: 'regionPopular', icon: '🔥' },
      { id: 'all', i18nKey: 'regionAll', icon: '📖' }
    ];
    let maxDefined = 0;
    for (const r of POKEDEX_REGIONS) {
      if (r.end > maxDefined) maxDefined = r.end;
      if (this.list.some((e) => e.dex >= r.start && e.dex <= r.end)) {
        out.push(r);
      }
    }
    if (this.list.some((e) => e.dex > maxDefined)) {
      out.push({ id: 'gen_other', i18nKey: 'regionGenOther', start: maxDefined + 1, end: Infinity });
    }
    return out;
  }

  getByRegion(regionId) {
    if (!regionId || regionId === 'popular') return this.getPopularList();
    if (regionId === 'all') return this.list;
    const def = POKEDEX_REGIONS.find((r) => r.id === regionId);
    if (def) {
      return this.list.filter((e) => e.dex >= def.start && e.dex <= def.end);
    }
    if (regionId === 'gen_other') {
      const maxDefined = POKEDEX_REGIONS.reduce((m, r) => Math.max(m, r.end), 0);
      return this.list.filter((e) => e.dex > maxDefined);
    }
    return this.getPopularList();
  }

  // Fuzzy multilingual search (supports #, Hiragana/Katakana, umlauts, all 7 langs)
  search(query, lang = 'ja', limit = 40) {
    const raw = String(query || '').trim();
    if (!raw) return this.getPopularList();

    const numMatch = raw.match(/^#?(\d{1,4})$/);
    if (numMatch) {
      const exactDex = Number(numMatch[1]);
      const exact = this.getByDex(exactDex);
      const prefixMatches = this.list.filter(
        (e) => e.dex !== exactDex && String(e.dex).startsWith(numMatch[1])
      );
      return [...(exact ? [exact] : []), ...prefixMatches].slice(0, limit);
    }

    const q = normalizeQuery(raw);
    if (!q) return this.getPopularList();

    const exactHits = [];
    const prefixHits = [];
    const partialHits = [];

    for (const entry of this.list) {
      const primary = normalizeQuery(entry.names[lang] || '');
      const en = normalizeQuery(entry.names.en || '');
      const ja = normalizeQuery(entry.names.ja || '');

      if (primary === q || en === q || ja === q) {
        exactHits.push(entry);
        continue;
      }
      if (primary.startsWith(q) || en.startsWith(q) || ja.startsWith(q)) {
        prefixHits.push(entry);
        continue;
      }
      // Search across all 7 languages for partial match
      const allMatch = Object.values(entry.names).some((n) => normalizeQuery(n).includes(q));
      if (allMatch) {
        partialHits.push(entry);
      }
    }

    return [...exactHits, ...prefixHits, ...partialHits].slice(0, limit);
  }

  // Resolve Pokémon name (any language / hiragana / dex#) to entry (for CSV bulk import)
  resolveByNameOrDex(input) {
    const raw = String(input || '').trim();
    if (!raw) return null;
    const num = raw.match(/^#?(\d{1,4})$/);
    if (num) return this.getByDex(Number(num[1]));

    const norm = normalizeQuery(raw);
    const exactDex = this.nameIndex.get(norm);
    if (exactDex) return this.getByDex(exactDex);

    // Try stripping common region prefixes (e.g., "ガラルサンダー", "Galarian Zapdos")
    const stripped = norm
      .replace(/^(アローラ|ガラル|ヒスイ|パルデア|オリジン|alolan|galarian|hisuian|paldean|origin)/, '');
    if (stripped && stripped !== norm) {
      const dex2 = this.nameIndex.get(stripped);
      if (dex2) return this.getByDex(dex2);
    }
    return null;
  }

  // On-demand load of official 1,008 Thai Pokémon names (cached via SW DATA_CACHE)
  async loadThaiNames(url = BUNDLED_THAI_NAMES_URL) {
    if (this._thaiLoaded) return false;
    if (this._thaiPromise) return this._thaiPromise;
    this._thaiPromise = (async () => {
      try {
        const res = await fetch(url, { method: 'GET' });
        if (!res || !res.ok) return false;
        const data = await res.json();
        let updated = 0;
        if (Array.isArray(data)) {
          for (let dex = 1; dex < data.length; dex++) {
            const name = data[dex];
            if (typeof name === 'string' && name) {
              THAI_BY_DEX.set(dex, name);
              updated++;
            }
          }
        } else if (data && typeof data === 'object') {
          for (const [k, name] of Object.entries(data)) {
            const dex = Number(k);
            if (dex > 0 && typeof name === 'string' && name) {
              THAI_BY_DEX.set(dex, name);
              updated++;
            }
          }
        }
        if (updated === 0) return false;
        let changed = false;
        for (const entry of this.list) {
          const official = THAI_BY_DEX.get(entry.dex);
          if (official && entry.names.th !== official) {
            entry.names.th = official;
            changed = true;
          }
        }
        this._thaiLoaded = true;
        if (changed) this._buildIndex(this.list);
        return changed;
      } catch {
        return false;
      } finally {
        this._thaiPromise = null;
      }
    })();
    return this._thaiPromise;
  }

  // Load bundled offline Pokédex JSON (Priority: newer localStorage API > bundled JSON > built-in seed)
  async loadBundledJson(url = BUNDLED_POKEDEX_URL) {
    try {
      const res = await fetch(url, { method: 'GET' });
      if (!res || !res.ok) return false;
      const data = await res.json();
      if (!Array.isArray(data?.rows) || data.rows.length === 0) return false;

      // Preserve newer/larger user-refreshed PokeAPI localStorage cache when present
      if (this.source === 'api' && this.list.length >= data.rows.length) {
        return false;
      }
      // Keep current list if bundle is only a smaller seed
      if (data.rows.length <= this.list.length && this.source !== 'builtin') {
        return false;
      }

      if (Array.isArray(data.legendaryIds) && data.legendaryIds.length > 0) {
        this.legendarySet = new Set(data.legendaryIds.map(Number));
      }
      if (Array.isArray(data.mythicalIds) && data.mythicalIds.length > 0) {
        this.mythicalSet = new Set(data.mythicalIds.map(Number));
      }
      this.source = data.rows.length >= 500 ? 'bundle' : 'builtin';
      this.updatedAt = data.generatedAt || null;
      this._buildIndex(data.rows.map(rowToEntry));
      return true;
    } catch {
      return false;
    }
  }

  // One-way parallel GET download of PokeAPI species names + classification CSVs
  async fetchAndCacheFromPokeApi() {
    const [namesRes, speciesRes] = await Promise.all([
      fetch(POKEAPI_CSV_URL, { method: 'GET', mode: 'cors' }),
      fetch(POKEAPI_SPECIES_CSV_URL, { method: 'GET', mode: 'cors' }).catch(() => null)
    ]);
    if (!namesRes.ok) throw new Error(`HTTP ${namesRes.status}`);

    const [text, speciesText] = await Promise.all([
      namesRes.text(),
      speciesRes && speciesRes.ok ? speciesRes.text() : Promise.resolve('')
    ]);

    // Parse is_legendary and is_mythical dynamically from CSV header
    if (speciesText) {
      const spLines = speciesText.split(/\r?\n/);
      if (spLines.length > 1) {
        const header = parseCsvLine(spLines[0]);
        const idxId = header.indexOf('id');
        const idxLeg = header.indexOf('is_legendary');
        const idxMyth = header.indexOf('is_mythical');
        if (idxId >= 0 && idxLeg >= 0 && idxMyth >= 0) {
          const legIds = new Set();
          const mythIds = new Set();
          for (let i = 1; i < spLines.length; i++) {
            const line = spLines[i];
            if (!line) continue;
            const cols = parseCsvLine(line);
            const id = Number(cols[idxId]);
            if (!id) continue;
            if (cols[idxLeg] === '1') legIds.add(id);
            if (cols[idxMyth] === '1') mythIds.add(id);
          }
          if (legIds.size > 0) this.legendarySet = legIds;
          if (mythIds.size > 0) this.mythicalSet = mythIds;
        }
      }
    }

    const lines = text.split(/\r?\n/);

    // Map: dex -> { ja, jaHrkt, en, zhTW, zhCN, ko, de }
    const map = new Map();
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      const cols = parseCsvLine(line);
      if (cols.length < 3) continue;
      const dex = Number(cols[0]);
      const langId = Number(cols[1]);
      const name = cols[2];
      if (!dex || !name) continue;

      let rec = map.get(dex);
      if (!rec) {
        rec = {};
        map.set(dex, rec);
      }
      if (langId === 11) rec.ja = name;
      else if (langId === 1) rec.jaHrkt = name;
      else if (langId === 9) rec.en = name;
      else if (langId === 4) rec.zhTW = name;
      else if (langId === 12) rec.zhCN = name;
      else if (langId === 3) rec.ko = name;
      else if (langId === 6) rec.de = name;
    }

    const rows = [];
    for (const [dex, r] of map.entries()) {
      const ja = r.ja || r.jaHrkt || r.en || `#${dex}`;
      const en = r.en || ja;
      rows.push([
        dex,
        ja,
        en,
        r.zhTW || r.zhCN || en,
        r.zhCN || r.zhTW || en,
        r.ko || en,
        r.de || en
      ]);
    }

    if (rows.length < 500) {
      throw new Error('Incomplete Pokédex CSV');
    }

    rows.sort((a, b) => a[0] - b[0]);
    const updatedAt = new Date().toISOString();
    this.source = 'api';
    this.updatedAt = updatedAt;
    this._buildIndex(rows.map(rowToEntry));

    try {
      window.localStorage.setItem(
        POKEDEX_CACHE_KEY,
        JSON.stringify({
          source: 'api',
          updatedAt,
          rows,
          legendaryIds: Array.from(this.legendarySet).sort((a, b) => a - b),
          mythicalIds: Array.from(this.mythicalSet).sort((a, b) => a - b)
        })
      );
    } catch (err) {
      console.warn('Could not persist Pokédex cache to localStorage:', err);
    }

    return this.getStatus();
  }
}


// Reusable display-only sorting helper (NEVER mutates source arrays -> QR indices stay intact)
export function sortPokemonItems(items, { sortKey = 'recent', sortDir = 'asc', lang = 'ja', pokedex = null, type = 'want' } = {}) {
  const arr = Array.isArray(items) ? items.slice() : [];
  const dirMul = sortDir === 'desc' ? -1 : 1;
  if (arr.length <= 1) return arr;
  // 'recent' source order is newest-first; desc reverses it to oldest-first.
  if (sortKey === 'recent') return dirMul === 1 ? arr : arr.reverse();

  const collator = new Intl.Collator(lang || 'en', { sensitivity: 'base', numeric: true });

  const getName = (it) => {
    const names = it.name || (pokedex ? pokedex.getNames(it.dex) : null);
    return (names && (names[lang] || names.en)) || `#${it.dex}`;
  };

  const getFormKey = (it) => {
    if (!it.form || it.form === 'normal') return '';
    return it.formLabel || it.form;
  };

  const getRarityScore = (it) => {
    let score = 0;
    if (it.shiny) score += 40;
    if (it.bg === 'location') score += 35;
    else if (it.bg === 'special') score += 25;
    if (it.gmax) score += 20;
    if (it.move) score += 10;
    if (pokedex) {
      if (pokedex.isLegendary(it.dex) || pokedex.isUltraBeast(it.dex)) score += 15;
      else if (pokedex.isTradableMythical(it.dex)) score += 12;
    }
    if (it.form && it.form !== 'normal') score += 8;
    return score;
  };

  const compareItems = (a, b) => {
    if (sortKey === 'dex') {
      if (a.dex !== b.dex) return Number(a.dex) - Number(b.dex);
      const fc = collator.compare(getFormKey(a), getFormKey(b));
      if (fc !== 0) return fc;
      return Number(Boolean(b.shiny)) - Number(Boolean(a.shiny));
    }

    if (sortKey === 'name') {
      const nc = collator.compare(getName(a), getName(b));
      if (nc !== 0) return nc;
      const fc = collator.compare(getFormKey(a), getFormKey(b));
      if (fc !== 0) return fc;
      if (Boolean(b.shiny) !== Boolean(a.shiny)) return Number(Boolean(b.shiny)) - Number(Boolean(a.shiny));
      return Number(a.dex) - Number(b.dex);
    }

    if (sortKey === 'rare') {
      const diff = getRarityScore(b) - getRarityScore(a);
      if (diff !== 0) return diff;
      if (a.dex !== b.dex) return Number(a.dex) - Number(b.dex);
      return collator.compare(getFormKey(a), getFormKey(b));
    }

    if (sortKey === 'qty' && type === 'offer') {
      const qa = Number(a.qty) || 0;
      const qb = Number(b.qty) || 0;
      if (qb !== qa) return qb - qa;
      return Number(a.dex) - Number(b.dex);
    }

    return 0;
  };
  arr.sort((a, b) => dirMul * compareItems(a, b));

  return arr;
}
