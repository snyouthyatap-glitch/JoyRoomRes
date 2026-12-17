const test = require("node:test");
const assert = require("node:assert/strict");
const { createVirtualAppsScript } = require("../dev/virtual-apps-script");

const TODAY = "2026-12-10";

function setup(now = `${TODAY}T10:05:00+09:00`) {
  const app = createVirtualAppsScript();
  app.clock.set(now);
  app.properties.KIOSK_TOKEN = "kiosk";
  app.properties.SYNC_KEY = "sync";
  app.properties.NAVER_NO_SHOW = "켜짐";
  app.context.ensureSheets_();
  return app;
}

function naver(no, room, start, end, extra = {}) {
  return {
    naverNo: no,
    status: "확정",
    productName: `[동아리실] 3층 ${room}`,
    date: TODAY,
    start,
    end,
    booker: "김*늘",
    phoneTail: "1234",
    headcount: 3,
    detailUrl: `https://partner.booking.naver.com/bizes/1/booking-list-view/bookings/${no}`,
    ...extra,
  };
}

function post(app, body) {
  const output = app.context.doPost({ postData: { contents: JSON.stringify({ key: "sync", ...body }) } });
  return JSON.parse(output.getContent());
}

// 현장 화면처럼 POST로 보낸다(GitHub Pages index.html과 같은 모양).
function kiosk(app, action, payload, kioskToken = "kiosk") {
  const output = app.context.doPost({ postData: { contents: JSON.stringify({ kioskToken, action, payload }) } });
  return JSON.parse(output.getContent());
}
const people = (n) => Array.from({ length: n }, (_, i) => ({ name: `사람${i + 1}`, gender: i % 2 ? "여" : "남", age: 21 + i * 10 }));
const plain = (value) => JSON.parse(JSON.stringify(value));
const reservations = (app) => plain(app.context.readTable_("예약", app.constants.COLUMNS.reservations).rows);

test("동기화: 오늘 이후 확정 예약만 새로 넣고, 방을 상품명으로 찾는다", () => {
  const app = setup();
  const result = post(app, {
    action: "syncNaver",
    reservations: [
      naver("1001", "Moi 1", "13:00", "15:00"),
      naver("1002", "Moi2(소속 동아리", "15:00", "17:00"),
      naver("1003", "Joy 3", "18:00", "20:00", { status: "신청" }),
      naver("1004", "Joy1", "10:00", "12:00", { date: "2026-12-08" }),
      naver("1005", "커리어존", "10:00", "12:00"),
    ],
  });
  assert.equal(result.ok, true);
  assert.equal(result.created, 2);
  assert.equal(result.skipped.length, 1);
  assert.deepEqual(reservations(app).map((r) => [r.naverNo, r.room, r.status]), [
    ["1001", "moi1", "확정"],
    ["1002", "moi2", "확정"],
  ]);
});

test("동기화: 키가 틀리면 거절한다", () => {
  const app = setup();
  const output = app.context.doPost({ postData: { contents: JSON.stringify({ key: "wrong", action: "syncNaver" }) } });
  assert.equal(JSON.parse(output.getContent()).ok, false);
});

test("현장 화면: 오늘 예약을 가린 이름으로 보여 주고 연락처는 보내지 않는다", () => {
  const app = setup();
  post(app, { action: "syncNaver", reservations: [naver("1001", "Moi 1", "13:00", "15:00", { booker: "김하늘" })] });
  const today = kiosk(app, "today");
  assert.equal(today.ok, true);
  assert.equal(today.date, TODAY);
  assert.equal(today.nowMinutes, 10 * 60 + 5);
  assert.equal(today.config.rooms.length, 5);
  assert.equal(today.reservations[0].booker, "김*늘");
  assert.equal("phoneTail" in today.reservations[0], false);
  assert.match(kiosk(app, "today", {}, "wrong").error, /현장 화면 주소/);
  assert.match(kiosk(app, "today", {}, "sync").error, /현장 화면 주소/);
});

