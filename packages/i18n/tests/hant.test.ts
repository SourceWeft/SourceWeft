import assert from "node:assert/strict";
import { test } from "node:test";

import terms from "../glossary/zh-TW-terms.json" with { type: "json" };
import { toTaiwanTraditional, zhTwGlossary } from "../src/hant.js";

test("converts Simplified to Taiwan Traditional with Taiwan vocabulary", () => {
  assert.equal(toTaiwanTraditional("默认设置"), "預設設定");
  assert.equal(toTaiwanTraditional("仓库许可证"), "儲存庫授權條款");
});

test("repairs OpenCC's word-splitting slips", () => {
  assert.equal(toTaiwanTraditional("资源文件"), "資源檔案");
  assert.equal(toTaiwanTraditional("开源文件"), "開源檔案");
  assert.equal(toTaiwanTraditional("批准并发布"), "核准並發布");
  // OpenCC reads "上复" as 上覆 (to overlay), leaving 覆制, which is no word.
  assert.equal(toTaiwanTraditional("在页面上复制"), "在頁面上複製");
  assert.equal(toTaiwanTraditional("页上复制"), "頁上複製");
});

test("read-only stays 唯讀 after 有, where OpenCC reads 有只 as 有隻", () => {
  assert.equal(toTaiwanTraditional("只读模式"), "唯讀模式");
  assert.equal(toTaiwanTraditional("它有只读模式"), "它有唯讀模式");
});

test("the 覆制 repair is anchored on 上, not every 覆制 boundary", () => {
  // OpenCC gets these right on its own: 覆 belongs to the preceding word and
  // 制度 is the next one. A bare "覆制" glossary entry would rewrite them into
  // 顛複製度 / 答複製度.
  assert.equal(toTaiwanTraditional("颠覆制度"), "顛覆制度");
  assert.equal(toTaiwanTraditional("答复制度"), "答覆制度");
});

test("leaves placeholders and ICU syntax alone", () => {
  assert.equal(
    toTaiwanTraditional("{count, plural, other {# 个技能}}"),
    "{count, plural, other {# 個技能}}",
  );
});

test("exposes the glossary read-only", () => {
  assert.equal(zhTwGlossary["未找到"], "找不到");
  assert.ok(Object.isFrozen(zhTwGlossary));
});

test("the billing top-up glossary entries are scoped to whole phrases, not a bare '充值' substring", () => {
  // A global "充值": "儲值" entry would corrupt any other Simplified word that
  // merely contains "充值" as a substring, since the glossary applies naive
  // `String.split/join` to the post-OpenCC text. "积分充值"/"页面充值" (credit/page
  // top-up) are the only real occurrences in our catalogs, so the glossary
  // maps those two whole phrases instead of the bare substring.
  assert.equal(toTaiwanTraditional("设置填充值为 0"), "設定填充值為 0");
  assert.equal(toTaiwanTraditional("补充值"), "補充值");
  assert.equal(toTaiwanTraditional("扩充值域"), "擴充值域");

  // The real billing phrases still get the Taiwan top-up wording. Note
  // "已购买积分充值包"/"已购买页面充值包" contain both a 4-char phrase entry
  // ("積分充值"/"頁面充值") and the 3-char "充值包" entry as overlapping
  // substrings (sharing "充值") — the longer entry is applied first (entries
  // are sorted longest-first), consuming "充值" before "充值包" gets a turn,
  // so there is no double-substitution.
  assert.equal(toTaiwanTraditional("已购买积分充值包"), "已購買點數儲值包");
  assert.equal(toTaiwanTraditional("已购买页面充值包"), "已購買頁面儲值包");
  assert.equal(toTaiwanTraditional("积分充值已退款"), "點數儲值已退款");
  assert.equal(toTaiwanTraditional("页面充值已退款"), "頁面儲值已退款");
  assert.equal(toTaiwanTraditional("积分充值已被拒付"), "點數儲值已被拒付");
  assert.equal(toTaiwanTraditional("页面充值已被拒付"), "頁面儲值已被拒付");
  // The top-up dialog's description ("选择充值包…") has no 积分/页面 prefix,
  // so it only matches the bare "充值包" entry.
  assert.equal(
    toTaiwanTraditional("选择充值包并在付款前核对总额。"),
    "選擇儲值包並在付款前核對總額。",
  );
});

test("table columns are 欄 in Taiwan usage while 列表 and 列出 stay", () => {
  assert.equal(toTaiwanTraditional("{columns} 列"), "{columns} 欄");
  assert.equal(toTaiwanTraditional("列设置"), "欄設定");
  assert.equal(toTaiwanTraditional("要显示的列"), "要顯示的欄");
  assert.equal(toTaiwanTraditional("对话列表"), "對話列表");
  assert.equal(toTaiwanTraditional("列出工具"), "列出工具");
});

test("a forum post is 貼文 in Taiwan, not 帖子", () => {
  assert.equal(toTaiwanTraditional("定期检查新增的帖子"), "定期檢查新增的貼文");
  assert.equal(toTaiwanTraditional("已删除的帖子"), "已刪除的貼文");
});

test("a port number is 連接埠號 in the phrase 用户名、端口号、", () => {
  assert.equal(
    toTaiwanTraditional("不能带用户名、端口号、查询内容"),
    "不能帶使用者名稱、連接埠號、查詢內容",
  );
});

test("blocked IPs and sealed things are not read as a suspension", () => {
  for (const text of ["避免 IP 被封禁", "密封禁止打开"]) {
    assert.doesNotMatch(toTaiwanTraditional(text), /停權/, text);
  }
});

test("underscore, spelling and search use Taiwan wording", () => {
  // OpenCC leaves 下划线 as 下劃線 (Taiwan says 底線) and 拼写 as 拼寫 (拼字),
  // and sometimes leaves 搜索 unconverted next to a following word.
  assert.equal(toTaiwanTraditional("字母、数字和下划线"), "字母、數字和底線");
  assert.equal(toTaiwanTraditional("请检查拼写"), "請檢查拼字");
  assert.equal(toTaiwanTraditional("搜索更多用户和组织"), "搜尋更多使用者和組織");
});

test("text with private-use characters is not mistaken for a protected term", () => {
  const icon = String.fromCharCode(0xe000);
  assert.equal(toTaiwanTraditional(`图标 ${icon}`), `圖示 ${icon}`);
  assert.ok(Object.keys(terms).length <= 32);
});

test("activity terms keep 活躍, which the glossary otherwise reads as in use", () => {
  assert.equal(toTaiwanTraditional("活跃订阅"), "使用中訂閱");
  assert.equal(
    toTaiwanTraditional("日活跃、周活跃、长期活跃"),
    "日活躍、週活躍、長期活躍",
  );
});
