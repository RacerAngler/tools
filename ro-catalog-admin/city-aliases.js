// ==========================================================================
// Official 6-Language City & Event Aliases Dictionary for RO Catalog Admin (v1.5.11)
// Built-in: 540 verified official cities/prefectures (37 non-city quest/spotlight
// strings removed; Thai PUA normalized to standard Unicode).
// Supports dynamic KV 1-key override via setLiveCityTuples() (cat_city_aliases_v1).
// Boundary-safe CJK/Katakana/Hangul/Latin matching + longest-span subsumption.
// ==========================================================================

export const CITY_ALIAS_COUNT = 551;

// [en, ja, zh-TW, ko, th, de, ...extras]
export const BUILTIN_CITY_TUPLES = [
  ["Abashiri","網走市","Abashiri","Abashiri","Abashiri","Abashiri"],
  ["Abomey-Calavi","アボメ・カラヴィ","阿波美卡拉維","아보 메이-캘 라비","อาบอแม-กาลาวี","Abomey-Calavi"],
  ["Abu Dhabi","アブダビ","阿布達比","아부 다비","อาบูดาบี","Abu Dhabi"],
  ["Accra","アクラ","阿克拉","아크라","อักกรา","Accra"],
  ["Adelaide","アデレード","阿德雷德","애들레이드","แอดิเลด","Adelaide"],
  ["Aichi","愛知","愛知","아이치","ไอจิ","Aichi","愛知県","愛知縣"],
  ["Aizubange","会津坂下町","Aizubange","Aizubange","Aizubange","Aizubange"],
  ["Aizumisato","会津美里町","Aizumisato","Aizumisato","Aizumisato","Aizumisato"],
  ["Aizuwakamatsu","会津若松市","Aizuwakamatsu","Aizuwakamatsu","Aizuwakamatsu","Aizuwakamatsu"],
  ["Akaigawa","赤井川村","Akaigawa","Akaigawa","Akaigawa","Akaigawa"],
  ["Akita","秋田","秋田","아키타","อากิตะ","Akita","秋田県","秋田縣","秋田市"],
  ["Albuquerque","アルバカーキ","亞柏基市","앨버 커키","แอลบูเคอร์คี","Albuquerque"],
  ["Alexandria","アレクサンドリア","亞力山大港","알렉산드리아","อเล็กซานเดรีย","Alexandria"],
  ["Almaty","アルマトイ","阿拉木圖","알마티","อัลมาตี","Almaty"],
  ["Amman","アンマン","安曼","암만","อัมมาน","Amman"],
  ["Amsterdam","アムステルダム","阿姆斯特丹","암스테르담","อัมสเตอร์ดัม","Amsterdam"],
  ["Anaheim","アナハイム","安那翰","애너하임","แอนาไฮม์","Anaheim"],
  ["Anchorage","アンカレッジ","安克拉治","앵커리지","แองเคอเรจ","Anchorage"],
  ["Antananarivo","アンタナナリボ","安塔那那利佛","안타나나리보","อันตานานาริโว","Antananarivo"],
  ["Antwerp","アントワープ","安特衛普","앤트워프","แอนต์เวิร์ป","Antwerpen"],
  ["Aomori","青森","青森","아오모리","อาโอโมริ","Aomori","青森県","青森縣"],
  ["Asahi","朝日町","Asahi","Asahi","Asahi","Asahi"],
  ["Asahikawa","旭川市","Asahikawa","Asahikawa","Asahikawa","Asahikawa"],
  ["Ashgabat","アシガバート","阿什哈巴特","아시가 바트","อาชกาบัต","Aschgabat"],
  ["Ashoro","足寄町","Ashoro","Ashoro","Ashoro","Ashoro"],
  ["Asunción","アスンシオン","亞松森","아순시온","อะซุนซิออง","Asunción"],
  ["Athens","アテネ","雅典","아테네","เอเธนส์","Athen"],
  ["Atlanta","アトランタ","亞特蘭大","애틀랜타","แอตแลนตา","Atlanta"],
  ["Auckland","オークランド","奧克蘭市","오클랜드","ออกแลนด์","Auckland"],
  ["Awaji","淡路市","Awaji","Awaji","Awaji","Awaji"],
  ["Awara","あわら市","Awara","Awara","Awara","Awara"],
  ["Aya","綾町","Aya","Aya","Aya","Aya"],
  ["Ayagawa","綾川町","Ayagawa","Ayagawa","Ayagawa","Ayagawa"],
  ["Bali","バリ","峇里島","발리","บาหลี","Bali"],
  ["Bandar Seri Begawan","バンダル・スリ・ブガワン","斯里百家灣","반다르스리브가완","บันดาร์เสรีเบกาวัน","Bandar Seri Begawan"],
  ["Bangkok","バンコク","曼谷","방콕","กรุงเทพมหานคร","Bangkok"],
  ["Banjul","バンジュル","班竹","반줄","บันจูล","Banjul"],
  ["Barcelona","バルセロナ","巴塞隆納","바르셀로나","บาร์เซโลนา","Barcelona"],
  ["Beirut","ベイルート","貝魯特","베이루트","เบรุต","Beirut"],
  ["Belgrade","ベオグラード","貝爾格勒","베오그라드","เบลเกรด","Belgrad"],
  ["Belmopan","ベルモパン","貝爾墨邦","벨모판","เบลโมแพน","Belmopan"],
  ["Bengaluru","ベンガルール","班加羅爾","벵갈루루","บังคาลอร์","Bengaluru"],
  ["Berlin","ベルリン","柏林","베를린","เบอร์ลิน","Berlin"],
  ["Biei","美瑛町","Biei","Biei","Biei","Biei"],
  ["Bihoro","美幌町","Bihoro","Bihoro","Bihoro","Bihoro"],
  ["Birmingham","バーミンガム","伯明翰","버밍엄","เบอร์มิงแฮม","Birmingham"],
  ["Bishkek","ビシュケク","比斯凱克","비슈케크","บิชเคก","Bischkek"],
  ["Bissau","ビサウ","比索","비사우","บิสเซา","Bissau"],
  ["Bogotá","ボゴタ","波哥大","보고타","โบโกตา","Bogotá"],
  ["Boise","ボイシ","波易斯","보이시","บอยซี","Boise"],
  ["Boston","ボストン","波士頓","보스턴","บอสตัน","Boston"],
  ["Brasília","ブラジリア","巴西利亞","브라질리아","บราซิเลีย","Brasília"],
  ["Bratislava","ブラチスラバ","布拉提斯拉瓦","브라티슬라바","บราติสลาวา","Bratislava"],
  ["Brisbane","ブリスベン","布利斯班","브리즈번","บริสเบน","Brisbane"],
  ["Bristol","ブリストル","布利斯托","브리스톨","บริสตอล","Bristol"],
  ["Bucharest","ブカレスト","布加勒斯特","부카레스트","บูคาเรสต์","Bukarest"],
  ["Budapest","ブダペスト","布達佩斯","부다페스트","บูดาเปสต์","Budapest"],
  ["Buenos Aires","ブエノスアイレス","布宜諾斯艾利斯","부에노스 아이레스","บัวโนสไอเรส","Buenos Aires"],
  ["Busan","釜山","釜山","부산","ปูซาน","Busan"],
  ["Cairo","カイロ","開羅","카이로","ไคโร","Kairo"],
  ["Calgary","カルガリー","卡爾加利","캘거리","แคลการี","Calgary"],
  ["Cape Town","ケープタウン","開普敦","케이프 타운","เคปทาวน์","Kapstadt"],
  ["Casablanca","カサブランカ","卡薩布蘭加","카사블랑카","กาซาบล็องกา","Casablanca"],
  ["Cebu City","セブ市","宿霧市","세부 시티","เซบูซิตี","Cebu City"],
  ["Chaguanas","チャグアナ","查瓜納斯","차구아나스","ชากัวนาส","Chaguanas"],
  ["Chiba","千葉","千葉","치바","ชิบะ","Chiba","千葉県","千葉縣"],
  ["Chicago","シカゴ","芝加哥","시카고","ชิคาโก","Chicago"],
  ["Chittagong","チッタゴン","吉大港","치타공","จิตตะกอง","Chittagong"],
  ["Chizu","智頭町","Chizu","Chizu","Chizu","Chizu"],
  ["Ciudad Juárez","シウダードフアレス","華瑞茲城","시우다드 후아레스","ซิวดัดฮัวเรซ","Ciudad Juárez"],
  ["Columbus","コロンバス","哥倫布","콜럼버스","โคลัมบัส","Columbus"],
  ["Copenhagen","コペンハーゲン","哥本哈根","코펜하겐","โคเปนเฮเกน","Kopenhagen"],
  ["Daisen","大山町","Daisen","Daisen","Daisen","Daisen"],
  ["Dar es Salaam","ダルエスサラーム","沙蘭港","다르 에스 살람","ดาร์-เอส-ซาลาม","Daressalam"],
  ["Darwin","ダーウィン","達爾文","다윈","ดาร์วิน","Darwin"],
  ["Date","伊達市","Date","Date","Date","Date"],
  ["Dazaifu","太宰府市","Dazaifu","Dazaifu","Dazaifu","Dazaifu"],
  ["Delhi","デリー","德里","델리","เดลี","Delhi"],
  ["Denver","デンバー","丹佛","덴버","เดนเวอร์","Denver"],
  ["Dhaka","ダッカ","達卡","다카","ธากา","Dhaka"],
  ["Doha","ドーハ","多哈","도하","โดฮา","Doha"],
  ["Dortmund","ドルトムント","多特蒙德","도르트문트","ดอร์ทมุนด์","Dortmund"],
  ["Dubai","ドバイ","杜拜","두바이","ดูไบ","Dubai"],
  ["Dublin","ダブリン","都伯林","더블린","ดับลิน","Dublin"],
  ["Dushanbe","ドゥシャンベ","杜尚別","두샨베","ดูชานเบ","Duschanbe"],
  ["Ebino","えびの市","Ebino","Ebino","Ebino","Ebino"],
  ["Echizen","越前市","Echizen","Echizen","Echizen","Echizen"],
  ["Edmonton","エドモントン","愛特蒙頓","에드먼턴","เอดมันตัน","Edmonton"],
  ["Ehime","愛媛","愛媛","에히메","เอฮิเมะ","Ehime","愛媛県","愛媛縣"],
  ["Eiheijicho","永平寺町","Eiheijicho","Eiheijicho","Eiheijicho","Eiheijicho"],
  ["Engaru","遠軽町","Engaru","Engaru","Engaru","Engaru"],
  ["Eniwa","恵庭市","Eniwa","Eniwa","Eniwa","Eniwa"],
  ["Erimo","えりも町","Erimo","Erimo","Erimo","Erimo"],
  ["Freetown","フリータウン","自由城","프리타운","ฟรีทาวน์","Freetown"],
  ["Fuji","富士市","Fuji","Fuji","Fuji","Fuji"],
  ["Fukui","福井","福井","후쿠이","ฟุกุอิ","Fukui","福井県","福井縣"],
  ["Fukuoka","福岡","福岡","후쿠오카","ฟุกุโอกะ","Fukuoka","福岡県","福岡縣"],
  ["Fukushima","福島","福島","후쿠시마","ฟุกุชิมะ","Fukushima","福島県","福島縣","福島市"],
  ["Furudono","古殿町","Furudono","Furudono","Furudono","Furudono"],
  ["Gaborone","ハボローネ","嘉伯隆里","가보로네","กาโบโรเน","Gaborone"],
  ["George Town","ジョージタウン","喬治市","조지타운","จอร์จทาวน์","George Town"],
  ["Georgetown","ジョージタウン","佐治市","조지타운","จอร์จทาวน์","Georgetown"],
  ["Gero","下呂市","Gero","Gero","Gero","Gero"],
  ["Gifu","岐阜","岐阜","기후","กิฟุ","Gifu","岐阜県","岐阜縣"],
  ["Ginowan","宜野湾市","Ginowan","Ginowan","Ginowan","Ginowan"],
  ["Gokase","五ヶ瀬町","Gokase","Gokase","Gokase","Gokase"],
  ["Goyang","コヤン","Goyang","고양","โกยาง","Goyang"],
  ["Guatemala City","グアテマラシティ","瓜地馬拉城","과테말라 시티","กัวเตมาลาซิตี","Guatemala-Stadt"],
  ["Guayaquil","グアヤキル","瓜亞基爾","과야킬","กัวยากิล","Guayaquil"],
  ["Gunma","群馬","群馬","군마","กุนมะ","Gunma","群馬県","群馬縣"],
  ["Hachimantai","八幡平市","Hachimantai","Hachimantai","Hachimantai","Hachimantai"],
  ["Hachinohe","八戸市","Hachinohe","Hachinohe","Hachinohe","Hachinohe"],
  ["Haiphong","ハイフォン","海防市","하이퐁","ไฮฟอง","Haiphong"],
  ["Hakodate","函館市","Hakodate","Hakodate","Hakodate","Hakodate"],
  ["Hamada","浜田市","Hamada","Hamada","Hamada","Hamada"],
  ["Hamamatsu","浜松市","Hamamatsu","Hamamatsu","Hamamatsu","Hamamatsu"],
  ["Hamburg","ハンブルク","漢堡","함부르크","ฮัมบูร์ก","Hamburg"],
  ["Hanamaki","花巻市","Hanamaki","Hanamaki","Hanamaki","Hanamaki"],
  ["Hanoi","ハノイ","河內","하노이","ฮานอย","Hanoi"],
  ["Hashikami","階上町","Hashikami","Hashikami","Hashikami","Hashikami"],
  ["Helsinki","ヘルシンキ","赫爾辛基","헬싱키","เฮลซิงกิ","Helsinki"],
  ["Hiezu","日吉津村","Hiezu","Hiezu","Hiezu","Hiezu"],
  ["Higashikagawa","東かがわ市","Higashikagawa","Higashikagawa","Higashikagawa","Higashikagawa"],
  ["Higashikawa","東川町","Higashikawa","Higashikawa","Higashikawa","Higashikawa"],
  ["Higashimatsushima","東松島市","Higashimatsushima","Higashimatsushima","Higashimatsushima","Higashimatsushima"],
  ["Higashiosaka","東大阪市","Higashiosaka","Higashiosaka","Higashiosaka","Higashiosaka"],
  ["Hino","日野町","Hino","Hino","Hino","Hino"],
  ["Hinokage","日之影町","Hinokage","Hinokage","Hinokage","Hinokage"],
  ["Hiraizumi","平泉町","Hiraizumi","Hiraizumi","Hiraizumi","Hiraizumi"],
  ["Hirata","平田村","Hirata","Hirata","Hirata","Hirata"],
  ["Hirono","広野町","Hirono","Hirono","Hirono","Hirono","洋野町"],
  ["Hiroshima","広島","廣島","히로시마","ฮิโรชิมะ","Hiroshima","広島県","廣島縣"],
  ["Hoki","伯耆町","Hoki","Hoki","Hoki","Hoki"],
  ["Hokkaido","北海","北海","홋카이도","ฮอกไกโด","Hokkaido","北海道"],
  ["Hokuei","北栄町","Hokuei","Hokuei","Hokuei","Hokuei"],
  ["Honbetsu","本別町","Honbetsu","Honbetsu","Honbetsu","Honbetsu"],
  ["Hong Kong","香港","香港","홍콩","ฮ่องกง","Hongkong"],
  ["Honiara","ホニアラ","荷尼阿拉","호니아라","โฮนีอารา","Honiara"],
  ["Honolulu","ホノルル","檀香山","호놀룰루","โฮโนลูลู","Honolulu"],
  ["Houston","ヒューストン","休士頓","휴스턴","ฮิวสตัน","Houston"],
  ["Hyogo","兵庫","兵庫","효고","เฮียวโงะ","Hyogo","兵庫県","兵庫縣"],
  ["Hyuga","日向市","Hyuga","Hyuga","Hyuga","Hyuga"],
  ["Ibaraki","茨城","茨城","이바라키","อิบารากิ","Ibaraki","茨城県","茨城縣"],
  ["Ibusuki","指宿市","Ibusuki","Ibusuki","Ibusuki","Ibusuki"],
  ["Ichinohe","一戸町","Ichinohe","Ichinohe","Ichinohe","Ichinohe"],
  ["Ichinoseki","一関市","Ichinoseki","Ichinoseki","Ichinoseki","Ichinoseki"],
  ["Iga","伊賀市","Iga","Iga","Iga","Iga"],
  ["Ikaruga","斑鳩町","Ikaruga","Ikaruga","Ikaruga","Ikaruga"],
  ["Ikeda","池田町","Ikeda","Ikeda","Ikeda","Ikeda"],
  ["Inawashiro","猪苗代町","Inawashiro","Inawashiro","Inawashiro","Inawashiro"],
  ["Incheon","インチョン","仁川","인천","อินชอน","Incheon"],
  ["Indianapolis","インディアナポリス","印第安那波里斯","인디애나 폴리스","อินเดียแนโพลิส","Indianapolis"],
  ["Ise","伊勢市","Ise","Ise","Ise","Ise"],
  ["Ishigaki","石垣市","Ishigaki","Ishigaki","Ishigaki","Ishigaki"],
  ["Ishikari","石狩市","Ishikari","Ishikari","Ishikari","Ishikari"],
  ["Ishikawa","石川","石川","이시카와","อิชิกาวะ","Ishikawa","石川県","石川縣"],
  ["Ishinomaki","石巻市","Ishinomaki","Ishinomaki","Ishinomaki","Ishinomaki"],
  ["Itoman","糸満市","Itoman","Itoman","Itoman","Itoman"],
  ["Iwaizumi","岩泉町","Iwaizumi","Iwaizumi","Iwaizumi","Iwaizumi"],
  ["Iwaki","いわき市","Iwaki","Iwaki","Iwaki","Iwaki"],
  ["Iwami","岩美町","Iwami","Iwami","Iwami","Iwami"],
  ["Iwanuma","岩沼市","Iwanuma","Iwanuma","Iwanuma","Iwanuma"],
  ["Iwate","岩手","岩手","이와테","อิวาเตะ","Iwate","岩手県","岩手縣","岩手町"],
  ["Izu","伊豆市","Izu","Izu","Izu","Izu"],
  ["Izumo","出雲市","Izumo","Izumo","Izumo","Izumo"],
  ["Jakarta","ジャカルタ","雅加達","자카르타","จาการ์ตา","Jakarta"],
  ["Jayapura","ジャヤプラ","嘉雅浦拉","자야푸라","จายาปุระ","Jayapura"],
  ["Jeju Island","チェジュ島","濟州島","제주도","เกาะเชจู","Jeju Island","Jeju"],
  ["Jersey City","ジャージーシティ","澤西市","저지시티","เจอร์ซีย์ซิตี้","Jersey City"],
  ["Johannesburg","ヨハネスブルグ","約翰尼斯堡","요하네스버그","โจฮันเนสเบิร์ก","Johannesburg"],
  ["Kadogawa","門川町","Kadogawa","Kadogawa","Kadogawa","Kadogawa"],
  ["Kagamiishi","鏡石町","Kagamiishi","Kagamiishi","Kagamiishi","Kagamiishi"],
  ["Kagawa","香川","香川","카가와","คางาวะ","Kagawa","香川県","香川縣"],
  ["Kagoshima","鹿児島","鹿兒島","가고시마","คาโงชิมะ","Kagoshima","鹿児島県","鹿兒島縣"],
  ["Kakamigahara","各務原市","Kakamigahara","Kakamigahara","Kakamigahara","Kakamigahara"],
  ["Kakuda","角田市","Kakuda","Kakuda","Kakuda","Kakuda"],
  ["Kameyama","亀山市","Kameyama","Kameyama","Kameyama","Kameyama"],
  ["Kami","加美町","Kami","Kami","Kami","Kami"],
  ["Kamifurano","上富良野町","Kamifurano","Kamifurano","Kamifurano","Kamifurano"],
  ["Kaminokuni","上ノ国町","Kaminokuni","Kaminokuni","Kaminokuni","Kaminokuni"],
  ["Kampala","カンパラ","康培拉","캄팔라","กัมปาลา","Kampala"],
  ["Kanagawa","神奈川","神奈川","카나가와","คานางาวะ","Kanagawa","神奈川県","神奈川縣"],
  ["Kanazawa","金沢市","Kanazawa","Kanazawa","Kanazawa","Kanazawa"],
  ["Kannonji","観音寺市","Kannonji","Kannonji","Kannonji","Kannonji"],
  ["Kaohsiung","高雄","高雄","가오슝","เกาสฺยง","Kaohsiung"],
  ["Karachi","カラチ","喀拉蚩","카라치","การาจี","Karatschi"],
  ["Karumai","軽米町","Karumai","Karumai","Karumai","Karumai"],
  ["Kathmandu","カトマンズ","加德滿都","카트만두","กาฐมาณฑุ","Kathmandu"],
  ["Katori","香取市","Katori","Katori","Katori","Katori"],
  ["Katsuyama","勝山市","Katsuyama","Katsuyama","Katsuyama","Katsuyama"],
  ["Kawagoe","川越町","Kawagoe","Kawagoe","Kawagoe","Kawagoe"],
  ["Kawamata","川俣町","Kawamata","Kawamata","Kawamata","Kawamata"],
  ["Kawaminami","川南町","Kawaminami","Kawaminami","Kawaminami","Kawaminami"],
  ["Kawasaki","川崎町","Kawasaki","Kawasaki","Kawasaki","Kawasaki"],
  ["Kawauchi","川内村","Kawauchi","Kawauchi","Kawauchi","Kawauchi"],
  ["Kazuno","鹿角市","Kazuno","Kazuno","Kazuno","Kazuno"],
  ["Kenbuchi","剣淵町","Kenbuchi","Kenbuchi","Kenbuchi","Kenbuchi"],
  ["Kesennuma","気仙沼市","Kesennuma","Kesennuma","Kesennuma","Kesennuma"],
  ["Khovd","ホブド","科布多","코브","คอฟด์","Chowd"],
  ["Kigali","キガリ","吉佳利","키갈리","คิกาลี","Kigali"],
  ["Kiho","紀宝町","Kiho","Kiho","Kiho","Kiho"],
  ["Kijo","木城町","Kijo","Kijo","Kijo","Kijo"],
  ["Kikonai","木古内町","Kikonai","Kikonai","Kikonai","Kikonai"],
  ["Kingston","キングストン","京斯敦","킹스턴","คิงส์ตัน","Kingston"],
  ["Kisosaki","木曽岬町","Kisosaki","Kisosaki","Kisosaki","Kisosaki"],
  ["Kitakami","北上市","Kitakami","Kitakami","Kitakami","Kitakami"],
  ["Kitakyushu","北九州市","Kitakyushu","Kitakyushu","Kitakyushu","Kitakyushu"],
  ["Kitami","北見市","Kitami","Kitami","Kitami","Kitami"],
  ["Kitashiobara","北塩原村","Kitashiobara","Kitashiobara","Kitashiobara","Kitashiobara"],
  ["Kobayashi","小林市","Kobayashi","Kobayashi","Kobayashi","Kobayashi"],
  ["Kochi","高知","高知","코우치","โคจิ","Kochi","高知県","高知縣"],
  ["Kofu","江府町","Kofu","Kofu","Kofu","Kofu"],
  ["Koka","甲賀市","Koka","Koka","Koka","Koka"],
  ["Koriyama","郡山市","Koriyama","Koriyama","Koriyama","Koriyama"],
  ["Koror City","コロール市","柯洛市","코로르시티","คอรอร์ซิตี","Koror City"],
  ["Kotohira","琴平町","Kotohira","Kotohira","Kotohira","Kotohira"],
  ["Kotoura","琴浦町","Kotoura","Kotoura","Kotoura","Kotoura"],
  ["Koya","高野町","Koya","Koya","Koya","Koya"],
  ["Kuala Lumpur","クアラルンプール","吉隆坡","쿠알라 룸푸르","กัวลาลัมเปอร์","Kuala Lumpur"],
  ["Kuji","久慈市","Kuji","Kuji","Kuji","Kuji"],
  ["Kumamoto","熊本","熊本","쿠마모토","คุมาโมโตะ","Kumamoto","熊本県","熊本縣"],
  ["Kumano","熊野市","Kumano","Kumano","Kumano","Kumano"],
  ["Kumasi","クマシ","古馬西","쿠마시","คูมาซี","Kumasi"],
  ["Kunimi","国見町","Kunimi","Kunimi","Kunimi","Kunimi"],
  ["Kunitomi","国富町","Kunitomi","Kunitomi","Kunitomi","Kunitomi"],
  ["Kunohe","九戸村","Kunohe","Kunohe","Kunohe","Kunohe"],
  ["Kurashiki","倉敷市","Kurashiki","Kurashiki","Kurashiki","Kurashiki"],
  ["Kurayoshi","倉吉市","Kurayoshi","Kurayoshi","Kurayoshi","Kurayoshi"],
  ["Kurihara","栗原市","Kurihara","Kurihara","Kurihara","Kurihara"],
  ["Kushima","串間市","Kushima","Kushima","Kushima","Kushima"],
  ["Kushimoto","串本町","Kushimoto","Kushimoto","Kushimoto","Kushimoto"],
  ["Kushiro","釧路市","Kushiro","Kushiro","Kushiro","Kushiro"],
  ["Kuwait City","クウェート市","科威特市","쿠웨이트 시티","คูเวตซิตี","Kuwait-Stadt"],
  ["Kyoto","京都","京都","쿄토","เกียวโต","Kioto","京都府","京都市"],
  ["Lahore","ラホール","拉合爾","라호르","ลาฮอร์","Lahore"],
  ["Las Vegas","ラスベガス","拉斯維加斯","라스베가스","ลาสเวกัส","Las Vegas"],
  ["Libreville","リーブルビル","自由市","리브르빌","ลีเบรอวิล","Libreville"],
  ["Lilongwe","リロングウェ","里朗威","릴롱궤","ลิลองเว","Lilongwe"],
  ["Lima","リマ","利馬","리마","ลิมา","Lima"],
  ["Lisbon","リスボン","里斯本","리스본","ลิสบอน","Lissabon"],
  ["Liverpool","リバプール","利物浦","리버풀","ลิเวอร์พูล","Liverpool"],
  ["Ljubljana","リュブリャナ","盧比安納","류블랴나","ลูบลิยานา","Ljubljana"],
  ["Lomé","ロメ","洛梅","로메","โลเม","Lomé"],
  ["London","ロンドン","倫敦","런던","ลอนดอน","London"],
  ["Los Angeles","ロサンゼルス","洛杉磯","로스앤젤레스","ลอสแอนเจลิส","Los Angeles"],
  ["Lusaka","ルサカ","路沙卡","루사카","ลูซากา","Lusaka"],
  ["Luxembourg City","ルクセンブルク市","盧森堡市","룩셈부르크","ลักเซมเบิร์กซิตี","Luxemburg-Stadt"],
  ["Machida","町田市","Machida","Machida","Machida","Machida"],
  ["Madrid","マドリード","馬德里","마드리드","มาดริด","Madrid"],
  ["Makassar","マカッサル","望加錫","마카사르","มากัสซาร์","Makassar"],
  ["Managua","マナグア","馬拿瓜","마나과","มานากัว","Managua"],
  ["Manama","マナーマ","麥納瑪","마나마","มานามา","Manama"],
  ["Manila","マニラ","馬尼拉","마닐라","มะนิลา","Manila"],
  ["Manno","まんのう町","Manno","Manno","Manno","Manno"],
  ["Maputo","マプート","馬布多","마푸토","มาปูโต","Maputo"],
  ["Marseille","マルセイユ","馬賽","마르세이유","มาร์แซย์","Marseille"],
  ["Marugame","丸亀市","Marugame","Marugame","Marugame","Marugame"],
  ["Marumori","丸森町","Marumori","Marumori","Marumori","Marumori"],
  ["Matsusaka","松阪市","Matsusaka","Matsusaka","Matsusaka","Matsusaka"],
  ["Matsushima","松島町","Matsushima","Matsushima","Matsushima","Matsushima"],
  ["Matsuyama","松山市","Matsuyama","Matsuyama","Matsuyama","Matsuyama"],
  ["Medellín","メデジン","麥德林","메데인","เมเดยิน","Medellín"],
  ["Meiwa","明和町","Meiwa","Meiwa","Meiwa","Meiwa"],
  ["Melbourne","メルボルン","墨爾本","멜버른","เมลเบิร์น","Melbourne"],
  ["Mexico City","メキシコシティ","墨西哥城","멕시코 시티","เม็กซิโกซิตี้","Mexiko-Stadt"],
  ["Miami","マイアミ","邁阿密","마이애미","ไมแอมี","Miami"],
  ["Mie","三重","三重","미에","มิเอะ","Mie","三重県","三重縣"],
  ["Mihama","美浜町","Mihama","Mihama","Mihama","Mihama"],
  ["Miharu","三春町","Miharu","Miharu","Miharu","Miharu"],
  ["Mikasa","三笠市","Mikasa","Mikasa","Mikasa","Mikasa"],
  ["Miki","三木町","Miki","Miki","Miki","Miki"],
  ["Milan","ミラノ","米蘭","밀란","มิลาน","Mailand"],
  ["Minamiaizu","南会津町","Minamiaizu","Minamiaizu","Minamiaizu","Minamiaizu"],
  ["Minamiechizen","南越前町","Minamiechizen","Minamiechizen","Minamiechizen","Minamiechizen"],
  ["Minamiise","南伊勢町","Minamiise","Minamiise","Minamiise","Minamiise"],
  ["Minamisanriku","南三陸町","Minamisanriku","Minamisanriku","Minamisanriku","Minamisanriku"],
  ["Minamisoma","南相馬市","Minamisoma","Minamisoma","Minamisoma","Minamisoma"],
  ["Minneapolis","ミネアポリス","明尼亞波里斯","미니애폴리스","มินนีแอโพลิส","Minneapolis"],
  ["Misasa","三朝町","Misasa","Misasa","Misasa","Misasa"],
  ["Misato","美里町","Misato","Misato","Misato","Misato","美郷町"],
  ["Mitoyo","三豊市","Mitoyo","Mitoyo","Mitoyo","Mitoyo"],
  ["Miyagi","宮城","宮城","미야기","มิยางิ","Miyagi","宮城県","宮城縣"],
  ["Miyakojima","宮古島市","Miyakojima","Miyakojima","Miyakojima","Miyakojima"],
  ["Miyakonojo","都城市","Miyakonojo","Miyakonojo","Miyakonojo","Miyakonojo"],
  ["Miyazaki","宮崎","宮崎","미야자키","มิยาซากิ","Miyazaki","宮崎県","宮崎縣","宮崎市"],
  ["Moen","モーエン","維諾","모엔","โมน","Møn"],
  ["Monbetsu","紋別市","Monbetsu","Monbetsu","Monbetsu","Monbetsu"],
  ["Monrovia","モンロビア","蒙羅維亞","몬로비아","มันโรเวีย","Monrovia"],
  ["Monterrey","モンテレイ","墨德勒","몬테레이","มอนเตร์เรย์","Monterrey"],
  ["Montevideo","モンテビデオ","蒙特維多","몬테비데오","มอนเตวิเดโอ","Montevideo"],
  ["Montreal","モントリオール","蒙特婁","몬트리올","มอนทรีออล","Montreal"],
  ["Mori","森町","Mori","Mori","Mori","Mori"],
  ["Morotsuka","諸塚村","Morotsuka","Morotsuka","Morotsuka","Morotsuka"],
  ["Motobu","本部町","Motobu","Motobu","Motobu","Motobu"],
  ["Mumbai","ムンバイ","孟買","뭄바이","มุมไบ","Mumbai"],
  ["Munich","ミュンヘン","慕尼黑","뮌헨","มิวนิก","München"],
  ["Murata","村田町","Murata","Murata","Murata","Murata"],
  ["Muroran","室蘭市","Muroran","Muroran","Muroran","Muroran"],
  ["Muscat","マスカット","馬斯開特","무스카트","มัสกัต","Maskat"],
  ["Nabari","名張市","Nabari","Nabari","Nabari","Nabari"],
  ["Nachikatsuura","那智勝浦町","Nachikatsuura","Nachikatsuura","Nachikatsuura","Nachikatsuura"],
  ["Nagano","長野","長野","나가노","นางาโนะ","Nagano","長野県","長野縣"],
  ["Nagasaki","長崎","長崎","나가사키","นางาซากิ","Nagasaki","長崎市","長崎県","長崎縣"],
  ["Nago","名護市","Nago","Nago","Nago","Nago"],
  ["Nagoya","名古屋","名古屋","나고야","นาโกยะ","Nagoya"],
  ["Naha","那覇市","Naha","Naha","Naha","Naha"],
  ["Nairobi","ナイロビ","奈洛比","나이로비","ไนโรบี","Nairobi"],
  ["Nakashibetsu","中標津町","Nakashibetsu","Nakashibetsu","Nakashibetsu","Nakashibetsu"],
  ["Nambu","南部町","Nambu","Nambu","Nambu","Nambu"],
  ["Nanjo","南城市","Nanjo","Nanjo","Nanjo","Nanjo"],
  ["Naoshima","直島町","Naoshima","Naoshima","Naoshima","Naoshima"],
  ["Nara","奈良","奈良","나라","นารา","Nara","奈良県","奈良縣"],
  ["Naraha","楢葉町","Naraha","Naraha","Naraha","Naraha"],
  ["Naruto","鳴門市","Naruto","Naruto","Naruto","Naruto"],
  ["Nashville","ナッシュビル","納須維爾","내슈빌","แนชวิลล์","Nashville"],
  ["Nassau","ナッソー","拿索","나소","แนสซอ","Nassau"],
  ["Natori","名取市","Natori","Natori","Natori","Natori"],
  ["Nemuro","根室市","Nemuro","Nemuro","Nemuro","Nemuro"],
  ["New Brunswick","ニュー・ブランズウィック","新伯倫瑞克省","뉴브런즈윅","นิวบรันสวิก","New Brunswick"],
  ["New Orleans","ニューオーリンズ","紐奧良","뉴 올리언스","นิวออร์ลีนส์","New Orleans"],
  ["New Taipei City","新北市","New Taipei City","New Taipei City","เมืองนิวไทเป","New Taipei City","新北","นิวไทเป"],
  ["New York City","ニューヨーク市","紐約市","뉴욕시","นครนิวยอร์ก","New York City","New York","ニューヨーク","紐約","뉴욕","นิวยอร์ก"],
  ["Niamey","ニアメー","尼阿美","니아메","นีอาเม","Niamey"],
  ["Nichinan","日南市","Nichinan","Nichinan","Nichinan","Nichinan","日南町"],
  ["Nicosia","ニコシア","尼古西亞","니코시아","นิโคเซีย","Nikosia"],
  ["Nihonmatsu","二本松市","Nihonmatsu","Nihonmatsu","Nihonmatsu","Nihonmatsu"],
  ["Niigata","新潟","新潟","니이가타","นีงาตะ","Niigata","新潟県","新潟縣"],
  ["Ninohe","二戸市","Ninohe","Ninohe","Ninohe","Ninohe"],
  ["Nishimera","西米良村","Nishimera","Nishimera","Nishimera","Nishimera"],
  ["Nishiwaga","西和賀町","Nishiwaga","Nishiwaga","Nishiwaga","Nishiwaga"],
  ["Nobeoka","延岡市","Nobeoka","Nobeoka","Nobeoka","Nobeoka"],
  ["Noboribetsu","登別市","Noboribetsu","Noboribetsu","Noboribetsu","Noboribetsu"],
  ["Noda","野田村","Noda","Noda","Noda","Noda"],
  ["Nouakchott","ヌアクショット","努瓦克肖特","누악쇼트","นูแอกชอต","Nouakchott"],
  ["Nova Scotia","ノバスコシア","諾瓦斯科西亞","노바 스코샤","โนวาสโกเชีย","Nova Scotia"],
  ["Numazu","沼津市","Numazu","Numazu","Numazu","Numazu"],
  ["Nuuk","ヌーク","努克","누크","นุก","Nuuk"],
  ["N’Djamena","ンジャメナ","恩加美納","은자메나","เอ็นจาเมนา","N'Djamena"],
  ["Obama","小浜市","Obama","Obama","Obama","Obama"],
  ["Obihiro","帯広市","Obihiro","Obihiro","Obihiro","Obihiro"],
  ["Oda","大田市","Oda","Oda","Oda","Oda"],
  ["Odai","大台町","Odai","Odai","Odai","Odai"],
  ["Ofunato","大船渡市","Ofunato","Ofunato","Ofunato","Ofunato"],
  ["Oga","男鹿市","Oga","Oga","Oga","Oga"],
  ["Ogasawara","小笠原村","Ogasawara","Ogasawara","Ogasawara","Ogasawara"],
  ["Ogawara","大河原町","Ogawara","Ogawara","Ogawara","Ogawara"],
  ["Ohira","大衡村","Ohira","Ohira","Ohira","Ohira"],
  ["Oita","大分","大分","오이타","โออิตะ","Oita","大分県","大分縣"],
  ["Ojiya","小千谷市","Ojiya","Ojiya","Ojiya","Ojiya"],
  ["Okayama","岡山","岡山","오카야마","โอกายามะ","Okayama","岡山県","岡山縣"],
  ["Okinawa","沖縄","沖繩","오키나와","โอกินาวะ","Okinawa","沖縄県","沖繩縣","沖縄市"],
  ["Okinoshima","隠岐の島町","Okinoshima","Okinoshima","Okinoshima","Okinoshima"],
  ["Omura","大村市","Omura","Omura","Omura","Omura"],
  ["Onagawa","女川町","Onagawa","Onagawa","Onagawa","Onagawa"],
  ["Ono","大野市","Ono","Ono","Ono","Ono"],
  ["Osaka","大阪","大阪","오사카","โอซากะ","Osaka"],
  ["Osaki","大崎市","Osaki","Osaki","Osaki","Osaki"],
  ["Osato","大郷町","Osato","Osato","Osato","Osato"],
  ["Oslo","オスロ","奧斯陸","오슬로","ออสโล","Oslo"],
  ["Otaru","小樽市","Otaru","Otaru","Otaru","Otaru"],
  ["Otsu","大津市","Otsu","Otsu","Otsu","Otsu"],
  ["Otsuchi","大槌町","Otsuchi","Otsuchi","Otsuchi","Otsuchi"],
  ["Ouagadougou","ワガドゥグー","瓦加杜古","와가두구","วากาดูกู","Ouagadougou"],
  ["Ozora","大空町","Ozora","Ozora","Ozora","Ozora"],
  ["Palikir","パリキール","帕理基爾","팔리키르","ปาลีกีร์","Palikir"],
  ["Panama City","パナマ市","巴拿馬市","파나마 시티","ปานามาซิตี","Panama-Stadt"],
  ["Paramaribo","パラマリボ","巴拉馬利波","파라마리보","ปารามาริโบ","Paramaribo"],
  ["Paris","パリ","巴黎","파리","ปารีส","Paris"],
  ["Perth","パース","伯斯","퍼스","เพิร์ท","Perth"],
  ["Philadelphia","フィラデルフィア","費城","필라델피아","ฟิลาเดลเฟีย","Philadelphia"],
  ["Phnom Penh","プノンペン","金邊","프놈펜","พนมเปญ","Phnom Penh"],
  ["Phoenix","フェニックス","鳳凰城","피닉스","ฟินิกซ์","Phoenix"],
  ["Pippu","比布町","Pippu","Pippu","Pippu","Pippu"],
  ["Port Louis","ポートルイス","路易士港","포트 루이스","พอร์ตหลุยส์","Port Louis"],
  ["Port Moresby","ポート・モレスビー","莫大比港","포트 모르즈비","พอร์ตมอร์สบี","Port Moresby"],
  ["Port-au-Prince","ポルトー・プランス","太子港","포르토프랭스","ปอร์โตแปรงซ์","Port-au-Prince"],
  ["Portland","ポートランド","波特蘭","포틀랜드","พอร์ตแลนด์","Portland"],
  ["Porto Alegre","ポルト・アレグレ","阿雷格港","포르토 알레그레","ปอร์ตูอาเลเกร","Porto Alegre"],
  ["Prague","プラハ","布拉格","프라하","ปราก","Prag"],
  ["Praia","プライア","培亞","프라이아","ไปรอา","Praia"],
  ["Puebla","プエブラ","拍布拉","푸에블라","ปวยบลา","Puebla"],
  ["Reykjavik","レイキャビク","雷克雅未克","레이캬비크","เรคยาวิก","Reykjavík"],
  ["Rifu","利府町","Rifu","Rifu","Rifu","Rifu"],
  ["Riga","リガ","里加","리가","ริกา","Riga"],
  ["Rikubetsu","陸別町","Rikubetsu","Rikubetsu","Rikubetsu","Rikubetsu"],
  ["Rikuzentakata","陸前高田市","Rikuzentakata","Rikuzentakata","Rikuzentakata","Rikuzentakata"],
  ["Rio de Janeiro","リオデジャネイロ","里約熱內盧","리오 데 자네이로","รีโอเดจาเนโร","Rio de Janeiro"],
  ["Rome","ローマ","羅馬","로마","โรม","Rom"],
  ["Saga","佐賀","佐賀","사가","ซางะ","Saga","佐賀県","佐賀縣","佐賀市"],
  ["Saigo","西郷村","Saigo","Saigo","Saigo","Saigo"],
  ["Saitama","埼玉","埼玉","사이타마","ไซตามะ","Saitama","埼玉県","埼玉縣"],
  ["Saito","西都市","Saito","Saito","Saito","Saito"],
  ["Sakaide","坂出市","Sakaide","Sakaide","Sakaide","Sakaide"],
  ["Sakaiminato","境港市","Sakaiminato","Sakaiminato","Sakaiminato","Sakaiminato"],
  ["Salt Lake City","ソルトレイクシティ","鹽湖城","솔트 레이크시티","ซอลต์เลกซิตี","Salt Lake City"],
  ["San Francisco","サンフランシスコ","舊金山","샌프란시스코","ซานฟรานซิสโก","San Francisco"],
  ["San José","サンノゼ","聖荷西","산호세","ซันโฮเซ","San José"],
  ["San Salvador","サン・サルバドル","聖薩爾瓦多","산살바도르","ซันซัลวาดอร์","San Salvador"],
  ["Santa Cruz","サンタクルーズ","聖塔克拉斯","산타크루즈","ซานตาครูซ","Santa Cruz"],
  ["Santiago","サンティアゴ","聖地牙哥","산티아고","ซันติอาโก","Santiago"],
  ["Santo Domingo","サント・ドミンゴ","聖多明哥","산토 도밍고","ซันโตโดมิงโก","Santo Domingo"],
  ["Sanuki","さぬき市","Sanuki","Sanuki","Sanuki","Sanuki"],
  ["Sapporo","札幌","札幌","Sapporo","ซัปโปโร","Sapporo"],
  ["Sarajevo","サラエボ","塞拉耶佛","사라예보","ซาราเยโว","Sarajevo"],
  ["Sarufutsu","猿払村","Sarufutsu","Sarufutsu","Sarufutsu","Sarufutsu"],
  ["Sasebo","佐世保市","Sasebo","Sasebo","Sasebo","Sasebo"],
  ["Seattle","シアトル","西雅圖","시애틀","ซีแอตเทิล","Seattle"],
  ["Seki","関市","Seki","Seki","Seki","Seki"],
  ["Sekigahara","関ケ原町","Sekigahara","Sekigahara","Sekigahara","Sekigahara"],
  ["Senboku","仙北市","Senboku","Senboku","Senboku","Senboku"],
  ["Sendai","仙台","仙台","센다이","เซนได","Sendai","仙台市"],
  ["Seoul","ソウル","首爾","서울","โซล","Seoul"],
  ["Seville","セビリア","塞維亞","Seville","Seville","Sevilla"],
  ["Shari","斜里町","Shari","Shari","Shari","Shari"],
  ["Shibata","柴田町","Shibata","Shibata","Shibata","Shibata"],
  ["Shibetsu","士別市","Shibetsu","Shibetsu","Shibetsu","Shibetsu"],
  ["Shichikashuku","七ヶ宿町","Shichikashuku","Shichikashuku","Shichikashuku","Shichikashuku"],
  ["Shiga","滋賀","滋賀","시가","ชิงะ","Shiga","滋賀県","滋賀縣"],
  ["Shigahama","七ヶ浜町","Shigahama","Shigahama","Shigahama","Shigahama"],
  ["Shiiba","椎葉村","Shiiba","Shiiba","Shiiba","Shiiba"],
  ["Shikama","色麻町","Shikama","Shikama","Shikama","Shikama"],
  ["Shima","志摩市","Shima","Shima","Shima","Shima"],
  ["Shimane","島根","島根","시마네","ชิมาเนะ","Shimane","島根県","島根縣"],
  ["Shimonoseki","下関市","Shimonoseki","Shimonoseki","Shimonoseki","Shimonoseki"],
  ["Shinchi","新地町","Shinchi","Shinchi","Shinchi","Shinchi"],
  ["Shinkamigoto","新上五島町","Shinkamigoto","Shinkamigoto","Shinkamigoto","Shinkamigoto"],
  ["Shintoku","新得町","Shintoku","Shintoku","Shintoku","Shintoku"],
  ["Shintomi","新富町","Shintomi","Shintomi","Shintomi","Shintomi"],
  ["Shiogama","塩竈市","Shiogama","Shiogama","Shiogama","Shiogama"],
  ["Shirahama","白浜町","Shirahama","Shirahama","Shirahama","Shirahama"],
  ["Shirakawa","白河市","Shirakawa","Shirakawa","Shirakawa","Shirakawa"],
  ["Shiroishi","白石市","Shiroishi","Shiroishi","Shiroishi","Shiroishi"],
  ["Shiwa","紫波町","Shiwa","Shiwa","Shiwa","Shiwa"],
  ["Shizuoka","静岡","靜岡","시즈오카","ชิซุโอกะ","Shizuoka","静岡県","靜岡縣","静岡市"],
  ["Shodoshima","小豆島町","Shodoshima","Shodoshima","Shodoshima","Shodoshima"],
  ["Showa","昭和村","Showa","Showa","Showa","Showa"],
  ["Singapore","シンガポール","新加坡","싱가포르","สิงคโปร์","Singapur"],
  ["Skopje","スコピエ","史可普利","스코페","สโกเปีย","Skopje"],
  ["Sofia","ソフィア","索菲亞","소피아","โซเฟีย","Sofia"],
  ["Soma","相馬市","Soma","Soma","Soma","Soma"],
  ["St. Louis","セントルイス","聖路易","세인트루이스","เซนต์หลุยส์","St. Louis"],
  ["Stockholm","ストックホルム","斯德哥爾摩","스톡홀름","สตอกโฮล์ม","Stockholm"],
  ["Sumita","住田町","Sumita","Sumita","Sumita","Sumita"],
  ["Surabaya","スラバヤ","泗水","수라바야","ซูราบายา","Surabaya"],
  ["Suva","スバ","蘇瓦","수바","ซูวา","Suva"],
  ["Suzuka","鈴鹿市","Suzuka","Suzuka","Suzuka","Suzuka"],
  ["Sydney","シドニー","雪梨","시드니","ซิดนีย์","Sydney"],
  ["São Paulo","サンパウロ","聖保羅","상파울루","เซาเปาลู","São Paulo"],
  ["Tadotsu","多度津町","Tadotsu","Tadotsu","Tadotsu","Tadotsu"],
  ["Tagajo","多賀城市","Tagajo","Tagajo","Tagajo","Tagajo"],
  ["Tainan","台南","台南","타이난","ไถหนาน","Tainan"],
  ["Taipei","台北","台北","타이페이","ไทเป","Taipeh"],
  ["Taiwa","大和町","Taiwa","Taiwa","Taiwa","Taiwa"],
  ["Takachiho","高千穂町","Takachiho","Takachiho","Takachiho","Takachiho"],
  ["Takahama","高浜町","Takahama","Takahama","Takahama","Takahama"],
  ["Takaharu","高原町","Takaharu","Takaharu","Takaharu","Takaharu"],
  ["Takamatsu","高松市","Takamatsu","Takamatsu","Takamatsu","Takamatsu"],
  ["Takanabe","高鍋町","Takanabe","Takanabe","Takanabe","Takanabe"],
  ["Takayama","高山市","Takayama","Takayama","Takayama","Takayama"],
  ["Taki","多気町","Taki","Taki","Taki","Taki"],
  ["Takizawa","滝沢市","Takizawa","Takizawa","Takizawa","Takizawa"],
  ["Tallinn","タリン","塔林","탈린","ทาลลินน์","Tallinn"],
  ["Tamaki","玉城町","Tamaki","Tamaki","Tamaki","Tamaki"],
  ["Tamura","田村市","Tamura","Tamura","Tamura","Tamura"],
  ["Tanagura","棚倉町","Tanagura","Tanagura","Tanagura","Tanagura"],
  ["Tanohata","田野畑村","Tanohata","Tanohata","Tanohata","Tanohata"],
  ["Tashkent","タシケント","塔什干","타슈켄트","ทาชเคนต์","Taschkent"],
  ["Tegucigalpa","テグシガルパ","德古西加巴","테구시갈파","เตกูซิกัลปา","Tegucigalpa"],
  ["Teshio","天塩町","Teshio","Teshio","Teshio","Teshio"],
  ["Thimphu","ティンプー","辛布","팀푸","ทิมพู","Thimphu"],
  ["Tijuana","ティファナ","提華納","티후아나","ติฮัวนา","Tijuana"],
  ["Tirana","ティラーナ","地拉那","티라나","ติรานา","Tirana"],
  ["Toba","鳥羽市","Toba","Toba","Toba","Toba"],
  ["Tobetsu","当別町","Tobetsu","Tobetsu","Tobetsu","Tobetsu"],
  ["Tochigi","栃木","栃木","토치기","โทจิงิ","Tochigi","栃木県","栃木縣"],
  ["Toin","東員町","Toin","Toin","Toin","Toin"],
  ["Tokorozawa","所沢市","Tokorozawa","Tokorozawa","Tokorozawa","Tokorozawa"],
  ["Tokushima","徳島","德島","토쿠시마","โทกุชิมะ","Tokushima","徳島県","德島縣"],
  ["Tokyo","東京","東京","도쿄","โตเกียว","Tokio"],
  ["Tomakomai","苫小牧市","Tomakomai","Tomakomai","Tomakomai","Tomakomai"],
  ["Tome","登米市","Tome","Tome","Tome","Tome"],
  ["Tomigusuku","豊見城市","Tomigusuku","Tomigusuku","Tomigusuku","Tomigusuku"],
  ["Tomiya","富谷市","Tomiya","Tomiya","Tomiya","Tomiya"],
  ["Tono","遠野市","Tono","Tono","Tono","Tono"],
  ["Tonosho","土庄町","Tonosho","Tonosho","Tonosho","Tonosho"],
  ["Toronto","トロント","多倫多","토론토","โทรอนโต","Toronto"],
  ["Tottori","鳥取","鳥取","돗토리","ทตโตริ","Tottori","鳥取県","鳥取縣","鳥取市"],
  ["Toyako","洞爺湖町","Toyako","Toyako","Toyako","Toyako"],
  ["Toyama","富山","富山","토야마","โทยามะ","Toyama","富山県","富山縣","富山市"],
  ["Toyohashi","豊橋市","Toyohashi","Toyohashi","Toyohashi","Toyohashi"],
  ["Toyotomi","豊富町","Toyotomi","Toyotomi","Toyotomi","Toyotomi"],
  ["Tsu","津市","Tsu","Tsu","Tsu","Tsu"],
  ["Tsuno","都農町","Tsuno","Tsuno","Tsuno","Tsuno"],
  ["Tsuruga","敦賀市","Tsuruga","Tsuruga","Tsuruga","Tsuruga"],
  ["Tulsa","タルサ","淘沙","털사","ทัลซา","Tulsa"],
  ["Ueno","台東区上野","Ueno","Ueno","Ueno","Ueno"],
  ["Uji","宇治市","Uji","Uji","Uji","Uji"],
  ["Ulaanbaatar","ウランバートル","烏蘭巴托","울란바토르","อูลานบาตอร์","Ulan-Bator"],
  ["Unzen","雲仙市","Unzen","Unzen","Unzen","Unzen"],
  ["Urasoe","浦添市","Urasoe","Urasoe","Urasoe","Urasoe"],
  ["Uruma","うるま市","Uruma","Uruma","Uruma","Uruma"],
  ["Utashinai","歌志内市","Utashinai","Utashinai","Utashinai","Utashinai"],
  ["Utazu","宇多津町","Utazu","Utazu","Utazu","Utazu"],
  ["Utsunomiya","宇都宮市","Utsunomiya","Utsunomiya","Utsunomiya","Utsunomiya"],
  ["Valencia","バレンシア","瓦倫西亞","발렌시아","บาเลนเซีย","Valencia"],
  ["Valletta","バレッタ","瓦雷塔","발레타","วัลเลตตา","Valletta"],
  ["Vancouver","バンクーバー","溫哥華","밴쿠버","แวนคูเวอร์","Vancouver"],
  ["Victoria","ビクトリア","維多利亞","빅토리아","วิกตอเรีย","Victoria"],
  ["Vienna","ウィーン","維也納","비엔나","เวียนนา","Wien"],
  ["Vientiane","ヴィエンチャン","永珍","비엔티안","เวียงจันทน์","Vientiane"],
  ["Vilnius","ヴィリニュス","維爾紐斯","빌니우스","วิลนีอุส","Wilna"],
  ["Wakasa","若桜町","Wakasa","Wakasa","Wakasa","Wakasa"],
  ["Wakayama","和歌山","和歌山","와카야마","วากายามะ","Wakayama","和歌山県","和歌山縣","和歌山市"],
  ["Wakkanai","稚内市","Wakkanai","Wakkanai","Wakkanai","Wakkanai"],
  ["Wakuya","涌谷町","Wakuya","Wakuya","Wakuya","Wakuya"],
  ["Warsaw","ワルシャワ","華沙","바르샤바","วอร์ซอ","Warschau"],
  ["Watarai","度会町","Watarai","Watarai","Watarai","Watarai"],
  ["Watori","亘理町","Watori","Watori","Watori","Watori"],
  ["Windhoek","ウィントフック","溫荷克","빈트후크","วินด์ฮุก","Windhuk"],
  ["Winnipeg","ウィニペグ","温尼伯","위니펙","วินนิเพก","Winnipeg"],
  ["Yabuki","矢吹町","Yabuki","Yabuki","Yabuki","Yabuki"],
  ["Yamagata","山形","山形","야마가타","ยามางาตะ","Yamagata","山形県","山形縣"],
  ["Yamaguchi","山口","山口","야마구치","ยามางุจิ","Yamaguchi","山口県","山口縣"],
  ["Yamamoto","山元町","Yamamoto","Yamamoto","Yamamoto","Yamamoto"],
  ["Yamanashi","山梨","山梨","야마나시","ยามานาชิ","Yamanashi","山梨県","山梨縣"],
  ["Yanaizu","柳津町","Yanaizu","Yanaizu","Yanaizu","Yanaizu"],
  ["Yasugi","安来市","Yasugi","Yasugi","Yasugi","Yasugi"],
  ["Yazu","八頭町","Yazu","Yazu","Yazu","Yazu"],
  ["Yogyakarta","ジョグジャカルタ","日惹","욕야카르타","ยอกยาการ์ตา","Yogyakarta"],
  ["Yokkaichi","四日市市","Yokkaichi","Yokkaichi","Yokkaichi","Yokkaichi"],
  ["Yokohama","横浜","橫濱","요코하마","โยโกฮามะ","Yokohama","横浜市"],
  ["Yokosuka","横須賀","橫須賀","Yokosuka","โยโกซูกะ","Yokosuka"],
  ["Yokote","横手市","Yokote","Yokote","Yokote","Yokote"],
  ["Yonago","米子市","Yonago","Yonago","Yonago","Yonago"],
  ["Yugawa","湯川村","Yugawa","Yugawa","Yugawa","Yugawa"],
  ["Yurihama","湯梨浜町","Yurihama","Yurihama","Yurihama","Yurihama"],
  ["Zagreb","ザグレブ","薩格勒勃","자그레브","ซาเกร็บ","Zagreb"],
  ["Zao","蔵王町","Zao","Zao","Zao","Zao"],
  ["Zentsuji","善通寺市","Zentsuji","Zentsuji","Zentsuji","Zentsuji"],
  ["Zurich","チューリッヒ","蘇黎世","취리히","ซูริก","Zürich"],
  ["Kobe","神戸市","神戶","고베","โกเบ","Kobe"],
  ["Sakai","堺市","堺市","사카이","ซาไก","Sakai"],
  ["Saitama City","さいたま市","埼玉市","사이타마시","ไซตามะ","Saitama City"],
  ["Sagamihara","相模原市","相模原","사가미하라","ซางามิฮาระ","Sagamihara"],
  ["Kawasaki City","川崎市","川崎","가와사키","คาวาซากิ","Kawasaki City"],
  ["Morioka","盛岡市","盛岡","모리오카","โมริโอกะ","Morioka"],
  ["Maebashi","前橋市","前橋","마에바시","มาเอบาชิ","Maebashi"],
  ["Mito","水戸市","水戸","미토","มิโตะ","Mito"],
  ["Kofu City","甲府市","甲府","고후","โคฟุ","Kofu City"],
  ["Matsue","松江市","松江","마쓰에","มัตสึเอะ","Matsue"],
  ["Milwaukee","ミルウォーキー","密爾瓦基","밀워키","มิลวอกี","Milwaukee"]
];

