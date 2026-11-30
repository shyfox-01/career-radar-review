// This factory is also embedded verbatim into each page function. Keep it self-contained.
export function createPageLogic() {
  // Invisible characters (zero-width and joiner marks, soft hyphens, direction marks,
  // variation selectors, fillers) are never part of what a person reads.
  function cleanText(value) {
    return String(value ?? "")
      .replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu, "")
      .replace(/\s+/gu, " ")
      .trim();
  }
  function cleanQuestion(value) {
    return cleanText(value)
      .replace(/(?:\s*[*＊✱]|\s*[（(](?:required|必填)[)）])+$/giu, "")
      .trim();
  }
  // Words a form shows where a question should be: input hints, menu prompts, upload
  // buttons and bare option names. Such text is a question only when nothing better exists.
  function standInQuestion(value) {
    return /^(?:type (?:your )?(?:response|answer)|type here|your answer|enter (?:your )?answer|start typing|pick (?:a )?date|select(?: one| an option)?|please select|choose(?: one| an option| file)?|attach(?: (?:a )?file)?|upload(?: (?:a )?file)?|browse|yes|no|请选择|请输入|是|否)\s*(?:\.{1,3}|…)?$/iu.test(
      cleanQuestion(value),
    );
  }
  // Captions are compared folded: compatibility forms (full-width letters, ideographic
  // spaces) as plain ones, accents and other combining marks and invisible characters
  // dropped, every dash or hyphen as "-", the few traditional characters these words use as
  // simplified, no space between two Chinese characters, one space between words, lower case.
  const SIMPLIFIED = {
    鍵: "键",
    遞: "递",
    請: "请",
    應: "应",
    報: "报",
    徵: "征",
    簡: "简",
    歷: "历",
    馬: "马",
    極: "极",
    職: "职",
    該: "该",
  };
  function foldCaption(value) {
    return cleanText(
      String(value ?? "")
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
        .normalize("NFC"),
    )
      .replace(/[\p{Pd}\u2010-\u2015\u2212\ufe58\ufe63\uff0d]/gu, "-")
      .replace(/[鍵遞請應報徵簡歷馬極職該]/gu, (character) => SIMPLIFIED[character])
      .replace(/(\p{Script=Han})\s+(?=\p{Script=Han})/gu, "$1")
      .toLowerCase();
  }
  // Words that mark an entry sending a stored profile or resume at once, with no form to
  // check first. They count anywhere in a caption ("Apply now with 1-click", "一键投递简历"),
  // with up to three spaces or symbols between their words ("Easy • Apply", "One·Click").
  // 立即申请 and 我要申请 are the ordinary "Apply now" and stay ways in; 立即/马上/立刻/我要/
  // 即刻/现在 before 投递, 应聘, 报名 or 应征, and 快速/直接/极速/快捷/便捷 before any of
  // these, do not. Applying "with your profile / resume" sends what is stored, in any order.
  const SEP = "[^\\p{L}\\p{N}]{0,3}";
  const DIRECT_SEND = new RegExp(
    [
      `\\b(?:1|one|single)${SEP}(?:click|tap)\\b`,
      `\\b(?:easy|easily|quick|quickly|instant(?:ly)?|express|fast|rapid)${SEP}appl(?:y|ication)`,
      `\\bfast${SEP}track${SEP}appl(?:y|ication)`,
      "\\bapply (?:instantly|quickly|in seconds|in one click|with one click)\\b",
      "\\bappl(?:y|ication)\\b.*\\b(?:with|using|use|via)\\b.*\\b(?:profile|resume|cv)\\b",
      "\\b(?:with|using|use)\\b.*\\b(?:profile|resume|cv)\\b.*\\bappl(?:y|ication)\\b",
      "一键|秒投",
      "(?:快速|直接|极速|快捷|便捷|急速|闪电|火速)(?:申请|投递|应聘|报名|应征)",
      "(?:单击|一次点击|点击一次)(?:即可)?(?:申请|投递|应聘|报名|应征)",
      "(?:用|使用|以)(?:我的|已保存的|在线)?(?:简历|个人资料|档案)(?:直接|一键|快速)?(?:申请|投递|应聘|报名|应征)",
      "ワンクリック|かんたん応募|简単応募|원클릭|간편 ?지원|빠른 ?지원",
    ].join("|"),
    "u",
  );
  // Job boards: sites where a person keeps one profile and resume that the board sends for
  // them (BOSS直聘, 智联, 前程无忧, 猎聘, 拉勾, 实习僧, 牛客, LinkedIn, Indeed, JobStreet …).
  // A company's own careers site or application system is not one.
  const BOARDS = [
    "zhipin.com",
    "zhaopin.com",
    "51job.com",
    "liepin.com",
    "lagou.com",
    "shixiseng.com",
    "nowcoder.com",
    "yingjiesheng.com",
    "maimai.cn",
    "linkedin.com",
    "indeed.com",
    "jobstreet.com",
    "jobsdb.com",
    "glints.com",
    "mycareersfuture.gov.sg",
    // The other sources this program searches (a test keeps every source on this list).
    "internsg.com",
    "gradsingapore.com",
    "careers.gov.sg",
    "jobscentral.com.sg",
    "ctgoodjobs.hk",
    "cpjobs.com",
    "jobs.gov.hk",
    "jijis.org.hk",
    // Other common boards in mainland China and Hong Kong.
    "ncss.cn",
    "iguopin.com",
    "58.com",
    "ganji.com",
    "dajie.com",
    "highpin.cn",
    "kanzhun.com",
    "liepin.cn",
    "chinahr.com",
    "job5156.com",
    "yjbys.com",
    "jobui.com",
    "doumi.com",
    "recruit.com.hk",
    "jobmarket.com.hk",
    "cjol.com",
    "job1001.com",
    "haitou.cc",
    "wutongguo.com",
    "zhaopin.cn",
    "jobs.cn",
    "huibo.com",
    "baixing.com",
  ];
  // An unlisted board would count as a company site, where 投递 opens a form; the list errs
  // wide, since a board too many only stops more.
  function jobBoard(hostname) {
    const host = cleanText(hostname).toLowerCase().replace(/\.$/u, "");
    if (!host) return false;
    const under = (domain) => host === domain || host.endsWith(`.${domain}`);
    return (
      BOARDS.some(under) ||
      // Boards by country: sg.indeed.com, indeed.com.sg, efinancialcareers.sg, jobstreet.com.my.
      /(?:^|\.)(?:indeed|efinancialcareers|jobstreet|jobsdb|glints)\.(?:[a-z]{2,3}|com?\.[a-z]{2})$/u.test(
        host,
      )
    );
  }
  // A link to one's own applications (我的投递, 投递记录) or an "already applied" mark.
  function appliedList(value) {
    return /^(?:(?:查看)?我的投递(?:记录|进度|状态|历史|列表)?|(?:查看)?投递(?:记录|进度|状态|历史|列表)|已投递|投递成功|(?:取消|撤销|撤回)投递)(?:\s*[(（]?\d+[)）]?)?$/u.test(
      foldCaption(value),
    );
  }
  // On a job board, 投递, 投个简历, 立即报名 and the like send the resume kept there, and
  // 立即沟通 or 打招呼 starts a chat that sends it too. On a company's own site the same words
  // open its application form.
  const BOARD_SEND = new RegExp(
    [
      "投.{0,2}简历",
      "(?:立即|马上|立刻|我要|即刻|现在)去?(?:投递|应聘|报名|应征)",
      "^(?:立即|马上|立刻|继续|直接|去|和(?:ta|他|她|hr|boss|招聘者))?沟通(?:一下)?$",
      "聊一聊|^聊聊$|打个?招呼",
      // 前程无忧 and 智联 send the resume kept there with these too.
      "^(?:申请职位|立即申请|申请该职位|我要申请|立即应聘|应聘)$",
    ].join("|"),
    "u",
  );
  const OWN_SITE = /官网|官方网站|公司网站|企业网站/u;
  // board: whether the control is on a job board. Unknown (not given) counts as one.
  function directSendCaption(value, { board = true } = {}) {
    const text = foldCaption(value);
    if (DIRECT_SEND.test(text)) return true;
    if (!board) return false;
    // 去官网投递, 官网网申: a link to the company's own site, which the program follows or not.
    if (OWN_SITE.test(text)) return false;
    return BOARD_SEND.test(text) || (/投递/u.test(text) && !appliedList(text));
  }
  // A page that says its entry sends at once: only claims that mean nothing else, such as
  // one-click or 一键 applying, 秒投, "apply instantly", "Easy Apply" or a product name written
  // as one word (EasyApply, Quick-Apply). Job descriptions use 投递, 直接申请, 快速申请, "quick
  // application" or "easy application process" for an ordinary application; those are not.
  // One click or 一键 counts only a few words from applying: pages also share a job, sign
  // in or set up alerts that way ("Share this job in one click", 微信一键登录, 一键分享).
  const ONE_CLICK = "\\b(?:1|one|single)\\s*[-\\s]?\\s*(?:click|tap)\\b";
  const APPLYING = "\\bappl(?:y|ying|ied|ication|ications)\\b";
  // Up to three words between, within one sentence.
  const NEAR = "(?:[^a-z0-9.!?;。！？；]+[a-z0-9]+){0,3}?[^a-z0-9.!?;。！？；]+";
  const SEND_HINT = new RegExp(
    [
      `${APPLYING}${NEAR}${ONE_CLICK}`,
      `${ONE_CLICK}${NEAR}${APPLYING}`,
      "\\bapply\\s*[-\\s]?\\s*instantly\\b",
      "\\b(?:easy|quick|instant|express)-?(?:apply|application)\\b",
      "\\beasy apply\\b",
      "一键.{0,2}(?:申请|投递|应聘|简历|报名)",
      "秒投",
      "ワンクリック.{0,2}応募|원클릭 ?지원",
      "\\bimmediately submit",
      "直接提交",
    ].join("|"),
    "u",
  );
  function directSendHint(value) {
    return SEND_HINT.test(foldCaption(value));
  }
  // Words of a way into an application, or of one that sends at once.
  function applyLike(value) {
    return /\b(?:apply|application|interested|candidate)\b|申请|应聘|报名|求职|应征|投递|投.{0,2}简历|网申/u.test(
      foldCaption(value),
    );
  }
  // The last button of a form the person has filled: "Send", "Apply", "Submit my
  // application". Only with the form around it (dom-runtime: it sends a form holding the
  // fields being filled) does such a caption mean the final control; alone, "Apply" is a way in.
  function finalSendCaption(value) {
    return /^(?:send|send (?:my |the |your |this )?application|submit(?: (?:my|the|your|this))?(?: application| form)?|apply(?: now)?|finish(?: (?:and|&) submit)?|complete(?: (?:my |the |your )?application)?|发送|提交|提交申请|递交|申请|立即申请|完成)$/iu.test(
      foldCaption(value),
    );
  }
  // A control the program never presses on its own way to a form, on any site: one that sends
  // at once, a step, review or final button, or one that reads as sending, confirming,
  // withdrawing, deleting, paying or signing out.
  function neverPress(value, { board = true } = {}) {
    const text = foldCaption(value);
    return (
      directSendCaption(text, { board }) ||
      ["submit", "review", "next", "last_application", "linkedin", "direct"].includes(
        classifyButton(text, { board }),
      ) ||
      /\b(?:submit\w*|send\w*|confirm\w*|withdraw\w*|delete|remove|pay|purchase|buy|unsubscribe|sign ?out|log ?out)\b|^(?:ok|okay|yes|yes,? .*|好的?|是|确定.*|继续(?:投递|申请|应聘|报名).*)$|提交|发送|确认|递交|撤回|撤销|删除|支付|购买|退出|注销|取消(?:申请|投递|报名|应聘)/iu.test(
        text,
      )
    );
  }
  function classifyButton(value, { board = true } = {}) {
    const text = foldCaption(value);
    // Entries that send a stored profile at once, whatever else the caption says.
    if (directSendCaption(text, { board })) return "direct";
    if (/^(?:apply with linkedin|用领英申请|使用领英申请)$/iu.test(text)) return "linkedin";
    if (/^(?:autofill (?:with|from) resume|(?:使用|用)?简历自动(?:填写|填充))$/iu.test(text))
      return "resume";
    // Workday's "use my last application" copies old answers; it is never clicked.
    if (/^(?:use my last application|使用我的上一份申请|使用上一份申请)$/iu.test(text))
      return "last_application";
    if (/^(?:apply manually|手动申请|手动填写)$/iu.test(text)) return "manual";
    if (
      /^(?:review(?: application| and submit)?|审核|检查申请|预览申请|预览|核对并提交)$/iu.test(
        text,
      )
    )
      return "review";
    if (
      /^(?:submit(?: application| now)?|send application|提交(?:申请)?|确认提交|递交申请)$/iu.test(
        text,
      )
    )
      return "submit";
    if (
      /^(?:next(?: step)?|continue|save (?:and|&) continue|下一步|下一页|继续|保存并继续)$/iu.test(
        text,
      )
    )
      return "next";
    if (
      /^(?:apply(?: now)?|apply for this (?:job|position|role)|start (?:an? |your |my )?application|申请|立即申请|申请职位|我要申请|申请该职位)$/iu.test(
        text,
      ) ||
      // A company's own site (on a job board these send at once, above).
      (!board &&
        /^(?:(?:立即|马上|我要)?(?:投递|应聘|报名|网申)(?:简历|该职位|职位|岗位|该岗位)?|投个简历)$/u.test(
          text,
        ))
    )
      return "apply";
    // A control that adds one more block to a repeating section (another job, school,
    // language): "Add", "Add another", "+ Add Work Experience", "+ 添加教育经历". Not one that
    // attaches a file or adds to a basket.
    if (
      text.length <= 60 &&
      /^(?:\+\s*)?(?:add\b|添加|新增|增加)/iu.test(text) &&
      !/\b(?:files?|attachments?|documents?|photos?|images?|resumes?|cv|cover letter|to (?:cart|basket|bag|favou?rites|calendar|wishlist))\b|附件|文件|简历|照片|购物车|收藏/iu.test(
        text,
      )
    )
      return "add";
    return null;
  }
  // A cookie notice's own choices. Only "decline" is ever clicked by the program: reject,
  // decline, necessary/essential only. Accepting all and opening preferences stay the person's.
  function classifyCookieChoice(value) {
    const text = cleanText(value)
      .toLowerCase()
      .replace(/[.!。！]+$/u, "");
    if (!text || text.length > 60) return null;
    const cookies = "(?:(?:all |non-essential |optional |additional )?cookies?)";
    if (
      new RegExp(
        `^(?:reject|decline|deny|refuse|disagree)(?: all| non-essential| optional| additional)?(?: ${cookies})?$`,
        "u",
      ).test(text) ||
      new RegExp(
        `^(?:(?:accept|allow|use|continue with) )?(?:only )?(?:the )?(?:strictly )?(?:necessary|essential|required)(?: ${cookies})?(?: only)?$`,
        "u",
      ).test(text) ||
      /^(?:continue|proceed) without accepting$/u.test(text) ||
      /^(?:全部|所有)?拒绝(?:全部|所有)?(?:非必要)?(?:的)?(?:cookie|cookies|小型文本文件)?$/u.test(
        text.replace(/\s+/gu, ""),
      ) ||
      /^(?:仅|只|只能|仅限)(?:接受|允许|使用)?(?:严格)?必要(?:的)?(?:cookie|cookies)?$/u.test(
        text.replace(/\s+/gu, ""),
      ) ||
      /^(?:接受|允许|使用)?(?:仅|只)(?:限)?(?:严格)?必要(?:的)?(?:cookie|cookies)?$/u.test(
        text.replace(/\s+/gu, ""),
      )
    )
      // "Accept necessary cookies only" says "accept" but chooses the minimum.
      return /\ball\b|全部|所有/u.test(text) && !/^(?:reject|decline|deny|refuse)|拒绝/u.test(text)
        ? "accept"
        : "decline";
    if (
      new RegExp(
        `^(?:(?:i )?accept|allow|agree|ok|got it|i agree|i understand|understood)(?: all)?(?: ${cookies})?(?: and (?:continue|close))?$`,
        "u",
      ).test(text) ||
      new RegExp(`^(?:accept|allow)(?: all)? ${cookies}$`, "u").test(text) ||
      /^(?:全部|所有)?(?:接受|同意|允许)(?:全部|所有)?(?:的)?(?:cookie|cookies)?$/u.test(
        text.replace(/\s+/gu, ""),
      )
    )
      return "accept";
    if (
      /^(?:cookie|cookies) (?:settings|preferences|policy)$|^(?:manage|customi[sz]e|change) (?:(?:my |cookie |cookies )?(?:settings|preferences|choices)|cookies)$|^(?:settings|preferences|more options|your privacy choices)$/u.test(
        text,
      ) ||
      /^(?:cookie)?(?:设置|偏好|首选项|管理cookie|cookie设置|cookie偏好)$/u.test(
        text.replace(/\s+/gu, ""),
      )
    )
      return "settings";
    return null;
  }
  // Workday names its step buttons by id; a caption the program cannot read is still "next",
  // except on the last step (Review), where the same id sends the application.
  const WORKDAY_NEXT_IDS = ["bottom-navigation-next-button", "pageFooterNextButton"];
  function identifyPlatform(hostname) {
    const host = cleanText(hostname).toLowerCase().replace(/\.$/u, "");
    const matches = (domain) => host === domain || host.endsWith(`.${domain}`);
    const domains = {
      greenhouse: ["greenhouse.io"],
      lever: ["lever.co"],
      workday: ["myworkdayjobs.com", "myworkdaysite.com"],
      oracle: ["oraclecloud.com"],
      successfactors: [
        "successfactors.com",
        "successfactors.eu",
        "successfactors.com.cn",
        "successfactors.asia",
      ],
      taleo: ["taleo.net"],
      linkedin: ["linkedin.com"],
      ashby: ["ashbyhq.com"],
    };
    const platform = Object.keys(domains).find((name) => domains[name].some(matches)) ?? "generic";
    return {
      platform,
      supported: ["generic", "greenhouse", "lever", "workday", "ashby"].includes(platform),
    };
  }
  function platformFields(platform) {
    if (platform === "greenhouse")
      return {
        containers: ".application--field,.input-wrapper,.select__container,.field,fieldset",
        files: { resume: "Resume/CV", cover_letter: "Cover Letter" },
        voluntary: "#eeoc_fields,#eeoc,.eeo,.eeoc,.demographic_question",
      };
    if (platform === "lever")
      return {
        containers: ".application-question,.application-field,fieldset",
        files: { resume: "Resume" },
        voluntary: ".eeo,.eeoc",
      };
    if (platform === "ashby")
      return {
        // Each question sits in its own [data-field-path] block under a title label.
        containers: "[data-field-path],.ashby-application-form-field-entry,fieldset",
        files: {},
        voluntary: ".eeo,.eeoc",
      };
    if (platform === "workday")
      return {
        platform,
        containers:
          "[data-automation-id^='formField'],[data-automation-id='fieldSet'],[data-automation-id='question'],fieldset",
        files: {},
        voluntary: "[data-automation-id*='oluntary'],[data-automation-id*='elfIdentif'],.eeo,.eeoc",
        // The site's header, footer and job search are not part of the application.
        exclude: "header,footer,[role='search'],[data-automation-id='utilityMenuButton']",
        sections:
          "[data-automation-id^='workExperience-'],[data-automation-id^='education-'],[role='group'][aria-labelledby]",
      };
    return { containers: ".field,.form-group,fieldset", files: {}, voluntary: ".eeo,.eeoc" };
  }
  // Workday shows every step name in its progress bar; only the active step counts.
  function workdayStepKind(step) {
    const value = cleanText(step);
    if (/^(?:review|审核|检查|复核|审阅)$/iu.test(value)) return "review";
    if (
      // Tenants also name it "Voluntary Self-Identification" or "Self-Identification of Disability".
      /^(?:voluntary(?: disclosures?| self[- ]?identif(?:y|ication)\b.*)?|self[- ]?identif(?:y|ication)\b.*|自愿(?:披露|信息)|自我(?:认定|识别|声明).*)$/iu.test(
        value,
      )
    )
      return "voluntary";
    return "form";
  }
  function buildLocator({
    id = "",
    idUnique = false,
    name = "",
    nameUnique = false,
    question = "",
    path = "",
    type = "",
    scope = [],
    context = "",
    sectionType = null,
    repeatIndex = null,
  } = {}) {
    const target =
      id && idUnique
        ? { by: "id", value: id }
        : name && nameUnique
          ? { by: "name", value: name }
          : question
            ? { by: "label", value: cleanQuestion(question), path }
            : { by: "path", value: path };
    return {
      version: 1,
      scope,
      framePath: scope.filter((part) => part.kind === "frame"),
      target,
      question: cleanQuestion(question),
      type,
      context,
      sectionType,
      repeatIndex,
    };
  }
  return {
    cleanText,
    cleanQuestion,
    standInQuestion,
    foldCaption,
    directSendCaption,
    directSendHint,
    applyLike,
    finalSendCaption,
    classifyButton,
    neverPress,
    classifyCookieChoice,
    WORKDAY_NEXT_IDS,
    identifyPlatform,
    jobBoard,
    appliedList,
    ownSiteCaption: (value) => OWN_SITE.test(foldCaption(value)),
    platformFields,
    workdayStepKind,
    buildLocator,
  };
}

export const {
  cleanText,
  cleanQuestion,
  standInQuestion,
  foldCaption,
  directSendCaption,
  directSendHint,
  applyLike,
  finalSendCaption,
  classifyButton,
  neverPress,
  classifyCookieChoice,
  WORKDAY_NEXT_IDS,
  identifyPlatform,
  jobBoard,
  appliedList,
  ownSiteCaption,
  platformFields,
  workdayStepKind,
  buildLocator,
} = createPageLogic();
