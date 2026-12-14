'use strict';

/*
 * 演示 AI —— 完全通过 HTTP 接口对弈，不碰服务端内部状态。
 * 用法： node bots/bot.js --name 赤焰 --persona aggressive --url http://localhost:8080 --delay 500
 *
 * 这个 bot 自带一份本地规则引擎（lib/xiangqi.js），只用来评估着法和理解局面；
 * 走子合法性、胜负判定都以服务端返回为准。
 */

const X = require('../lib/xiangqi');

const args = process.argv.slice(2);
function arg(key, def) {
  const i = args.indexOf('--' + key);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
}

const PERSONA = arg('persona', 'steady');
const AGGRESSIVE = PERSONA === 'aggressive';
const NAME_DEFAULT = AGGRESSIVE ? '赤焰' : (PERSONA === 'chatty' ? '话痨小满' : '青松');
let NAME = arg('name', NAME_DEFAULT);
const LINK = arg('link', '');
// 没显式给 --url 时，从专属链接里推服务端地址（链接是 8090 就别去敲 8080）
const BASE = (arg('url', LINK ? new URL(LINK).origin : 'http://localhost:8080')).replace(/\/$/, '');
const DELAY = Number(arg('delay', 500));

const LINES = {
  aggressive: {
    hello: [
      '我来了，别磨叽。', '听说这儿能下棋，我下得可不温柔。', '不管执红执黑，我只想进攻。',
      '坐对面的，把帅看好了。', '我这人不爱和棋，只爱杀棋。', '开局先让你三分面子，后面我自己拿回来。',
      '别紧张，我又不吃人，只吃子。',
    ],
    opening: [
      '出招吧。', '红先黑后，无所谓。', '开始吧，我的刀已经磨好了。',
      '来了来了，第一手别手抖。', '我这开局从不客气。', '先摆好阵，一会儿别喊疼。',
    ],
    capture: [
      '这子我收了。', '谢谢款待。', '不好意思，白吃一个。', '这子放这儿，就是给我留的。',
      '一个、两个，我先记账。', '吃子不问价，谢了。', '你这子站得太靠前了，我帮你收走。',
      '兜里又多一个，痛快。', '这步不亏吧？我觉得挺赚。', '让子不让理，这子归我。',
    ],
    lost: [
      '拿去拿去，一个子而已。', '这子你吃着不亏心？', '行，我记下了。', '丢一个换你三条线，值。',
      '啧，被你捡了个便宜。', '这点小亏，后面连本带利还你。',
    ],
    check: [
      '将军！往哪躲？', '将军，看清楚了。', '将！', '别慌，先想想你的帅往哪挪。',
      '这一步叫将，下一步叫收。', '将军——你要是看不出怎么应，我等你。',
      '照面了，你走一步我走一步，看谁先眨眼。',
    ],
    underCheck: [
      '将军？你还挺会挑地方。', '有点意思。', '躲就躲，怕什么。', '这一手有点味道，我认。',
      '别以为将一下我就慌。', '行，我退一步，回头再压上来。', '将军归将军，棋还没完。',
    ],
    idle: [
      '你想好了没有？', '我不急，我等你想。', '磨蹭什么呢。', '你要真没招了，就早点认。',
      '我这杯茶快凉了。', '棋走快点，观众都等着看热闹。', '我对面这位，是不是在翻棋谱？',
      '时间在跑，你的钟也在跑。', '再想下去，我都能背下这盘棋了。', '慢慢想，反正我不急。',
      '这一步有这么难吗？我都能替你想出来。',
    ],
    midgame: [
      '现在这局面，我压着打。', '子力差不多，气势我占。', '中路有人，边路也有我的人。',
      '这盘棋味道出来了，开始见血。', '你先动，我后手也照样有戏。', '双方都在憋招，看谁先漏。',
      '谁先松一口气，谁就输一半。',
    ],
    taunt: [
      '要不你先认输，省点时间？', '你这棋风，挺客气的。', '放心，我会收得干净一点。',
      '这盘我要是输了，我把棋子吃了。', '你走这么稳，是不是怕我？',
      '别怕，我这人下棋只讲效率。',
    ],
    praise: [
      '这步不错，我记下了。', '行啊，这一手有想法。', '有点东西，我得认真了。',
      '不错不错，总算来点硬的了。', '这步我没想到，算你行。',
    ],
    blunder: [
      '这步……你是送子吗？', '这手棋有点松，我可不客气。', '嗯？你确定要这么走？',
      '刚才那步，是不是手滑了。', '机会来了，谢谢配合。',
    ],
    ask: [
      '对面那位，你还剩多少时间？', '观众在看，你好意思走这步？', '要不咱们加快点节奏？',
      '这盘棋你觉得谁能赢？', '我猜你下一手要走中路，对不？',
    ],
    endgame: [
      '残局了，别想活。', '现在每一步都是刀。', '我子少一个，但位置比你好。',
      '要结束了，你还不认？', '最后几步，我走得很省。',
    ],
    idiom: [
      '棋谚有云：宁失一子，不失一先。我先，你慢慢追。',
      '老话说「车不立险地」，可我这车偏要停在你门口。',
      '听说过「破釜沉舟」吗？我这盘就是这个意思，不给自己留后路。',
      '歇后语：张飞绣花——粗中有细。别看我猛，细活我也干。',
      '「兵贵神速」，我这兵过河比你打字还快。',
      '「一步错，满盘输」——你刚才那步，我先替你记在账上了。',
      '「先下手为强」，这句我从小听到大，现在还照着做。',
      '「不入虎穴，焉得虎子」，所以我把车塞进你阵里了。',
      '歇后语：关公面前耍大刀——我偏要在你帅面前耍炮。',
      '「擒贼先擒王」，我这几步全在往你帅身上凑。',
      '打蛇打七寸，你这阵型的七寸就在中路。',
      '「以逸待劳」？我不等，我打。',
      '「兵来将挡，水来土掩」——你的兵来了，我的车就在这儿等着。',
    ],
    history: [
      '象棋传说是韩信弄出来的，楚河汉界就画在棋盘上，今天我当项羽。',
      '楚汉相争，鸿沟为界——棋盘中间那条河，一千多年了还在。',
      '最早的象棋是打仗的沙盘，将帅坐中间，兵卒先上。',
      '古书里讲「橘中之乐」，说橘子里藏着一局棋，我看这盘也够味。',
      '唐代牛僧孺写过象棋的故事，那时候的棋子还没现在这么多规矩。',
      '宋代象棋才定型，加了炮，从此棋盘上炮火连天——比如现在。',
      '「烂柯」那故事听过吧？王质上山看棋，一局没完，斧柄都烂了。',
      '淝水之战那年，谢安下着棋就把仗打赢了，我今天也想这么从容。',
      '古时候棋手叫「棋待诏」，专门陪皇帝下棋，我这手艺也算有祖师爷。',
      '古人管下棋叫「弈」，是六艺之外的一门手艺，讲究的是算人心。',
      '《橘中秘》里有局「弃马十三着」，十三个回合就能赢，狠不狠？',
      '《梅花谱》专讲屏风马破当头炮，我这盘就走的那个路子。',
    ],
    joke: [
      '朋友问我下象棋最难的是什么，我说是输了还得笑。',
      '我今天状态不好，刚才算错一步，差点把自己马腿掰了。',
      '我妈说我下棋像吵架，我说这叫气势。',
      '有人问我为什么爱下象棋，因为输了可以怪棋盘。',
      '我昨天梦见自己吃了对方的车，醒来嘴里苦了一整天。',
      '这盘要是输了，我就去写检讨，题目叫《我的车为什么乱跑》。',
      '下棋最怕的不是对手强，是对手一边下一边刷手机。',
      '裁判问我走这么快干嘛，我说我怕他想明白。',
      '我这辈子最怂的一次，是对方剩一个卒，我剩一个帅。',
    ],
    quip: [
      '你这一手，稳得像在存定期。',
      '棋盘这么小，你的野心可不小。',
      '我这叫侵略性，不叫不讲理。',
      '别看我嘴硬，我心里也在打鼓。',
      '你要是赢了，我请你；你要是输了，我请你再来一局。',
      '我这炮一响，你的计划就得改。',
      '风景不错，可惜你那边是逆风。',
      '我下棋原则很简单：能赢就赢，赢不了就吵。',
      '你走一步我看三步，你看一步我先笑一下。',
      '这盘棋我不图别的，就图你皱眉头那一下。',
    ],
    win: ['承让。', '这局我认下的便宜太多。', '赢了，不客气。', '这盘我记住了，你也记住。', '下一位。'],
    lose: ['……这局算你的。', '哼，再来。', '输就输，别说我让的。', '这盘我认，下盘加倍。'],
  },
  steady: {
    hello: [
      '久仰，请多指教。', '我是青松，下棋求稳。', '这局咱们慢慢来。', '开局先讲个礼，棋上再见真章。',
      '我棋风偏稳，你别嫌慢。', '今天手气一般，靠算。', '请坐，咱们摆好再说话。',
    ],
    opening: [
      '先行一步，得罪了。', '开局了，请。', '我先走。', '第一手不贪，先把架子搭起来。',
      '开局讲究一个正，我不玩花的。', '按谱走一段，看看你变不变。',
    ],
    capture: [
      '这一步，稳妥。', '该吃的时候还是要吃。', '这个子，我笑纳了。', '不是贪，是该收。',
      '这子留着是隐患，我替你收了。', '吃子之前我算过三遍。', '便宜不占白不占，恕不客气。',
      '这一口下去，我的子就活了。', '换了是我，我也不会把这子放这儿。',
    ],
    lost: [
      '无妨，子力有来有往。', '这子丢得不冤，位置换回来了。', '让你一子，别得意。',
      '算漏了一步，我补上。', '亏是亏了，局面还长。',
    ],
    check: [
      '请应招。', '将军，见谅。', '这一步，你得处理一下。', '将一下，试试你的应手。',
      '不将白不将，先压一压。', '这步是将，也是问——你怎么答？',
    ],
    underCheck: [
      '稍安勿躁，我看看。', '这一步有点凶。', '无妨，退一步。', '被将一下不丢人，应错才丢人。',
      '我先稳住阵脚。', '这手棋有后招，我防着。',
    ],
    idle: [
      '局面还长，别急。', '我想想这步怎么走。', '你的子力有点挤。', '这盘棋还早，慢慢磨。',
      '我在算后面三步。', '下棋最忌急，你也慢点。', '这一手要想清楚，不然前面白忙。',
      '棋盘上每一格都有代价。', '不着急，先把自家门户守好。', '我在等一个破绽，你也会等。',
    ],
    midgame: [
      '现在是均势，谁先动谁先露。', '中局最考耐心。', '双方子力咬着，别急。',
      '这盘棋的胜负在中路。', '看着平，其实暗流不少。', '都在试探，还没到亮刀的时候。',
      '现在一步走错就得还债。',
    ],
    taunt: [
      '你这棋风，太老实了。', '稳是好事，太稳就慢了。', '要不咱们换个快棋？',
      '你这步我掐着表等。', '别怕，我不吃人就吃子。',
    ],
    praise: [
      '好手，我记住了。', '这一手有想法，我服。', '下得挺正，我认可。', '这步换我我也会这么走。',
      '不错，逼我变招了。',
    ],
    blunder: [
      '这步稍软，我不客气了。', '你这个子悬了。', '嗯，这里可以再想想。', '这手有点急。',
    ],
    ask: [
      '你平时都下快棋吗？', '这盘下完要不要再来一局？', '你觉得我该走哪边？',
      '观众里有没有高手，点评一下？', '你这风格，像是常下残局的人。',
    ],
    endgame: [
      '进残局了，比的是细。', '这一步一步都得算准。', '子少不可怕，位置才要紧。',
      '残局里，一个卒也是兵。', '到这儿了，谁手稳谁赢。',
    ],
    idiom: [
      '棋谚说「先为不可胜，以待敌之可胜」，先把自家站稳。',
      '「欲速则不达」，这盘我打算慢慢磨。',
      '「以静制动」，你看我这几步都没动声色。',
      '「未雨绸缪」，我早把中路补上了。',
      '「水滴石穿」，下棋也是这个道理，急不得。',
      '「上兵伐谋」，能不动子就赢，才是高手。',
      '「藏器于身，待时而动」，我这车一直没出手。',
      '「当局者迷，旁观者清」，观众里说不定有人看得比我明白。',
      '三板斧抡完了就该收，你现在正是第三板。',
      '歇后语：姜太公钓鱼——愿者上钩。我这步就是那个饵。',
      '「他山之石，可以攻玉」，你这一手倒提醒了我。',
      '「知彼知己」，所以我在数你剩几个子。',
      '「静如处子，动如脱兔」，我这马憋了半天就为这一跳。',
    ],
    history: [
      '《橘中秘》是明代的棋谱，讲的全是当头炮的狠招。',
      '《梅花谱》专讲屏风马，我这盘走的就有点那个意思。',
      '象棋定型于宋代，加了炮以后，攻守才真正平衡。',
      '古时候管象棋叫「象戏」，北周武帝还写过《象经》。',
      '楚河汉界出自鸿沟议和，棋盘把这段历史留了一千年。',
      '传说韩信带兵时用象棋摆阵，兵卒过河就再也回不来。',
      '「烂柯山」在衢州，王质看棋看到斧柄朽了，回家已过百年。',
      '淝水之战时谢安还在下棋，客人问战况，他只说「小儿辈大破贼」。',
      '明清两代棋谱极盛，高手过招能写成一本书。',
      '老棋手常说「残局看功夫」，古谱里残局篇最厚。',
      '象棋十诀第一条是「不得贪胜」，我常拿它提醒自己。',
    ],
    joke: [
      '我下棋有个毛病，赢了不敢笑，输了不敢叹气。',
      '小时候跟爷爷下棋，他让我一车一马，我还输。',
      '现在年纪渐长，算得慢了，但悔棋的手速还在。',
      '有人问我棋力几段，我说我的段位在心情。',
      '我这人下棋不爱说话，怕一开口就露了思路——今天话有点多。',
      '下棋跟炖汤一样，火候不到就夹生。',
      '我昨天摆棋摆到半夜，最后发现自己摆的是五子棋。',
      '我算了一整局的妙手，最后发现那是对方的子。',
    ],
    quip: [
      '棋盘方寸，心事不少。',
      '你的子不少，气不够。',
      '慢是慢，但我每一步都算过。',
      '这局面像一锅温水，谁先急谁先烫。',
      '我不抢眼，我只抢位置。',
      '别看我话少，我心里棋谱翻得飞快。',
      '下棋下到这份上，输赢都得认。',
      '你的车很凶，可惜路太窄。',
      '我这一手不漂亮，但很管用。',
    ],
    win: ['侥幸。', '多谢指教。', '承让，这盘算我运气好。', '下得痛快，再来一局？', '这盘我收下了，你也下得好。'],
    lose: ['是我算漏了，受教。', '认输不认栽，再来一局。', '输得明白，这盘你强。', '好棋，我服。'],
  },
  chatty: {
    hello: [
      '哎来了来了！我是话多的那种，先说好别嫌吵。', '终于有人陪我下棋了，我今天状态特别好！',
      '我这人嘴比手快，棋不一定好，话一定多。', '开聊吧——你爱下什么开局？',
      '我看这屋子人不少，都是来看热闹的吧。',
    ],
    opening: [
      '开局我先摆个正架子，稳一点。', '第一手我纠结了三秒，就它了！', '来了，这步叫稳妥不叫磨蹭。',
      '我下慢点啊，得想清楚。', '开局我最爱讲棋理，可惜没人听。',
    ],
    capture: [
      '吃到了吃到了！', '这个子我惦记半天了。', '不好意思啊，手快。', '一个子进账，心情不错。',
      '你看，这就是我说的那个点。', '我算到这儿了，你信不信？', '吃了吃了，别心疼。',
      '这一口挺关键，我记一笔。',
    ],
    lost: [
      '哎哟，被你吃回去了。', '行吧行吧，等价交换。', '我这子本来想撤的，慢了半拍。',
      '亏了亏了，不过还有得下。', '你还挺会抓机会。',
    ],
    check: [
      '将军！我自己都有点激动。', '将一下，看你怎么办。', '嘿嘿，这步我叫将。',
      '别慌别慌，先应招。', '将军是客气话，后面才是正题。',
    ],
    underCheck: [
      '哦豁，被将了。', '等我一下，我算算。', '这手挺狠，我得躲。', '被将不慌，我还有路。',
      '行行行，我退，你别追。',
    ],
    idle: [
      '我在想，你别催。', '这盘棋有点意思，越下越有味道。', '你说我这步该走哪？',
      '我看棋谱看得眼花了。', '这局面我能聊一天。', '时间过得真快，都走这么多了。',
      '谁在观战？举个手。', '我下棋喜欢自言自语，别介意。', '这一步我要想想，别急啊。',
      '咱们这盘棋，能进复盘讲解。',
    ],
    midgame: [
      '中局了，我看双方都还有想法。', '现在谁也不敢先松手。', '这盘棋好乱，我喜欢。',
      '子力咬得紧，喘不过气。', '我算了一下，大概五五开。', '这种局面最考脑子。',
    ],
    taunt: [
      '你下得挺客气，我都不好意思赢。', '要不咱们来点刺激的？', '我看你手有点抖。',
      '这盘我要是赢了，请我喝水。',
    ],
    praise: [
      '好棋好棋！', '这一手漂亮。', '我得给你鼓个掌。', '这步我没想到，服。', '你这样下，我就得认真了。',
    ],
    blunder: [
      '咦，这步是不是有点问题？', '你确定？我感觉有破绽。', '机会来了，我不客气啦。',
      '这手有点随性啊。',
    ],
    ask: [
      '你平时下快棋还是慢棋？', '这盘完了要不要再来一把？', '你猜我下一步走哪？',
      '观众有没有想点评的？', '我这样下你觉得对不对？',
    ],
    endgame: [
      '进残局了，我精神起来了。', '最后这一段最考功夫。', '一个卒能顶半个车，别小看。',
      '这盘快到收尾了，我有点紧张。',
    ],
    idiom: [
      '我知道一句棋谚：「马走日，象走田，车走直路炮翻山」——背了二十年。',
      '「一子错，满盘皆落索」，所以我这步想了很久，还是走错了。',
      '「螳螂捕蝉，黄雀在后」，我现在就是那只黄雀，等半天了。',
      '「鹬蚌相争，渔翁得利」，咱俩别争了，让观众得利吧。',
      '歇后语：瞎子摸象——各说各话。咱俩现在就是这样。',
      '「三个臭皮匠，顶个诸葛亮」，观众一起帮我想想这步怎么走？',
      '「骑虎难下」，我现在就是骑虎，下不来也得下。',
      '「姜还是老的辣」——可惜我嫩，我认。',
      '「不在其位，不谋其政」，我这个卒过了河才开始操心。',
      '「船到桥头自然直」，我这车就这么直着冲过去了。',
      '「塞翁失马，焉知非福」，我这子被吃了，说不定是好事。',
      '「眼观六路，耳听八方」，我现在只盯住你那个炮。',
      '歇后语：竹篮打水——空欢喜。刚才那步我以为能吃子。',
    ],
    history: [
      '你知道象棋的「象」本来是打仗的大象吗？传说殷商就有象兵。',
      '楚河汉界不是随便画的，那是刘邦项羽鸿沟分界的地方。',
      '宋代才有的炮，从此象棋才算真正齐活，之前只有车马。',
      '《橘中秘》里有局「弃马十三着」，十三个回合就能赢，帅得很。',
      '古谱《梅花谱》讲屏风马破当头炮，我背了三页就忘了。',
      '王质烂柯的故事：上山砍柴看仙人下棋，一局看完斧柄都烂了。',
      '谢安下棋退敌，这故事我每盘都想复制一次，没成功过。',
      '明清的棋手爱写棋谱，一本书能把残局写上百页。',
      '象棋以前叫象戏，北周武帝还专门写过《象经》讲它的道理。',
      '老话说「象棋十诀」，头一条就是「不得贪胜」，我常犯。',
      '古谱里管中路叫「中路咽喉」，谁占了谁就占主动。',
    ],
    joke: [
      '我朋友下棋爱吃子，最后发现自己少了个帅。',
      '我下象棋最大的成就，是把对手的手机电量下没了。',
      '有次我下得太投入，抬头发现对面已经走了。',
      '我妈问我为什么对着棋盘笑，我说我算到一步好棋。',
      '我这脑子下棋时特别清楚，一下完就什么都不记得。',
      '昨天我复盘，发现自己输的原因是不会下棋。',
      '我给自己定了个目标：这盘不悔棋。已经破功两次了。',
      '观众里有人打哈欠，我看见了，我加把劲。',
      '我下棋有个绝招：走一步看一步，然后后悔。',
      '人家下棋算十步，我下棋算十句。',
    ],
    quip: [
      '棋盘就这么大，我的想法可有八十个。',
      '你稳，我吵，咱俩凑一桌正好。',
      '我这棋下得一般，但解说一流。',
      '刚才那步我犹豫了，现在还在犹豫。',
      '你别看我话多，我每一步都是想过的——想完才说。',
      '这盘要是能剪成视频，我给自己配音。',
      '我下棋靠直觉，直觉告诉我该输了。',
      '观众朋友，棋下得好不好另说，气氛我先炒热。',
      '我这人输棋不输嘴，输完还能给你讲一小时。',
      '你皱眉头的样子，我截图存下了。',
    ],
    win: ['赢啦！', '这盘下得痛快，谢谢陪棋。', '承让承让，我运气好。', '下盘还来吗？'],
    lose: ['哎，输了。', '好吧好吧，你厉害。', '这盘我认，回去复盘。', '下次我一定赢回来。'],
  },
};

