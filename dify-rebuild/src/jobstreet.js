const origin = "https://sg.jobstreet.com";

export function searchUrl(role) {
  const words = role.trim().normalize("NFKC").split(/\s+/u);
  if (
    !role.trim() ||
    role.length > 80 ||
    words.some((word) => !/^[\p{L}\p{N}+#.&-]+$/u.test(word))
  ) {
    throw new Error("岗位名称应为 1–80 个字，使用文字、数字或常见岗位符号。");
  }
  return new URL(
    `/${words.map((word) => encodeURIComponent(word.toLowerCase())).join("-")}-jobs`,
    origin,
  ).href;
}

export function canBrowse(value) {
  try {
    const url = new URL(value);
    return url.origin === origin && !url.username && !url.password;
  } catch {
    return false;
  }
}

// This function runs against the rendered page, in the source window.
export function readPage() {
  const text = (root, selector) => root.querySelector(selector)?.textContent?.trim() ?? "";
  const roots = [
    ...document.querySelectorAll(
      'article[data-card-type="JobCard"], article[data-testid="job-card"]',
    ),
  ];
  const cards = roots.map((root) => {
    const link = root.querySelector('a[data-automation="jobTitle"], a[href*="/job/"]');
    return {
      title:
        text(root, "h3") ||
        link?.textContent?.trim() ||
        link?.getAttribute("aria-label")?.trim() ||
        "",
      url: link?.href ?? "",
      company: text(root, '[data-automation="jobCompany"], [data-automation="jobAdvertiser"]'),
      description: text(root, '[data-automation="jobShortDescription"]'),
      location: text(root, '[data-automation="jobLocation"]'),
      salary: text(root, '[data-automation="jobSalary"]'),
      employment: text(root, '[data-automation="jobWorkType"]'),
    };
  });
  const next = document.querySelector(
    'a[data-automation="page-next"], a[rel="next"], a[aria-label="Next"]',
  );
  const count = [
    ...document.querySelectorAll(
      'h1, [data-automation="totalJobsCount"], [data-automation="totalJobsMessage"]',
    ),
  ]
    .map((element) =>
      element.textContent.match(/^\s*([\d,]+)\s+.{0,90}?\bjobs?\b|^\s*([\d,]+)\s+jobs?\b/iu),
    )
    .find(Boolean);
  const total = count ? Number((count[1] ?? count[2]).replaceAll(",", "")) : null;
  return {
    url: location.href,
    pageTitle: document.title,
    articleCount: document.querySelectorAll("article").length,
    titleLinkCount: document.querySelectorAll('a[data-automation="jobTitle"]').length,
    cards,
    slots: roots.length,
    total,
    next: next?.getAttribute("aria-disabled") === "true" ? "" : (next?.href ?? ""),
    empty: Boolean(document.querySelector('[data-automation="searchZeroResults"]')) || total === 0,
    blocked:
      /access denied|just a moment|verify (you are|that you are) human|attention required/iu.test(
        document.title,
      ) || Boolean(document.querySelector('iframe[title*="challenge" i]')),
    auth: /\/sign[- ]?in|\/login/iu.test(location.pathname),
  };
}

function cardsFrom(page) {
  return page.cards.flatMap((card) => {
    if (!card.title || !card.company || !canBrowse(card.url)) return [];
    const url = new URL(card.url);
    const match = /^\/job\/(\d+)\/?$/u.exec(url.pathname);
    if (!match) return [];
    return [
      {
        ...card,
        url: `${origin}/job/${match[1]}`,
        id: `sg-jobstreet-${match[1]}`,
        source: "JobStreet Singapore",
        location: card.location ?? "",
      },
    ];
  });
}

export function classifyPage(page, expected, previousSlots) {
  if (page.auth) return { status: "login_required" };
  if (page.blocked) return { status: "verification_required" };
  if (!canBrowse(page.url)) return { status: "unreadable" };
  const current = new URL(page.url);
  const target = new URL(expected);
  if (
    current.pathname !== target.pathname ||
    (current.searchParams.get("page") ?? "1") !== (target.searchParams.get("page") ?? "1")
  ) {
    return { status: "unreadable" };
  }
  if (!page.slots && page.empty) return { status: "complete", cards: [], slots: 0, next: null };
  const cards = cardsFrom(page);
  if (!cards.length) return { status: "unreadable" };
  if (canBrowse(page.next)) {
    const next = new URL(page.next);
    const nextNumber = Number(next.searchParams.get("page"));
    const thisNumber = Number(current.searchParams.get("page") ?? 1);
    if (
      next.pathname === current.pathname &&
      Number.isSafeInteger(nextNumber) &&
      nextNumber === thisNumber + 1
    ) {
      return { status: "more", cards, slots: page.slots, next: next.href };
    }
  }
  if (page.total > 0 && previousSlots + page.slots >= page.total) {
    return { status: "complete", cards, slots: page.slots, next: null };
  }
  return { status: "end_unconfirmed", cards, slots: page.slots, next: expected };
}