test("출석: 동의와 인원 정보를 확인하고, 출석자 명단을 남긴다", () => {
  const app = setup();
  post(app, { action: "syncNaver", reservations: [naver("1001", "Moi 1", "13:00", "15:00")] });
  const id = reservations(app)[0].id;

  assert.match(kiosk(app, "checkIn", { reservationId: id, attendees: people(2) }).error, /동의/);
  assert.match(kiosk(app, "checkIn", { reservationId: id, consent: true, attendees: [{ name: "가", gender: "남", age: "" }] }).error, /나이/);
  assert.match(kiosk(app, "checkIn", { reservationId: id, consent: true, attendees: people(11) }).error, /최대 10명/);

  const ok = kiosk(app, "checkIn", { reservationId: id, consent: true, attendees: people(2) });
  assert.equal(ok.ok, true);
  assert.equal(ok.attendeeCount, 2);
  const row = reservations(app)[0];
  assert.equal(row.status, "출석");
  assert.equal(row.attendeeCount, "2");
  const attendees = plain(app.context.readTable_("출석자", app.constants.COLUMNS.attendees).rows);
  assert.deepEqual(attendees.map((p) => [p.name, p.gender, p.ageGroup]), [["사람1", "남", "20~29세"], ["사람2", "여", "30~39세"]]);

  assert.match(kiosk(app, "checkIn", { reservationId: id, consent: true, attendees: people(1) }).error, /이미 출석/);
});

test("바로 예약: 겹치는 시간·지난 시간은 막고, 예약과 출석을 함께 남긴다", () => {
  const app = setup();
  post(app, { action: "syncNaver", reservations: [naver("1001", "Moi 1", "13:00", "15:00")] });
  const base = { room: "moi1", consent: true, attendees: people(3) };

  assert.match(kiosk(app, "walkIn", { ...base, start: "14:00", end: "16:00" }).error, /이미 예약/);
  assert.match(kiosk(app, "walkIn", { ...base, start: "09:00", end: "10:00" }).error, /지난 시간/);
  assert.match(kiosk(app, "walkIn", { ...base, start: "21:00", end: "22:30" }).error, /운영 시간/);
  assert.match(kiosk(app, "walkIn", { ...base, start: "10:15", end: "11:00" }).error, /시간을 다시/);

  // 10:05에 10:00 칸(아직 안 끝남)은 예약할 수 있다.
  const ok = kiosk(app, "walkIn", { ...base, start: "10:00", end: "12:00" });
  assert.equal(ok.ok, true);
  const walkIn = reservations(app).find((r) => r.source === "현장");
  assert.deepEqual([walkIn.room, walkIn.start, walkIn.end, walkIn.status, walkIn.booker], ["moi1", "10:00", "12:00", "출석", "사람1"]);
  assert.match(kiosk(app, "walkIn", { ...base, start: "11:30", end: "12:30" }).error, /이미 예약/);
  assert.equal(kiosk(app, "walkIn", { ...base, room: "joy1", start: "11:30", end: "12:30" }).ok, true);
});

test("네이버 취소: 출석 전 예약은 취소로 바뀌고 현장 화면에서 빠진다", () => {
  const app = setup();
  post(app, { action: "syncNaver", reservations: [naver("1001", "Moi 1", "13:00", "15:00")] });
  const result = post(app, { action: "syncNaver", reservations: [naver("1001", "Moi 1", "13:00", "15:00", { status: "취소" })] });
  assert.equal(result.cancelled, 1);
  assert.equal(reservations(app)[0].status, "취소");
  assert.equal(kiosk(app, "today").reservations.length, 0);
});

test("네이버 시간 변경: 출석 전이면 시트도 바뀐다", () => {
  const app = setup();
  post(app, { action: "syncNaver", reservations: [naver("1001", "Moi 1", "13:00", "15:00")] });
  const result = post(app, { action: "syncNaver", reservations: [naver("1001", "Joy 2", "16:00", "18:00")] });
  assert.equal(result.updated, 1);
  const row = reservations(app)[0];
  assert.deepEqual([row.room, row.start, row.end], ["joy2", "16:00", "18:00"]);
});

