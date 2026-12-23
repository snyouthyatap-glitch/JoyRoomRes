const test = require("node:test");
const assert = require("node:assert/strict");
const { parseUseDateTime, extractProductName, toUploadItem, phoneTail } = require("../automation/naver-parse");

test("이용일시: 24시간제 목록 형태", () => {
  assert.deepEqual(parseUseDateTime("26.11.18.수 13:00~16:00"), { date: "2026-11-18", start: "13:00", end: "16:00" });
});

test("이용일시: 오전·오후 형태, 끝 시각은 시작의 오후를 따른다", () => {
  assert.deepEqual(parseUseDateTime("26. 8. 14.(금) 오후 6:00~9:00"), { date: "2026-08-14", start: "18:00", end: "21:00" });
  assert.deepEqual(parseUseDateTime("2026. 12. 10.(목) 오전 11:30~오후 1:00"), { date: "2026-12-10", start: "11:30", end: "13:00" });
  assert.deepEqual(parseUseDateTime("26. 12. 10.(목) 오전 11:00~1:00"), { date: "2026-12-10", start: "11:00", end: "13:00" });
  assert.deepEqual(parseUseDateTime("26. 12. 10.(목) 오후 12:00~2:00"), { date: "2026-12-10", start: "12:00", end: "14:00" });
});

test("이용일시: 날짜가 없으면 오늘 날짜를 쓰고, 시간이 없으면 null", () => {
  assert.deepEqual(parseUseDateTime("오후 2:00~4:00", "2026-12-10"), { date: "2026-12-10", start: "14:00", end: "16:00" });
  assert.equal(parseUseDateTime("26.11.18.수", "2026-12-10"), null);
});

test("상품명: 잘린 이름에서도 방 부분을 뽑는다", () => {
  assert.equal(extractProductName("확정 박*예 ***-****-1234 [동아리실] 3층 Moi2(소속 동아리 전용) 26.12.10.목 13:00~15:00"), "[동아리실] 3층 Moi2");
  assert.equal(extractProductName("확정 김*늘 [동아리실] 3층 Moi 1 26.12.10.목"), "[동아리실] 3층 Moi 1");
  assert.equal(extractProductName("확정 김*늘 AI 커리어존 (청취Room1)"), "");
});

test("업로드 항목: 대리예약은 방문자 이름과 아래쪽 연락처 끝자리를 쓴다", () => {
  const item = toUploadItem(
    {
      reservationNo: "123456789",
      status: "확정",
      bookerText: "김*약 [대리예약] 방문자: 이*문",
      phones: ["***-****-1111", "***-****-2222"],
      rawText: "확정 김*약 [대리예약] 방문자: 이*문 ***-****-1111 ***-****-2222 123456789 26.12.10.목 13:00~15:00 [동아리실] 3층 Joy3",
      detailUrl: "https://partner.booking.naver.com/x/bookings/123456789",
    },
    "2026-12-10"
  );
  assert.equal(item.booker, "이*문");
  assert.equal(item.phoneTail, "2222");
  assert.equal(item.productName, "[동아리실] 3층 Joy3");
  assert.deepEqual([item.date, item.start, item.end], ["2026-12-10", "13:00", "15:00"]);
});

test("업로드 항목: 동아리실이 아닌 상품은 버린다", () => {
  const item = toUploadItem({ reservationNo: "1", status: "확정", rawText: "확정 김*늘 AI 커리어존 (청취Room1) 26.12.10.목 13:00~15:00" }, "2026-12-10");
  assert.equal(item, null);
});

test("연락처 끝자리", () => {
  assert.equal(phoneTail("***-****-5678"), "5678");
  assert.equal(phoneTail(""), "");
});

test("상세 화면: 이용 목적·동아리명·소속 여부를 읽는다", () => {
  const { parseDetail } = require("../automation/naver-club-sync");
  const parsed = parseDetail([
    { label: "예약자", value: "김*음" },
    { label: "상품", value: "[동아리실] 3층 Moi2(소속 동아리)" },
    { label: "이용 인원(명)", value: "11명" },
    { label: "야탑유스센터 동아리 소속 여부", value: "해당(소속 동아리)" },
    { label: "동아리명(소속 동아리일 경우에만 작성)", value: "스펙트럼" },
    { label: "이용 목적", value: "공연 전 합주" },
  ]);
  assert.deepEqual(
    [parsed.detailPurpose, parsed.detailClubName, parsed.detailClubMember, parsed.detailHeadcount],
    ["공연 전 합주", "스펙트럼", "해당(소속 동아리)", 11]
  );
  const item = toUploadItem(
    { reservationNo: "1", status: "확정", rawText: "확정 김*음 1 26.12.18.금 16:30~20:30 [동아리실] 3층 Moi2", ...parsed },
    "2026-12-18"
  );
  assert.deepEqual([item.clubName, item.clubMember, item.purpose], ["스펙트럼", "해당(소속 동아리)", "공연 전 합주"]);
});

test("서버 요청 시각(서울)을 읽는다", () => {
  const { parseSeoulTime } = require("../automation/naver-club-sync");
  assert.equal(new Date(parseSeoulTime("2026-12-18 14:05:09")).toISOString(), "2026-12-18T05:05:09.000Z");
  assert.equal(parseSeoulTime(""), 0);
});

test("요청 확인: 운영 시간에는 10초마다 다시 보고, 밤이거나 실패하면 한 번만 본다", async () => {
  const { waitForDue } = require("../automation/naver-club-sync");
  const run = async (startAt, results) => {
    let time = Date.parse(startAt);
    let calls = 0;
    const result = await waitForDue(async () => results[Math.min(calls++, results.length - 1)], {
      now: () => time,
      sleep: async (ms) => { time += ms; },
    });
    return [result.due, calls];
  };
  const day = "2026-12-18T14:00:00+09:00";
  assert.deepEqual(await run(day, [{ due: false }, { due: false }, { due: true }]), [true, 3]);
  assert.deepEqual(await run(day, [{ due: false }]), [false, 6]);
  assert.deepEqual(await run(day, [{ due: false, failed: true }]), [false, 1]);
  assert.deepEqual(await run("2026-12-18T23:30:00+09:00", [{ due: false }]), [false, 1]);
});
