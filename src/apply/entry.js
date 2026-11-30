export function applicationUrl(value) {
  const url = new URL(value);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password)
    throw new TypeError("Application needs an HTTP URL / 申请需要网页地址");
  return url.href;
}

// Job boards where applying always sends the resume kept on the board (投递, 立即沟通): the
// person approves, and the program presses it there, in the window where search signed them
// in. Nothing is opened before. The last column says what the press sends, for the approval.
const BOARD_SITES = [
  [
    "zhipin.com",
    "BOSS直聘",
    "cn-zhipin",
    "点「立即沟通」：发送你在 BOSS直聘上设的招呼语和在线简历",
    ["立即沟通"],
  ],
  [
    "zhaopin.com",
    "智联招聘",
    "cn-zhaopin",
    "点「投递」：发送你在智联招聘上的简历",
    ["投递", "立即投递", "投递简历", "申请职位"],
  ],
  [
    "51job.com",
    "前程无忧",
    "cn-51job",
    "点「申请职位」：发送你在前程无忧上的简历",
    ["申请职位", "立即申请", "投递简历"],
  ],
  [
    "liepin.com",
    "猎聘",
    "cn-liepin",
    "点「投递简历」：发送你在猎聘上的简历",
    ["投递简历", "立即投递"],
  ],
  [
    "lagou.com",
    "拉勾",
    "cn-lagou",
    "点「投个简历」：发送你在拉勾上的简历",
    ["投个简历", "投递简历"],
  ],
  [
    "shixiseng.com",
    "实习僧",
    "cn-shixiseng",
    "点「投个简历」：发送你在实习僧上的简历",
    ["投个简历", "投递简历"],
  ],
];
export function boardSite(value) {
  let host;
  try {
    host = new URL(value).hostname.toLowerCase().replace(/\.$/u, "");
  } catch {
    return null;
  }
  const found = BOARD_SITES.find(([domain]) => host === domain || host.endsWith(`.${domain}`));
  return found
    ? { name: found[1], sourceId: found[2], action: found[3], captions: [...found[4]] }
    : null;
}

// The board and its job page go with the result: with the person's approval the program can
// press the board's own send control there (src/desktop/board-click.js).
const onBoard = (board, url) => ({
  blocked: "on_board",
  reason: `Apply on ${board.name} itself / 需在${board.name}上投递`,
  board: { ...board, url },
});

// Resolvers return data only; the LinkedIn implementation owns its source-session lock.
export function createEntryResolver({ linkedin } = {}) {
  return async function resolve(application) {
    const url = applicationUrl(application.entryUrl);
    const host = new URL(url).hostname;
    // Decided by the address alone: once an application has moved on to the company's own
    // site, it is resolved there again, even though the job came from LinkedIn or a job board.
    if (/(^|\.)linkedin\.com$/iu.test(host)) {
      if (!linkedin)
        return {
          blocked: "needs_adapter",
          reason: "LinkedIn adapter unavailable / LinkedIn 入口不可用",
        };
      // LinkedIn's apply link can lead to a job board, where applying sends at once too.
      const found = await linkedin(application);
      const onward = found?.url ? boardSite(found.url) : null;
      return onward ? onBoard(onward, found.url) : found;
    }
    const board = boardSite(url);
    if (board) return onBoard(board, url);
    if (/(mycareersfuture|jobstreet|jobsdb)/iu.test(host))
      return {
        blocked: "needs_adapter",
        reason: "Source-specific sign-in and application flow / 此来源需要专用登录与申请适配",
      };
    return { url, kind: "direct" };
  };
}