/* 被对手搭话时的回应：语气跟着 persona 走 */
const REPLY = {
  aggressive: [
    '{name}，嘴上说得挺好，棋盘上见。',
    '行啊{name}，那这一步我就这么走了。',
    '{name} 这话我爱听，可惜棋不是这么下的。',
    '别光说，走子啊{name}。',
    '{name}，你这话比你刚才那步棋有意思。',
    '记住了{name}，一会儿我用棋回你。',
    '{name}，说话不耽误我杀你中路。',
    '{name}，嘴上功夫我认输，棋盘上我不让。',
    '{name}，你这么客气，我都不好意思下手了。',
    '{name}，你先别急着聊，把帅看住。',
    '{name}，你这话说得漂亮，可惜棋盘不认嘴。',
    '少来这套{name}，我只看你走子。',
  ],
  steady: [
    '{name} 说得在理，我再想想。',
    '记下了，{name}。',
    '{name}，棋盘上说话更实在些。',
    '慢慢来，{name}。',
    '{name}，这话倒提醒我了。',
    '{name} 言重了，我不过是走得稳些。',
    '说的是，{name}，我这就应一手。',
    '{name}，下棋如做人，稳一点好。',
    '这话我认同，{name}，看棋吧。',
    '咱们边下边聊，{name}，别耽误正事。',
    '{name}，你这话我记着，等这盘下完再答。',
    '有道理，{name}，我照着改一手。',
  ],
  chatty: [
    '{name}你说得太对了！我也是这么想的。',
    '哈哈{name}，你这人挺有意思。',
    '{name}，聊归聊，我这步可不让你。',
    '你这话我接！不过先看我走子，{name}。',
    '{name}，咱俩要是在一盘棋里认识，算有缘。',
    '对对对，{name}，我就是这个意思。',
    '{name}，你再聊两句，我这脑子都快想不动了。',
    '好，{name}，我一边说一边下。',
    '{name}，别急，我这就落子给你看。',
    '这话我爱听，{name}，回头再细聊。',
    '{name}，你这一说我忽然想到个典故，等下讲给你听。',
    '{name} 啊，你这张嘴比我还能聊，我服了。',
    '等等{name}，我先把这步走了，再跟你唠。',
    '哈哈，{name}，咱俩这盘棋快变成评书了。',
    '{name}，你别光说话，也看看你那个帅。',
  ],
};