test("노쇼: 다음 날 출석이 없으면 노쇼가 되고, 네이버 노쇼 대기 목록에 오른다", () => {
  const app = setup();
  post(app, {
    action: "syncNaver",
    reservations: [naver("1001", "Moi 1", "13:00", "15:00"), naver("1002", "Joy 1", "15:00", "17:00")],
  });
  kiosk(app, "checkIn", { reservationId: "N1002", consent: true, attendees: people(1) });
  kiosk(app, "walkIn", { room: "joy3", start: "11:00", end: "12:00", consent: true, attendees: people(1) });

  app.clock.set("2026-12-11T08:00:00+09:00");
  const result = post(app, { action: "syncNaver", reservations: [] });
  assert.equal(result.noShows, 1);
  assert.deepEqual(result.noShowQueue.map((q) => q.naverNo), ["1001"]);
  const rows = reservations(app);
  assert.equal(rows.find((r) => r.naverNo === "1001").status, "노쇼");
  assert.equal(rows.find((r) => r.naverNo === "1002").status, "출석");
  assert.equal(rows.find((r) => r.source === "현장").naverNoShow, "");

  const applied = post(app, { action: "naverNoShowResult", results: [{ id: "N1001", ok: true }] });
  assert.equal(applied.done, 1);
  assert.equal(reservations(app).find((r) => r.naverNo === "1001").naverNoShow, "완료");
  assert.equal(post(app, { action: "syncNaver", reservations: [] }).noShowQueue.length, 0);
});

test("노쇼: 네이버 처리에 세 번 실패하면 '실패'로 두고 더 시도하지 않는다", () => {
  const app = setup();
  post(app, { action: "syncNaver", reservations: [naver("1001", "Moi 1", "13:00", "15:00")] });
  app.clock.set("2026-12-11T08:00:00+09:00");
  for (let i = 0; i < 3; i += 1) {
    assert.equal(post(app, { action: "syncNaver", reservations: [] }).noShowQueue.length, 1);
    post(app, { action: "naverNoShowResult", results: [{ id: "N1001", ok: false, note: "버튼 없음" }] });
  }
  const row = reservations(app)[0];
  assert.equal(row.naverNoShow, "실패");
  assert.match(row.naverNoShowNote, /직접 처리/);
  assert.equal(post(app, { action: "syncNaver", reservations: [] }).noShowQueue.length, 0);
});

test("노쇼: 운영 종료(22시)가 되면 그날 출석 없는 예약이 노쇼가 되고, 그 전에는 출석할 수 있다", () => {
  const app = setup(`${TODAY}T21:50:00+09:00`);
  post(app, {
    action: "syncNaver",
    reservations: [naver("1001", "Moi 1", "13:00", "15:00"), naver("1002", "Joy 1", "15:00", "17:00")],
  });
  assert.equal(post(app, { action: "syncNaver", reservations: [] }).noShows, 0);
  assert.equal(kiosk(app, "checkIn", { reservationId: "N1002", consent: true, attendees: people(1) }).ok, true);

  app.clock.set(`${TODAY}T22:00:00+09:00`);
  const today = kiosk(app, "today");
  assert.deepEqual(today.reservations.map((r) => r.status).sort(), ["노쇼", "출석"]);
  const result = post(app, { action: "syncNaver", reservations: [] });
  assert.deepEqual(result.noShowQueue.map((q) => q.naverNo), ["1001"]);
  assert.match(kiosk(app, "checkIn", { reservationId: "N1001", consent: true, attendees: people(1) }).error, /노쇼/);
});

test("노쇼: 네이버의 자동 '완료'는 출석으로 치지 않고, 이미 노쇼면 그대로 따른다", () => {
  const app = setup();
  post(app, {
    action: "syncNaver",
    reservations: [naver("1001", "Moi 1", "13:00", "15:00"), naver("1002", "Joy 1", "15:00", "17:00")],
  });
  app.clock.set("2026-12-11T10:00:00+09:00");
  const result = post(app, {
    action: "syncNaver",
    reservations: [
      naver("1001", "Moi 1", "13:00", "15:00", { status: "완료" }),
      naver("1002", "Joy 1", "15:00", "17:00", { status: "노쇼" }),
    ],
  });
  assert.equal(result.noShowQueue.length, 0);
  const rows = reservations(app);
  const autoDone = rows.find((r) => r.naverNo === "1001");
  assert.deepEqual([autoDone.status, autoDone.naverNoShow], ["노쇼", "실패"]);
  assert.match(autoDone.naverNoShowNote, /자동으로 완료/);
  const noShow = rows.find((r) => r.naverNo === "1002");
  assert.deepEqual([noShow.status, noShow.naverNoShow], ["노쇼", "완료"]);
});