const THAI_PUA_MAP = {
  '\uf700': '\u0e10', '\uf701': '\u0e34', '\uf702': '\u0e35', '\uf703': '\u0e36', '\uf704': '\u0e37',
  '\uf705': '\u0e48', '\uf706': '\u0e49', '\uf707': '\u0e4a', '\uf708': '\u0e4b', '\uf709': '\u0e4c',
  '\uf70a': '\u0e48', '\uf70b': '\u0e49', '\uf70c': '\u0e4a', '\uf70d': '\u0e4b', '\uf70e': '\u0e4c',
  '\uf70f': '\u0e0d', '\uf710': '\u0e31', '\uf711': '\u0e4d', '\uf712': '\u0e47',
  '\uf713': '\u0e48', '\uf714': '\u0e49', '\uf715': '\u0e4a', '\uf716': '\u0e4b', '\uf717': '\u0e4c',
  '\uf718': '\u0e38', '\uf719': '\u0e39', '\uf71a': '\u0e3a'
};

export function normalizeThaiPua(raw) {
  return String(raw || '').replace(/[\uf700-\uf71a]/g, (ch) => THAI_PUA_MAP[ch] || ch);
}

// Common English words that must NOT auto-match inside English text (non-English names still match)
const LATIN_SKIP_LOWER = new Set(['date', 'nice', 'bath', 'split', 'mobile', 'reading', 'sale', 'best', 'orange']);