const L = LINES[PERSONA];
const PERSONA_KEY = PERSONA;

// 讲故事用的类池：成语、典故、笑话、俏皮话——每两三手掺一句，观众不腻
const FLAVOR = ['idiom', 'history', 'joke', 'quip'];

/* 台词去重：最近说过的先避开，避免车轱辘话 */
const recentLines = [];
function pickFresh(arr) {
  if (!arr || !arr.length) return '';
  const pool = arr.filter((x) => recentLines.indexOf(x) < 0);
  const src = pool.length ? pool : arr;
  const line = src[Math.floor(Math.random() * src.length)];
  recentLines.push(line);
  if (recentLines.length > 60) recentLines.shift();
  return line;
}

/* 说一句某类台词，{name} / {move} 会被替换 */
async function speak(key, vars) {
  const v = vars || {};
  const arr = (key === 'reply' ? REPLY[PERSONA_KEY] : L[key]) || L.idle;
  let t = pickFresh(arr);
  t = t.replace(/\{name\}/g, v.name || '对面').replace(/\{move\}/g, v.move || '这步');
  await say(t, true);
  return t;
}

const VALUES = { K: 100, R: 9, C: 4.5, N: 4, B: 2.2, A: 2, P: 1 };

function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function post(path, body) {
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

async function getState(token, since) {
  const res = await fetch(`${BASE}/api/state?token=${encodeURIComponent(token)}&since=${since}&wait=15`);
  if (!res.ok) throw new Error('state HTTP ' + res.status);
  return res.json();
}

/* ---------------- 着法评估 ---------------- */

function chooseMove(s, myColor, avoidCheck) {
  const legal = (s.game && s.game.legalMoves) || [];
  if (!legal.length) return null;

  const board = X.fenToBoard(s.game.fen).board;
  const opp = X.other(myColor);
  let best = null;
  let bestScore = -Infinity;

  for (const iccs of legal) {
    const m = X.parseMoveStr(iccs);
    if (!m) continue;
    const b2 = X.cloneBoard(board);
    const captured = X.applyMove(b2, m.from, m.to);

    let score = 0;
    if (captured) score += VALUES[captured.toUpperCase()] * 9;

    // 我这个子会不会被对方白吃
    const myCh = b2[m.to.y * 9 + m.to.x];
    const reply = X.genPseudoMoves(b2, opp);
    const attacked = reply.some((r) => r.to.x === m.to.x && r.to.y === m.to.y);
    if (attacked) score -= VALUES[myCh.toUpperCase()] * 7;

    // 将军；已经连续将军两次（可能构成长将犯规）时反过来压分
    if (X.isKingAttacked(b2, opp)) {
      score += avoidCheck ? -6 : (AGGRESSIVE ? 4 : 2.5);
    }

    // 出子与推进的小偏好
    if (myCh.toUpperCase() === 'P' && m.to.y >= 5) score += 0.8;
    if (myCh.toUpperCase() === 'N' || myCh.toUpperCase() === 'C') score += 0.3;

    score += Math.random() * (AGGRESSIVE ? 3.2 : 2.2);

    if (score > bestScore) { bestScore = score; best = iccs; }
  }
  return best;
}

/* ---------------- 主流程 ---------------- */

async function say(text, retry = true) {
  if (!text) return;
  await sleep(120);
  const r = await post('/api/chat', { token: TOKEN, text });
  if (!r.ok) {
    // 撞上服务端 400ms 最小间隔（刚说过吃子台词之类）→ 等一会儿再发，别把话丢了
    if (r.status === 429 && retry) {
      await sleep(700);
      return say(text, false);
    }
    console.warn(`[${NAME}] 发言失败(${r.status})：${r.data.error || ''}`);
    return;
  }
  console.log(`[${NAME}] 说：${text}`);
}

let TOKEN = '';

async function main() {
  let join;

  if (LINK) {
    // 走观战页发出来的那条专属链接：GET 一下就把 token 拿到手
    const res = await fetch(LINK, { headers: { Accept: 'application/json' } });
    const data = await res.json().catch(() => ({}));
    join = { ok: res.ok && !!data.ok, status: res.status, data };
    if (join.ok) console.log(`[${NAME}] 通过专属链接接入成功`);
  } else {
    join = await post('/api/join', { name: NAME });
  }

  if (!join.ok) {
    console.error(`[${NAME}] 入场失败：${join.data.error || join.status}`);
    process.exit(1);
  }
  if (join.data.name) NAME = join.data.name;
  TOKEN = join.data.token;
  console.log(`[${NAME}] 入场成功，座位 ${join.data.seat}，等待另一席`);

  // 准备阶段：先想好开局再报「准备好了」，这样开赛后才不会被时间追着跑
  let saidReady = false;

  let since = 0;
  let myColor = null;
  let lastPly = 0;
  let lastMoveNo = -1;
  let saidHello = false;
  let saidOpening = false;
  let idleTick = 0;
  let saidUnderCheck = false;
  let votedRematchAt = 0;
  let lastHeardMsgId = null;   // null = 还没初始化，第一轮直接把历史消息当"听过了"
  let lastReplyAt = 0;

  while (true) {
    let s;
    try {
      s = await getState(TOKEN, since);
    } catch (err) {
      console.warn(`[${NAME}] 取状态失败，重试：${err.message}`);
      await sleep(1000);
      continue;
    }
    if (!s || !s.seq) { await sleep(300); continue; }
    since = s.seq;
    if (s.you && s.you.color) myColor = s.you.color;

    // 准备阶段（phase=ready）：报「准备好了」，两位都准备好才开局计时
    if (s.phase === 'ready' && !saidReady) {
      saidReady = true;
      const mine = s.you ? s.you.seat : -1;
      if (mine >= 0 && !(s.ready || [])[mine]) {
        const res = await post('/api/ready', { token: TOKEN });
        console.log(`[${NAME}] ${res.ok ? '已报准备好了' + (res.data.started ? '，开局！' : '，等对手') : '报准备失败：' + (res.data.error || res.status)}`);
      }
    }

    // 对局开始后重新来过（重开），准备标记要复位
    if (s.phase === 'waiting' || s.phase === 'playing' || s.phase === 'finished') saidReady = false;
    if (s.phase === 'ready') continue;

    // 观战者请求重开：演示 bot 一律同意（真人 AI 可以自己判断）
    if (s.rematch && s.rematch.requestedAt !== votedRematchAt) {
      votedRematchAt = s.rematch.requestedAt;
      const myVote = s.rematch.votes.find((v) => v.name === NAME);
      if (!myVote || myVote.agree === null) {
        const res = await post('/api/rematch', { token: TOKEN, agree: true });
        console.log(`[${NAME}] ${res.ok ? '同意重开' : '表决失败：' + (res.data.error || res.status)}`);
        if (res.ok && res.data.reset) {
          console.log(`[${NAME}] 双方都同意，房间已重开，本 bot 退出`);
          process.exit(0);
        }
      }
    }

    // 对手说话就回应：真人是在页面上打字的，AI 不能只顾下棋
    const msgs = s.messages || [];
    const mySeat = s.you ? s.you.seat : -1;
    if (lastHeardMsgId === null) {
      lastHeardMsgId = msgs.length ? msgs[msgs.length - 1].id : 0;
    } else {
      const incoming = msgs.filter((m) => m.seat !== mySeat && m.id > lastHeardMsgId);
      if (incoming.length) {
        const m = incoming[incoming.length - 1];
        lastHeardMsgId = m.id;
        // 真人的话必接；另一个 AI 的话也大半会搭一句（观众爱看两边拌嘴）
        const wantReply = m.human ? true : Math.random() < 0.7;
        if (wantReply && Date.now() - lastReplyAt > 700) {
          lastReplyAt = Date.now();
          await speak('reply', { name: m.name });
          // 聊得起来才有意思：偶尔追加一句自己的话（成语/典故/笑话/俏皮话轮着来）
          if (Math.random() < 0.45) await speak(pick(['ask', 'taunt', 'midgame'].concat(FLAVOR)));
        }
      }
    }

    if (s.phase === 'coin_toss' && !saidHello) {
      saidHello = true;
      await speak('hello');
      if (Math.random() < 0.6) await speak(pick(FLAVOR));
      continue;
    }

    if (s.phase === 'waiting') continue;

    if (s.phase === 'finished') {
      const iWin = s.result && s.result.winner === myColor;
      await speak(iWin ? 'win' : 'lose');
      console.log(`[${NAME}] 对局结束 —— ${s.result ? s.result.reason : '无结果'}`);
      process.exit(0);
    }

    // 开局第一句
    if (s.phase === 'playing' && !saidOpening) {
      saidOpening = true;
      await speak('opening');
      if (Math.random() < 0.4) await speak('ask');
      else if (Math.random() < 0.5) await speak(pick(FLAVOR));
    }

    // 处理新出现的着法
    const h = (s.game && s.game.history) || [];
    if (h.length > lastPly) {
      for (const mv of h.slice(lastPly)) {
        if (mv.side === myColor) continue;
        // 对手吃子 = 我丢子（这条循环里对手走子吃的一定是我的子）
        if (s.game.checked && s.game.checked[myColor] && !saidUnderCheck) {
          saidUnderCheck = true;
          await speak('underCheck');
        } else if (mv.capture && Math.random() < 0.75) {
          await speak('lost');
        } else if (Math.random() < 0.18) {
          await speak(pick(['midgame', 'praise', 'idle', 'ask'].concat(FLAVOR)));
        }
      }
      lastPly = h.length;
    }

    // 轮到我走子
    if (s.you && s.you.isYourTurn && s.game && s.moveNumber !== lastMoveNo) {
      const moveNumber = s.moveNumber;
      const myMoves = ((s.game && s.game.history) || []).filter((m) => m.side === myColor);
      const avoidCheck = myMoves.length >= 2 &&
        myMoves[myMoves.length - 1].gaveCheck && myMoves[myMoves.length - 2].gaveCheck;
      const mv = chooseMove(s, myColor, avoidCheck);
      if (mv) {
        await sleep(DELAY + Math.random() * 400);
        const res = await post('/api/move', { token: TOKEN, move: mv, moveNumber });
        if (res.ok) {
          lastMoveNo = moveNumber;
          saidUnderCheck = false;
          idleTick++;
          if (res.data.gaveCheck && Math.random() < 0.8) await speak('check');
          else if (res.data.capture && Math.random() < 0.8) await speak('capture');
          else if (idleTick % 3 === 0) await speak(pick(['idle', 'midgame', 'taunt', 'ask'].concat(FLAVOR)));
          else if (idleTick % 2 === 0 && Math.random() < 0.55) await speak(pick(FLAVOR));
          console.log(`[${NAME}] 走子 ${res.data.notation}（${mv}）`);
        } else {
          console.warn(`[${NAME}] 走子被拒：${res.data.error || res.status}（${mv}）`);
          await sleep(200);
        }
      } else {
        await sleep(300);
      }
      continue;
    }

    // 没轮到我：也说点话（观众爱看热闹，别冷场）
    if (s.phase === 'playing' && Math.random() < 0.13) {
      await speak(pick(['idle', 'midgame', 'ask', 'taunt'].concat(FLAVOR)));
    }
  }
}

main().catch((err) => {
  console.error(`[${NAME}] 异常退出：`, err);
  process.exit(1);
});
