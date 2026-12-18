// 네이버 예약 목록·상세에서 읽은 글자를 서버로 보낼 모양으로 바꾸는 규칙(브라우저 없이 테스트한다).
const { resolveNaverBooker, extractUseDateTime, findPhones } = require("./naver-booker");

// 동아리실 상품만 고르는 기준. 상품명이 길어 화면에서 잘려도 이 말이 들어 있으면 고른다.
const DEFAULT_PRODUCT_KEYWORD = "[동아리실]";

function seoulDate(offsetDays = 0, now = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(
    new Date(now + offsetDays * 86400000)
  );
}

function pad2(value) {
  return String(value).padStart(2, "0");
}

function to24Hour(period, hour) {
  let h = Number(hour);
  if (period === "오후" && h < 12) h += 12;
  if (period === "오전" && h === 12) h = 0;
  return h;
}

// 네이버 이용일시 글자 → { date, start, end }
//   "26.11.18.수 13:00~16:00", "26. 8. 14.(금) 오후 6:00~9:00", "2026. 12. 10.(목) 오전 11:30~오후 1:00"
// 날짜가 없으면(오늘이용 목록) fallbackDate를 쓴다.
function parseUseDateTime(text, fallbackDate = "") {
  const source = String(text || "").replace(/\s+/g, " ");
  const dateMatch = source.match(/(\d{2,4})\.\s*(\d{1,2})\.\s*(\d{1,2})\./);
  let date = fallbackDate;
  if (dateMatch) {
    const year = dateMatch[1].length === 2 ? 2000 + Number(dateMatch[1]) : Number(dateMatch[1]);
    date = `${year}-${pad2(dateMatch[2])}-${pad2(dateMatch[3])}`;
  }
  const timeMatch = source.match(
    /(?:(오전|오후)\s*)?(\d{1,2}):(\d{2})\s*~\s*(?:(오전|오후)\s*)?(\d{1,2}):(\d{2})/
  );
  if (!date || !timeMatch) return null;
  const [, startPeriod, sh, sm, endPeriodRaw, eh, em] = timeMatch;
  const startHour = to24Hour(startPeriod, sh);
  let endHour = to24Hour(endPeriodRaw || startPeriod, eh);
  const startMin = startHour * 60 + Number(sm);
  let endMin = endHour * 60 + Number(em);
  // "오전 11:00~1:00"처럼 끝 시각에 오전·오후가 없고 시작보다 이르면 오후로 본다.
  if (endMin <= startMin && !endPeriodRaw && endHour < 12) {
    endHour += 12;
    endMin = endHour * 60 + Number(em);
  }
  if (endMin === 0) endMin = 24 * 60;
  return {
    date,
    start: `${pad2(startHour)}:${sm}`,
    end: endMin >= 24 * 60 ? "24:00" : `${pad2(Math.floor(endMin / 60))}:${pad2(endMin % 60)}`,
  };
}

// 목록 행 글자에서 상품(방) 부분만 뽑는다. 예) "[동아리실] 3층 Moi2", "[동아리실] 3층 Joy 1"
function extractProductName(text, keyword = DEFAULT_PRODUCT_KEYWORD) {
  const source = String(text || "").replace(/\s+/g, " ");
  const at = source.indexOf(keyword);
  if (at === -1) return "";
  const rest = source.slice(at);
  const room = rest.match(/^.{0,30}?(?:moi|joy)\s*\d/i);
  return room ? room[0].trim() : rest.slice(0, 40).trim();
}

function normalizeStatus(value) {
  const status = String(value || "").replace(/\s+/g, "");
  for (const word of ["신청", "확정", "취소", "완료", "노쇼"]) {
    if (status.includes(word)) return word;
  }
  return status;
}

function phoneTail(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  return digits.length >= 4 ? digits.slice(-4) : "";
}

// 목록 행(+ 상세 결과) → 서버로 보낼 한 건. 읽을 수 없는 행은 null.
function toUploadItem(row, today, keyword = DEFAULT_PRODUCT_KEYWORD) {
  const booker = resolveNaverBooker(row.bookerText, row.phones);
  const productName = row.detailProductName || extractProductName(row.rawText, keyword);
  if (!productName || !productName.includes(keyword)) return null;
  const useText =
    row.detailUseDateTime || row.useDateTime || extractUseDateTime(row.rawText, row.reservationNo);
  const when = parseUseDateTime(useText, today);
  if (!when) return null;
  return {
    naverNo: String(row.reservationNo || ""),
    status: normalizeStatus(row.status),
    productName,
    date: when.date,
    start: when.start,
    end: when.end,
    booker: row.detailBookerName || booker.bookerName || "",
    phoneTail: phoneTail(row.detailPhone || booker.phone || findPhones(row.rawText)[0]),
    headcount: row.detailHeadcount || null,
    purpose: row.detailPurpose || "",
    clubName: row.detailClubName || "",
    clubMember: row.detailClubMember || "",
    detailUrl: row.detailUrl || "",
  };
}

module.exports = {
  DEFAULT_PRODUCT_KEYWORD,
  seoulDate,
  parseUseDateTime,
  extractProductName,
  normalizeStatus,
  phoneTail,
  toUploadItem,
};