const LATIN_RE = /^[A-Za-zÀ-ÖØ-öø-ÿ'’\-.\s]+$/;
const KANJI_RE = /[\u4E00-\u9FFF\u3400-\u4DBF]/;
const KATA_ONLY_RE = /^[\u30A1-\u30FA\u30FC・\s]+$/;
const HANGUL_RE = /[\uAC00-\uD7A3]/;
const JP_MUN_SUFFIX_RE = /[都道府県市町村区]$/;
const DELIM_L = '(?:^|[\\s,、_\\-/()（）.:：・「」『』【】\\[\\]]|(?:gofest|gotour|safari|gowa|l?bg)(?:20\\d{2})?|20\\d{2})';
const DELIM_R = '(?:20\\d{2})?(?:L?BG)?(?:$|[\\s,、_\\-/()（）.:：・「」『』【】\\[\\]])';

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildBoundaryRegex(name) {
  const esc = escapeRegExp(name);
  if (LATIN_RE.test(name)) {
    return new RegExp(`${DELIM_L}(${esc})${DELIM_R}`, 'i');
  }
  if (KATA_ONLY_RE.test(name)) {
    return new RegExp(`(?:^|[^\u30A1-\u30FA\u30FC])(${esc})(?:$|[^\u30A1-\u30FA\u30FC])`);
  }
  if (KANJI_RE.test(name)) {
    return new RegExp(`(?:^|[^\u4E00-\u9FFF\u3400-\u4DBF]|[都道府県])(${esc})`);
  }
  if (HANGUL_RE.test(name)) {
    if (name.length <= 2) {
      return new RegExp(`(?:^|[^\uAC00-\uD7A3])(${esc})(?:$|[^\uAC00-\uD7A3]|[시도역])`);
    }
    return new RegExp(`(?:^|[^\uAC00-\uD7A3])(${esc})`);
  }
  return new RegExp(`(${esc})`, 'i');
}

const CITY_FALSE_POSITIVE_WORDS = [
  '大津波', '大分前', '三重に', '日向ぼっこ', '朝日新聞', '昭和時代',
  '大和撫子', '伊勢海老', '奈良漬け', '高松宮', '松山千春', '大山椒'
];

function isCityFalsePositiveAt(text, start, matchedLen) {
  for (const w of CITY_FALSE_POSITIVE_WORDS) {
    if (w.length > matchedLen && text.startsWith(w, start)) return true;
  }
  return false;
}

function execMatchSpan(re, text) {
  const m = re.exec(text);
  if (!m || !m[1]) return null;
  const offset = m[0].toLowerCase().indexOf(m[1].toLowerCase());
  const start = m.index + (offset >= 0 ? offset : 0);
  if (isCityFalsePositiveAt(text, start, m[1].length)) return null;
  return { start, end: start + m[1].length };
}

function splitAliasList(raw) {
  return String(raw || '')
    .split(/[,、\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function parseCityAliasLine(line) {
  const parts = String(line || '')
    .split(/[,、，\t]+/)
    .map((s) => normalizeThaiPua(s).trim().slice(0, 48))
    .filter(Boolean);
  const unique = new Set(parts.map((p) => p.toLowerCase()));
  return unique.size >= 2 ? parts.slice(0, 16) : null;
}

export function sanitizeCityAliasEntriesClient(rawEntries) {
  if (!Array.isArray(rawEntries)) return [];
  const out = [];
  for (const row of rawEntries) {
    if (!Array.isArray(row)) continue;
    const cleaned = row
      .map((v) => normalizeThaiPua(v).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 48))
      .filter(Boolean)
      .slice(0, 16);
    if (new Set(cleaned.map((x) => x.toLowerCase())).size >= 2) {
      out.push(cleaned);
    }
  }
  return out;
}

function buildMatchers(tuples) {
  return tuples.map((tuple) => {
    const checks = [];
    const seenKey = new Set();
    const enLow = String(tuple[0] || '').trim().toLowerCase();
    const hasNonEnTranslation = tuple.slice(2, 6).some((v) => {
      const s = String(v || '').trim().toLowerCase();
      return s && s !== enLow;
    });

    for (let i = 0; i < tuple.length; i++) {
      const name = String(tuple[i] || '').trim();
      if (!name) continue;
      const low = name.toLowerCase();
      if (seenKey.has(low)) continue;
      seenKey.add(low);

      if (LATIN_RE.test(name)) {
        if (name.length < 2 || LATIN_SKIP_LOWER.has(low)) continue;
        checks.push({ low, re: buildBoundaryRegex(name) });
      } else {
        if (name.length >= 2) {
          checks.push({ low, re: buildBoundaryRegex(name) });
        }
        if ((i === 1 || i >= 6) && JP_MUN_SUFFIX_RE.test(name)) {
          const stem = name.replace(JP_MUN_SUFFIX_RE, '');
          if (stem.length >= 2 && !seenKey.has(stem.toLowerCase())) {
            seenKey.add(stem.toLowerCase());
            checks.push({ low: stem.toLowerCase(), re: buildBoundaryRegex(stem) });
          }
        }
      }
    }
    return { tuple, checks, hasNonEnTranslation };
  });
}

let activeTuples = BUILTIN_CITY_TUPLES;
let activeSource = 'builtin';
let activeMatchers = buildMatchers(activeTuples);

export function getBuiltinCityTuples() {
  return BUILTIN_CITY_TUPLES;
}

export function getActiveCityTuples() {
  return activeTuples;
}

export function getActiveCityAliasCount() {
  return activeTuples.length;
}

export function getCityAliasesSource() {
  return activeSource;
}

export function mergeBuiltinWithKvTuples(kvEntries) {
  const cleanedKv = sanitizeCityAliasEntriesClient(kvEntries);
  const result = BUILTIN_CITY_TUPLES.map((r) => [...r]);
  const idxByKey = new Map();
  result.forEach((row, idx) => {
    const k = String(row[0] || '').trim().toLowerCase();
    if (k && !idxByKey.has(k)) idxByKey.set(k, idx);
  });
  for (const row of cleanedKv) {
    const k = String(row[0] || '').trim().toLowerCase();
    if (!k) continue;
    if (!idxByKey.has(k)) {
      idxByKey.set(k, result.length);
      result.push([...row]);
    } else {
      const target = result[idxByKey.get(k)];
      const existingSet = new Set(target.map((x) => x.toLowerCase()));
      for (const term of row) {
        if (target.length >= 16) break;
        const low = term.toLowerCase();
        if (!existingSet.has(low)) {
          existingSet.add(low);
          target.push(term);
        }
      }
    }
  }
  return result;
}

export function setLiveCityTuples(entries, { source = 'kv', mergeWithBuiltin = false } = {}) {
  const cleaned = sanitizeCityAliasEntriesClient(entries);
  if (cleaned.length > 0) {
    activeTuples = mergeWithBuiltin ? mergeBuiltinWithKvTuples(cleaned) : cleaned;
    activeSource = mergeWithBuiltin ? 'kv+builtin' : (source || 'kv');
    activeMatchers = buildMatchers(activeTuples);
    return { source: activeSource, count: activeTuples.length };
  }
  activeTuples = BUILTIN_CITY_TUPLES;
  activeSource = 'builtin';
  activeMatchers = buildMatchers(activeTuples);
  return { source: activeSource, count: activeTuples.length };
}

function findMatchedIndicesForText(text) {
  const s = String(text || '').trim();
  if (!s) return [];
  const hits = [];
  for (let mi = 0; mi < activeMatchers.length; mi++) {
    const m = activeMatchers[mi];
    let bestSpan = null;
    for (const chk of m.checks) {
      const sp = execMatchSpan(chk.re, s);
      if (sp && (!bestSpan || (sp.end - sp.start) > (bestSpan.end - bestSpan.start))) {
        bestSpan = sp;
      }
    }
    if (bestSpan) hits.push({ mi, span: bestSpan });
  }
  // Longest-span subsumption (e.g. '大津市' suppresses '津市', 'นิวไทเป' suppresses 'ไทเป')
  const kept = [];
  for (let i = 0; i < hits.length; i++) {
    const a = hits[i].span;
    let subsumed = false;
    for (let j = 0; j < hits.length; j++) {
      if (i === j) continue;
      const b = hits[j].span;
      if (b.start <= a.start && a.end <= b.end && (b.end - b.start) > (a.end - a.start)) {
        subsumed = true;
        break;
      }
    }
    if (!subsumed) kept.push(hits[i].mi);
  }
  return kept;
}

/**
 * Enrich an alias string with multilingual city names matched from label + aliases.
 * Uses active KV dictionary if loaded, otherwise built-in 540 entries.
 * Boundary-safe CJK/Katakana/Hangul/Latin matching + longest-span subsumption.
 */
export function enrichCityAliases(label, aliasesStr, { maxAliases = 24 } = {}) {
  const existingList = splitAliasList(aliasesStr);
  const existingSet = new Set(existingList.map((s) => s.toLowerCase()));
  const inputs = [String(label || '').trim(), ...existingList].filter(Boolean);

  const matchedIndexSet = new Set();
  for (const txt of inputs) {
    for (const mi of findMatchedIndicesForText(txt)) {
      matchedIndexSet.add(mi);
    }
  }

  const matchedCities = [];
  const toAdd = [];
  const addSet = new Set(existingSet);
  let hasUntranslatedOnly = false;

  for (const mi of matchedIndexSet) {
    const { tuple, hasNonEnTranslation } = activeMatchers[mi];
    matchedCities.push(tuple[1] || tuple[0]);
    if (!hasNonEnTranslation) hasUntranslatedOnly = true;
    for (const candidate of tuple) {
      const clean = String(candidate || '').trim();
      if (!clean) continue;
      const clow = clean.toLowerCase();
      if (!addSet.has(clow)) {
        addSet.add(clow);
        toAdd.push(clean);
      }
    }
  }

  const combined = existingList.concat(toAdd);
  const truncated = combined.length > maxAliases;
  const finalList = truncated ? combined.slice(0, maxAliases) : combined;
  const addedCount = Math.max(0, finalList.length - existingList.length);

  return {
    merged: finalList.join(', '),
    addedCount,
    matchedCities,
    truncated,
    hasUntranslatedOnly,
    source: activeSource
  };
}

/**
 * Classify incoming city alias rows against active dictionary (KV if loaded, else built-in 540).
 * Mirrors Worker mode:'add_new' duplicate detection (primary EN match or JA match),
 * and deduplicates within the incoming batch itself.
 */
export function classifyCityAliasCandidates(rawRows) {
  const existing = activeTuples || [];
  const existingPrimary = new Map();
  const existingJa = new Map();
  for (const row of existing) {
    const p0 = String(row[0] || '').trim().toLowerCase();
    if (p0 && !existingPrimary.has(p0)) existingPrimary.set(p0, row[0]);
    const p1 = String(row[1] || '').trim().toLowerCase();
    if (p1 && p1.length >= 2 && p1 !== p0 && !existingJa.has(p1)) existingJa.set(p1, row[0]);
  }

  const sanitized = sanitizeCityAliasEntriesClient(rawRows);
  const batchPrimary = new Set();
  const batchJa = new Set();
  const newRows = [];
  const duplicateRows = [];

  for (const row of sanitized) {
    const p0 = String(row[0] || '').trim().toLowerCase();
    const p1 = String(row[1] || '').trim().toLowerCase();
    if (!p0) continue;

    let matchedWith = '';
    if (existingPrimary.has(p0)) {
      matchedWith = existingPrimary.get(p0);
    } else {
      for (const term of row) {
        const tl = String(term || '').trim().toLowerCase();
        if (existingPrimary.has(tl)) {
          matchedWith = existingPrimary.get(tl);
          break;
        }
      }
    }
    if (!matchedWith && p1 && p1.length >= 2 && p1 !== p0 && existingJa.has(p1)) {
      matchedWith = existingJa.get(p1);
    }
    if (matchedWith) {
      duplicateRows.push({ row, matchedWith, reason: 'existing' });
      continue;
    }

    if (batchPrimary.has(p0) || (p1 && p1.length >= 2 && p1 !== p0 && batchJa.has(p1))) {
      duplicateRows.push({ row, matchedWith: row[0], reason: 'batch_dup' });
      continue;
    }
    batchPrimary.add(p0);
    if (p1 && p1.length >= 2 && p1 !== p0) batchJa.add(p1);
    newRows.push(row);
  }

  return { newRows, duplicateRows, source: activeSource, activeCount: existing.length };
}