test("노쇼: 7일이 넘은 예약은 네이버에서 자동 처리하지 않는다", () => {
  const app = setup();
  post(app, { action: "syncNaver", reservations: [naver("1001", "Moi 1", "13:00", "15:00")] });
  app.clock.set("2026-12-20T08:00:00+09:00");
  assert.equal(post(app, { action: "syncNaver", reservations: [] }).noShowQueue.length, 0);
  assert.equal(reservations(app)[0].naverNoShow, "실패");
});

test("실적: 방별·연령대별로 세고 드라이브 폴더에 파일을 만든다", () => {
  const app = setup();
  post(app, {
    action: "syncNaver",
    reservations: [naver("1001", "Moi 1", "13:00", "15:00"), naver("1002", "Moi 1", "16:00", "18:00"), naver("1003", "Joy 2", "16:00", "18:00")],
  });
  kiosk(app, "checkIn", { reservationId: "N1001", consent: true, attendees: people(3) });
  kiosk(app, "walkIn", { room: "joy1", start: "11:00", end: "12:00", consent: true, attendees: people(2) });
  post(app, { action: "syncNaver", reservations: [naver("1003", "Joy 2", "16:00", "18:00", { status: "취소" })] });
  app.clock.set("2026-12-11T08:00:00+09:00");

  const result = app.context.createPeriodReport_("2026-12-01", "2026-12-31", "테스트");
  assert.equal(result.fileName, "동아리실 실적 2026-12-01~2026-12-31");
  assert.equal(app.drive.spreadsheets.length, 1);
  assert.equal(Object.values(app.drive.folders)[0].files.length, 1);

  const report = app.drive.spreadsheets[0].spreadsheet;
  const summary = report.getSheetByName("요약").rows;
  const header = summary[0];
  const col = (name) => header.indexOf(name);
  const moi1 = summary.find((row) => row[0] === "Moi 1");
  const total = summary.find((row) => row[0] === "합계");
  assert.deepEqual([moi1[col("네이버 예약")], moi1[col("출석")], moi1[col("노쇼")], moi1[col("이용 인원")]], [2, 1, 1, 3]);
  assert.deepEqual([total[col("현장 예약")], total[col("취소")], total[col("이용 인원")], total[col("출석률")]], [1, 1, 5, "66.7%"]);
  assert.equal(total[col("20~29세(남)")], 2);
  assert.equal(total[col("30~39세(여)")], 2);
  assert.equal(total[col("40세 이상(남)")], 1);
  assert.equal(report.getSheetByName("일별").rows.length, 32);
  assert.equal(report.getSheetByName("출석자 명단").rows.length, 6);

  const listed = app.context.readTable_("실적 파일", app.constants.COLUMNS.reports).rows;
  assert.equal(listed[0].url, result.url);
});

test("실적: 지난달 기간 계산", () => {
  const app = setup();
  assert.deepEqual({ ...app.context.lastMonthRange_("2026-01-01") }, { start: "2025-12-01", end: "2025-12-31" });
  assert.deepEqual({ ...app.context.lastMonthRange_("2026-03-01") }, { start: "2026-02-01", end: "2026-02-28" });
});

test("노쇼: 네이버 노쇼가 꺼져 있으면 시트에서만 노쇼가 되고, 나중에 켜도 지난 예약은 처리하지 않는다", () => {
  const app = setup(`${TODAY}T21:50:00+09:00`);
  delete app.properties.NAVER_NO_SHOW;
  post(app, { action: "syncNaver", reservations: [naver("1001", "Moi 1", "13:00", "15:00")] });
  app.clock.set(`${TODAY}T22:00:00+09:00`);
  assert.equal(post(app, { action: "syncNaver", reservations: [] }).noShowQueue.length, 0);
  const row = reservations(app)[0];
  assert.deepEqual([row.status, row.naverNoShow], ["노쇼", "안 함"]);

  app.properties.NAVER_NO_SHOW = "켜짐";
  assert.equal(post(app, { action: "syncNaver", reservations: [] }).noShowQueue.length, 0);
});
