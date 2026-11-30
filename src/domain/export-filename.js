import { localCalendarDate } from "./job-timing.js";

function timestamp(now) {
  const date = new Date(now);
  return `${localCalendarDate(date)} ${[date.getHours(), date.getMinutes()].map((n) => String(n).padStart(2, "0")).join("")}`;
}

export function exportFilename(extension, now = new Date()) {
  if (!["xlsx", "csv"].includes(extension)) throw new TypeError("Unsupported export format");
  return `Career Radar 职位 ${timestamp(now)}.${extension}`;
}

export function exportDisposition(extension, now = new Date()) {
  const filename = exportFilename(extension, now);
  const fallback = `career-radar-jobs-${timestamp(now).replace(" ", "-")}.${extension}`;
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}
