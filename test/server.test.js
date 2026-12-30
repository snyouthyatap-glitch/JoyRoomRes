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
const GROUPS = ["성인", "고등", "중등", "초등"];
const people = (n) => Array.from({ length: n }, (_, i) => ({ gender: i % 2 ? "여" : "남", ageGroup: GROUPS[i % GROUPS.length] }));
const checkIn = (app, reservationId, n, extra = {}) =>
  kiosk(app, "checkIn", { reservationId, booker: "김하늘", phone: "01012345678", consent: true, activity: "밴드 합주", attendees: people(n), ...extra });
const walkIn = (app, room, start, end, n, extra = {}) =>
  kiosk(app, "walkIn", { room, start, end, booker: "김하늘", phone: "01012345678", activity: "댄스 연습", consent: true, attendees: people(n), ...extra });
// 실적 시트에서 제목(요약·일별 등) 아래 표만 꺼낸다(머리글 포함).
const section = (app, sheetName, title) => {
  const { rows } = app.spreadsheet.getSheetByName(sheetName);
  const from = rows.findIndex((row) => row[0] === title) + 1;
  const length = rows.slice(from).findIndex((row) => row.every((cell) => cell === ""));
  return rows.slice(from, length < 0 ? undefined : from + length);
};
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

test("출석: 활동 내용·동의·성별·연령대를 확인하고, 출석자 명단을 남긴다", () => {
  const app = setup();
  post(app, { action: "syncNaver", reservations: [naver("1001", "Moi 1", "13:00", "15:00")] });
  const id = reservations(app)[0].id;

  assert.match(checkIn(app, id, 2, { activity: "  " }).error, /활동 내용/);
  assert.match(checkIn(app, id, 2, { consent: false }).error, /동의/);
  assert.match(checkIn(app, id, 1, { attendees: [{ gender: "남", ageGroup: "" }] }).error, /연령대/);
  assert.match(checkIn(app, id, 1, { attendees: [{ gender: "", ageGroup: "성인" }] }).error, /성별/);
  assert.match(checkIn(app, id, 11).error, /최대 10명/);

  const ok = checkIn(app, id, 2);
  assert.equal(ok.ok, true);
  assert.equal(ok.attendeeCount, 2);
  const row = reservations(app)[0];
  assert.equal(row.status, "출석");
  assert.equal(row.attendeeCount, "2");
  assert.equal(row.activity, "밴드 합주");
  const attendees = plain(app.context.readTable_("출석자", app.constants.COLUMNS.attendees).rows);
  assert.deepEqual(attendees.map((p) => [p.name, p.gender, p.age, p.ageGroup]), [["", "남", "", "성인"], ["", "여", "", "고등"]]);

  assert.match(checkIn(app, id, 1).error, /이미 출석/);
});

test("현장 화면: 네이버 이용 목적을 활동 내용으로 미리 채우고, 동아리명이 있으면 이름 대신 보여 준다", () => {
  const app = setup();
  post(app, {
    action: "syncNaver",
    reservations: [
      naver("1001", "Moi2(소속 동아리)", "13:00", "15:00", { purpose: "공연 전 합주", clubName: "스펙트럼", clubMember: "해당(소속 동아리)" }),
      naver("1002", "Joy 1", "13:00", "15:00", { booker: "김하늘", purpose: "", clubName: "없음", clubMember: "비해당(비소속 동아리)" }),
      naver("1003", "Joy 2", "13:00", "15:00", { clubName: "방과후 댄스동아리", clubMember: "비해당(비소속 동아리)" }),
    ],
  });
  const shown = Object.fromEntries(kiosk(app, "today").reservations.map((r) => [r.id, r]));
  assert.deepEqual([shown.N1001.booker, shown.N1001.isClub, shown.N1001.activity], ["스펙트럼", true, "공연 전 합주"]);
  assert.deepEqual([shown.N1002.booker, shown.N1002.isClub, shown.N1002.activity], ["김*늘", false, ""]);
  assert.deepEqual([shown.N1003.booker, shown.N1003.isClub], ["방과후 댄스동아리", true]);
  const row = reservations(app).find((r) => r.naverNo === "1001");
  assert.deepEqual([row.clubName, row.clubMember, row.purpose], ["스펙트럼", "해당(소속 동아리)", "공연 전 합주"]);

  // 출석할 때 고친 활동 내용이 화면에 보인다.
  checkIn(app, "N1001", 1, { activity: "정기 합주" });
  assert.equal(kiosk(app, "today").reservations.find((r) => r.id === "N1001").activity, "정기 합주");
});

test("시트에 예전 열만 있어도 새 열(동아리명·활동 내용)을 붙이고 쓴다", () => {
  const { COLUMNS } = createVirtualAppsScript().constants;
  const oldHeader = COLUMNS.reservations.map((c) => c[1]).filter((name) => !["동아리명", "동아리 소속", "활동 내용"].includes(name));
  const app = createVirtualAppsScript({ sheets: { 예약: [oldHeader] } });
  app.clock.set(`${TODAY}T10:05:00+09:00`);
  Object.assign(app.properties, { KIOSK_TOKEN: "kiosk", SYNC_KEY: "sync" });
  post(app, { action: "syncNaver", reservations: [naver("1001", "Moi 1", "13:00", "15:00", { clubName: "스펙트럼" })] });
  const header = app.spreadsheet.getSheetByName("예약").rows[0];
  assert.deepEqual([...header.slice(-3)], ["동아리명", "동아리 소속", "활동 내용"]);
  assert.equal(reservations(app)[0].clubName, "스펙트럼");
});

test("바로 예약: 겹치는 시간·지난 시간은 막고, 예약과 출석을 함께 남긴다", () => {
  const app = setup();
  post(app, { action: "syncNaver", reservations: [naver("1001", "Moi 1", "13:00", "15:00")] });

  assert.match(walkIn(app, "moi1", "14:00", "16:00", 3).error, /이미 예약/);
  assert.match(walkIn(app, "moi1", "09:00", "10:00", 3).error, /지난 시간/);
  assert.match(walkIn(app, "moi1", "21:00", "22:30", 3).error, /운영 시간/);
  assert.match(walkIn(app, "moi1", "10:15", "11:00", 3).error, /시간을 다시/);
  assert.match(walkIn(app, "moi1", "10:00", "12:00", 3, { booker: " " }).error, /대표자 이름/);
  assert.match(walkIn(app, "moi1", "10:00", "12:00", 3, { activity: "" }).error, /활동 내용/);

  // 10:05에 10:00 칸(아직 안 끝남)은 예약할 수 있다.
  const ok = walkIn(app, "moi1", "10:00", "12:00", 3);
  assert.equal(ok.ok, true);
  const row = reservations(app).find((r) => r.source === "현장");
  assert.deepEqual([row.room, row.start, row.end, row.status, row.booker, row.activity], ["moi1", "10:00", "12:00", "출석", "김하늘", "댄스 연습"]);
  assert.match(walkIn(app, "moi1", "11:30", "12:30", 3).error, /이미 예약/);
  assert.equal(walkIn(app, "joy1", "11:30", "12:30", 3).ok, true);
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

test("자동취소: 다음 날까지 출석이 없으면 자동취소되고, 네이버 노쇼를 켰으면 대기 목록에 오른다", () => {
  const app = setup();
  post(app, {
    action: "syncNaver",
    reservations: [naver("1001", "Moi 1", "13:00", "15:00"), naver("1002", "Joy 1", "15:00", "17:00")],
  });
  checkIn(app, "N1002", 1);
  walkIn(app, "joy3", "11:00", "12:00", 1);

  app.clock.set("2026-12-11T08:00:00+09:00");
  const result = post(app, { action: "syncNaver", reservations: [] });
  assert.equal(result.noShows, 1);
  assert.deepEqual(result.noShowQueue.map((q) => q.naverNo), ["1001"]);
  const rows = reservations(app);
  assert.equal(rows.find((r) => r.naverNo === "1001").status, "자동취소");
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

test("자동취소: 시작 15분이 지나도 출석이 없으면 자동취소되고, 그 칸에 현장 예약을 받을 수 있다", () => {
  const app = setup(`${TODAY}T12:50:00+09:00`);
  post(app, {
    action: "syncNaver",
    reservations: [naver("1001", "Moi 1", "13:00", "15:00"), naver("1002", "Joy 1", "13:00", "15:00")],
  });
  // 시작 전과 14분까지는 출석할 수 있다.
  app.clock.set(`${TODAY}T13:14:00+09:00`);
  assert.equal(post(app, { action: "syncNaver", reservations: [] }).noShows, 0);
  assert.equal(checkIn(app, "N1002", 1).ok, true);

  // 15분이 되면 현장 화면을 새로 불러올 때 자동취소되고 화면에서 빠진다.
  app.clock.set(`${TODAY}T13:15:00+09:00`);
  const today = kiosk(app, "today");
  assert.deepEqual(today.reservations.map((r) => [r.id, r.status]), [["N1002", "출석"]]);
  const row = reservations(app).find((r) => r.naverNo === "1001");
  assert.deepEqual([row.status, row.naverNoShow], ["자동취소", "대기"]);
  assert.match(checkIn(app, "N1001", 1).error, /자동취소/);

  // 비운 칸에 현장 예약을 받는다(13:00 칸은 13:30까지라 아직 예약할 수 있다).
  assert.equal(walkIn(app, "moi1", "13:00", "14:00", 2).ok, true);
  // 네이버에서 나중에 취소돼도 자동취소 상태는 그대로 둔다.
  post(app, { action: "syncNaver", reservations: [naver("1001", "Moi 1", "13:00", "15:00", { status: "취소" })] });
  assert.equal(reservations(app).find((r) => r.naverNo === "1001").status, "자동취소");
});

test("자동취소: 15분이 지난 뒤 출석하려 하면 그 자리에서 자동취소하고 알려 준다", () => {
  const app = setup(`${TODAY}T12:50:00+09:00`);
  post(app, { action: "syncNaver", reservations: [naver("1001", "Moi 1", "13:00", "15:00")] });
  app.clock.set(`${TODAY}T13:20:00+09:00`);
  assert.match(checkIn(app, "N1001", 1).error, /자동취소/);
  assert.equal(reservations(app)[0].status, "자동취소");
});

test("지금 동기화: 시트 메뉴 요청을 동기화 PC가 확인하고, 동기화를 마치면 지운다", () => {
  const app = setup();
  assert.equal(post(app, { action: "syncStatus" }).requestedAt, "");
  app.context.requestSyncNow();
  const requestedAt = post(app, { action: "syncStatus" }).requestedAt;
  assert.equal(requestedAt, "2026-12-10 10:05:00");

  // 다른 요청 시각을 들고 온 동기화는 요청을 지우지 않는다(동기화 중에 새로 누른 경우).
  post(app, { action: "syncNaver", reservations: [], handledRequest: "2026-12-10 10:00:00" });
  assert.equal(post(app, { action: "syncStatus" }).requestedAt, requestedAt);
  post(app, { action: "syncNaver", reservations: [], handledRequest: requestedAt });
  assert.equal(post(app, { action: "syncStatus" }).requestedAt, "");
  assert.equal(app.properties.LAST_SYNC_AT, "2026-12-10 10:05:00");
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
  assert.deepEqual([autoDone.status, autoDone.naverNoShow], ["자동취소", "실패"]);
  assert.match(autoDone.naverNoShowNote, /자동으로 완료/);
  const noShow = rows.find((r) => r.naverNo === "1002");
  assert.deepEqual([noShow.status, noShow.naverNoShow], ["자동취소", "완료"]);
});

test("노쇼: 7일이 넘은 예약은 네이버에서 자동 처리하지 않는다", () => {
  const app = setup();
  post(app, { action: "syncNaver", reservations: [naver("1001", "Moi 1", "13:00", "15:00")] });
  app.clock.set("2026-12-20T08:00:00+09:00");
  assert.equal(post(app, { action: "syncNaver", reservations: [] }).noShowQueue.length, 0);
  assert.equal(reservations(app)[0].naverNoShow, "실패");
});

test("실적: 방별·연령대별로 세고(자동취소는 노쇼로) 같은 파일에 시트로 만든다", () => {
  const app = setup();
  post(app, {
    action: "syncNaver",
    reservations: [naver("1001", "Moi 1", "13:00", "15:00"), naver("1002", "Moi 1", "16:00", "18:00"), naver("1003", "Joy 2", "16:00", "18:00")],
  });
  checkIn(app, "N1001", 3);
  walkIn(app, "joy1", "11:00", "12:00", 2);
  // 예전 방식(나이 숫자)으로 남은 출석 기록도 새 연령대로 센다.
  app.context.appendRows_("출석자", app.constants.COLUMNS.attendees, [
    { reservationId: "N0", date: TODAY, room: "joy3", start: "09:00", end: "10:00", source: "네이버", name: "예전", gender: "남", age: 14, ageGroup: "19세 이하" },
  ]);
  post(app, { action: "syncNaver", reservations: [naver("1003", "Joy 2", "16:00", "18:00", { status: "취소" })] });
  app.clock.set("2026-12-11T08:00:00+09:00");

  const name = app.context.createPeriodReport_("2026-12-01", "2026-12-31");
  assert.equal(name, "실적 2026-12-01~2026-12-31");
  const summary = section(app, name, "요약");
  const header = summary[0];
  const col = (name) => header.indexOf(name);
  const moi1 = summary.find((row) => row[0] === "Moi 1");
  const total = summary.find((row) => row[0] === "합계");
  assert.deepEqual([moi1[col("네이버 예약")], moi1[col("출석")], moi1[col("노쇼")], moi1[col("이용 인원")]], [2, 1, 1, 3]);
  assert.deepEqual([total[col("현장 예약")], total[col("취소")], total[col("이용 인원")], total[col("출석률")]], [1, 1, 6, "66.7%"]);
  assert.equal(total[col("성인(남)")], 2);
  assert.equal(total[col("고등(여)")], 2);
  assert.equal(total[col("중등(남)")], 2);
  assert.equal(section(app, name, "일별").length, 32);
  const attendeeSheet = section(app, name, "출석자 명단");
  assert.equal(attendeeSheet.length, 7);
  assert.equal(attendeeSheet[0].includes("이름"), false);

  // 같은 기간을 다시 만들면 시트를 늘리지 않고 고쳐 쓴다.
  const count = app.spreadsheet.getSheets().length;
  app.context.createPeriodReport_("2026-12-01", "2026-12-31");
  assert.equal(app.spreadsheet.getSheets().length, count);
  assert.equal(section(app, name, "출석자 명단").length, 7);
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
  assert.deepEqual([row.status, row.naverNoShow], ["자동취소", "안 함"]);

  app.properties.NAVER_NO_SHOW = "켜짐";
  assert.equal(post(app, { action: "syncNaver", reservations: [] }).noShowQueue.length, 0);
});

// 직원이 시트 칸을 직접 고친 것처럼 쓴다.
function editCell(app, naverNo, header, value) {
  const sheet = app.spreadsheet.getSheetByName("예약");
  const head = sheet.rows[0];
  const row = sheet.rows.find((r) => r[head.indexOf("네이버 예약번호")] === naverNo);
  row[head.indexOf(header)] = value;
}

test("시트 수정: 직원이 고친 칸은 동기화가 되돌리지 않고, 네이버에서 바뀐 값만 맞춘다", () => {
  const app = setup();
  const original = naver("1001", "Moi 1", "13:00", "15:00", { purpose: "합주" });
  post(app, { action: "syncNaver", reservations: [original] });
  editCell(app, "1001", "방", "Joy 2");
  editCell(app, "1001", "시작", "14:00");
  editCell(app, "1001", "이용 목적", "");

  assert.equal(post(app, { action: "syncNaver", reservations: [original] }).updated, 0);
  const shown = kiosk(app, "today").reservations[0];
  assert.deepEqual([shown.room, shown.start, shown.end, shown.activity], ["joy2", "14:00", "15:00", ""]);

  // 네이버에서 끝나는 시간만 바뀌면 그 칸만 따라간다.
  post(app, { action: "syncNaver", reservations: [{ ...original, end: "16:00" }] });
  const row = reservations(app)[0];
  assert.deepEqual([row.room, row.start, row.end], ["joy2", "14:00", "16:00"]);
});

test("시트 수정: 취소·자동취소된 예약을 '확정'으로 되살리면 그대로 남는다", () => {
  const app = setup(`${TODAY}T12:50:00+09:00`);
  const a = naver("1001", "Moi 1", "13:00", "15:00");
  const b = naver("1002", "Joy 1", "18:00", "19:00");
  post(app, { action: "syncNaver", reservations: [a, b] });
  app.clock.set(`${TODAY}T13:20:00+09:00`);
  post(app, { action: "syncNaver", reservations: [a, { ...b, status: "취소" }] });
  assert.deepEqual(reservations(app).map((r) => r.status), ["자동취소", "취소"]);

  editCell(app, "1001", "상태", "확정");
  editCell(app, "1002", "상태", "확정");
  const result = post(app, { action: "syncNaver", reservations: [a, { ...b, status: "취소" }] });
  assert.equal(result.noShowQueue.length, 0);
  assert.deepEqual(reservations(app).map((r) => r.status), ["확정", "확정"]);
  assert.equal(checkIn(app, "N1001", 1).ok, true);
});

test("새로고침: 현장 화면이 동기화를 요청하고, 기다리는 요청은 겹쳐 만들지 않는다", () => {
  const app = setup();
  assert.equal(kiosk(app, "requestSync", {}, "wrong").ok, false);
  const first = kiosk(app, "requestSync").sync.requestedAt;
  assert.equal(first, "2026-12-10 10:05:00");
  app.clock.set(`${TODAY}T10:05:30+09:00`);
  assert.equal(kiosk(app, "requestSync").sync.requestedAt, first);
  assert.equal(post(app, { action: "syncStatus" }).requestedAt, first);

  post(app, { action: "syncNaver", reservations: [], handledRequest: first });
  assert.deepEqual(kiosk(app, "today").sync, { requestedAt: "", lastSyncAt: "2026-12-10 10:05:30" });

  // 처리되지 못하고 2분이 넘은 요청은 새 요청으로 바꾼다.
  kiosk(app, "requestSync");
  app.clock.set(`${TODAY}T10:08:00+09:00`);
  assert.equal(kiosk(app, "requestSync").sync.requestedAt, "2026-12-10 10:08:00");
});

test("직원 메뉴: 노쇼·취소를 되살리고, 직접 취소하고, 출석으로 바꾼다", () => {
  const app = setup(`${TODAY}T12:50:00+09:00`);
  const items = [naver("1001", "Moi 1", "13:00", "15:00"), naver("1002", "Joy 1", "13:00", "15:00"), naver("1003", "Joy 2", "13:00", "15:00")];
  post(app, { action: "syncNaver", reservations: items });
  const change = (ids, action) => plain(app.context.changeStatus_(ids, action));
  const status = () => reservations(app).slice(0, 3).map((r) => r.status);

  // 직접 취소하면 화면에서 빠지고, 네이버에 남아 있어도 동기화가 되살리지 않는다.
  assert.equal(change(["N1003"], "cancel").changed, 1);
  app.clock.set(`${TODAY}T13:20:00+09:00`);
  post(app, { action: "syncNaver", reservations: items });
  assert.deepEqual(status(), ["자동취소", "자동취소", "취소"]);
  assert.equal(kiosk(app, "today").reservations.length, 0);

  // 그사이 현장 예약이 들어온 칸은 되살리지 않는다.
  assert.equal(walkIn(app, "joy1", "13:00", "14:00", 1).ok, true);
  const restored = change(["N1001", "N1002", "N1003"], "restore");
  assert.equal(restored.changed, 2);
  assert.match(restored.problems[0], /다른 예약/);
  assert.equal(post(app, { action: "syncNaver", reservations: items }).noShowQueue.length, 1);
  assert.deepEqual(status(), ["확정", "자동취소", "확정"]);
  assert.equal(checkIn(app, "N1001", 1).ok, true);

  // 지난 예약은 '확정'으로 되살리지 않고 출석으로만 바꾼다.
  app.clock.set("2026-12-11T10:00:00+09:00");
  post(app, { action: "syncNaver", reservations: [] });
  assert.match(change(["N1003"], "restore").problems[0], /출석으로 바꾸기/);
  assert.equal(change(["N1003"], "attend").changed, 1);
  assert.deepEqual(status(), ["출석", "자동취소", "출석"]);
});

test("실적: 출석한 뒤 취소한 예약의 이용자는 세지 않는다", () => {
  const app = setup();
  walkIn(app, "joy1", "11:00", "12:00", 2);
  const { id } = reservations(app)[0];
  app.context.changeStatus_([id], "cancel");
  const name = app.context.createPeriodReport_(TODAY, TODAY);
  assert.equal(section(app, name, "출석자 명단").length, 1);

  // 되살리면 받아 둔 출석이 그대로 돌아온다.
  app.context.changeStatus_([id], "restore");
  assert.equal(reservations(app)[0].status, "출석");
});

test("당일 예약: 대표자 연락처를 꼭 받고, 시트에만 남긴다", () => {
  const app = setup();
  assert.match(walkIn(app, "joy1", "11:00", "12:00", 1, { phone: "" }).error, /연락처를 입력/);
  assert.match(walkIn(app, "joy1", "11:00", "12:00", 1, { phone: "010-123" }).error, /다시 확인/);
  assert.equal(reservations(app).length, 0);

  assert.equal(walkIn(app, "joy1", "11:00", "12:00", 1).ok, true);
  assert.equal(walkIn(app, "joy2", "11:00", "12:00", 1, { phone: "02 123 4567" }).ok, true);
  assert.deepEqual(reservations(app).map((r) => [r.phone, r.phoneTail]), [["010-1234-5678", "5678"], ["02-123-4567", "4567"]]);

  // 현장 화면과 실적 시트로는 나가지 않는다.
  assert.equal(JSON.stringify(kiosk(app, "today")).includes("5678"), false);
  const name = app.context.createPeriodReport_(TODAY, TODAY);
  assert.equal(JSON.stringify(app.spreadsheet.getSheetByName(name).rows).includes("5678"), false);
});

test("대표자·동아리: 네이버 예약 출석도 이름과 연락처를 받고, 동아리면 동아리명을 받는다", () => {
  const app = setup();
  const items = [
    naver("1001", "Moi 1", "13:00", "15:00"),
    naver("1002", "Joy 1", "13:00", "15:00", { clubName: "스펙트럼" }),
  ];
  post(app, { action: "syncNaver", reservations: items });
  assert.match(checkIn(app, "N1001", 1, { booker: "" }).error, /대표자 이름/);
  assert.match(checkIn(app, "N1001", 1, { phone: "" }).error, /연락처/);
  assert.match(checkIn(app, "N1001", 1, { isClub: true, clubName: " " }).error, /동아리명/);

  assert.equal(checkIn(app, "N1001", 1, { isClub: true, clubName: "하모니" }).ok, true);
  assert.equal(checkIn(app, "N1002", 1, { isClub: true, clubName: "스펙트럼" }).ok, true);
  assert.equal(walkIn(app, "joy2", "11:00", "12:00", 1, { isClub: true, clubName: "보드게임부" }).ok, true);
  assert.equal(walkIn(app, "joy3", "11:00", "12:00", 1).ok, true);

  // 네이버 예약자 칸은 그대로 두고, 적은 동아리명은 동기화가 되돌리지 않는다.
  const before = reservations(app)[0].booker;
  post(app, { action: "syncNaver", reservations: items });
  const rows = reservations(app);
  assert.deepEqual(rows.map((r) => [r.repName, r.phone, r.clubName]), [
    ["김하늘", "010-1234-5678", "하모니"],
    ["김하늘", "010-1234-5678", "스펙트럼"],
    ["김하늘", "010-1234-5678", "보드게임부"],
    ["김하늘", "010-1234-5678", ""],
  ]);
  assert.equal(rows[0].booker, before);
  const shown = kiosk(app, "today").reservations;
  assert.deepEqual(shown.map((r) => r.booker).sort(), ["김*늘", "보드게임부", "스펙트럼", "하모니"].sort());
  assert.equal(JSON.stringify(shown).includes("김하늘"), false);
});

test("개인·동아리: 네이버에 적힌 값으로 정하고, 모르면 빈칸을 보내 화면이 묻는다", () => {
  const app = setup();
  post(app, { action: "syncNaver", reservations: [
    naver("1001", "Moi 1", "13:00", "15:00", { clubName: "스펙트럼", clubMember: "해당(소속 동아리)" }),
    naver("1002", "Moi2", "13:00", "15:00", { clubName: "", clubMember: "해당(소속 동아리)" }),
    naver("1003", "Joy 1", "13:00", "15:00", { clubName: "없음", clubMember: "비해당(비소속 동아리)" }),
    naver("1004", "Joy 2", "13:00", "15:00", { clubName: "댄스부", clubMember: "비해당(비소속 동아리)" }),
    naver("1005", "Joy 3", "13:00", "15:00", { clubName: "", clubMember: "" }),
  ] });
  const kinds = Object.fromEntries(kiosk(app, "today").reservations.map((r) => [r.id, r.kind]));
  assert.deepEqual(kinds, { N1001: "동아리", N1002: "동아리", N1003: "개인", N1004: "동아리", N1005: "" });
});

test("월별 실적: 동기화 때 저절로 갱신되고, 달이 바뀌면 지난달을 마무리해 숨기고 새 시트를 만든다", () => {
  const app = setup("2026-12-31T12:50:00+09:00");
  const sheet = (name) => app.spreadsheet.getSheetByName(name);
  const total = (name) => section(app, name, "요약").at(-1);
  const item = naver("1001", "Moi 1", "13:00", "15:00", { date: "2026-12-31" });
  post(app, { action: "syncNaver", reservations: [item] });
  assert.equal(total("실적 2026-12")[6], 1);
  assert.equal(section(app, "실적 2026-12", "일별").length, 32);
  app.context.createPeriodReport_("2026-12-01", "2026-12-15");

  // 자정이 지나면 출석 없던 예약까지 정리해 지난달에 넣고 숨긴다. 기간 시트는 숨기지 않는다.
  app.clock.set("2027-01-01T00:20:00+09:00");
  app.context.closePastDaysTrigger();
  assert.equal(total("실적 2026-12")[4], 1);
  assert.equal(sheet("실적 2026-12").isSheetHidden(), true);
  assert.equal(sheet("실적 2027-01").isSheetHidden(), false);
  assert.equal(sheet("실적 2026-12-01~2026-12-15").isSheetHidden(), false);

  // 1월 초에 지난 예약을 출석으로 고치면 지난달에도 들어가고, 직원이 숨김을 풀면 다시 숨기지 않는다.
  sheet("실적 2026-12").showSheet();
  app.context.changeStatus_(["N1001"], "attend");
  app.context.refreshMonthReportTrigger();
  assert.deepEqual([total("실적 2026-12")[3], total("실적 2026-12")[4]], [1, 0]);
  assert.equal(sheet("실적 2026-12").isSheetHidden(), false);
});

test("월별 실적: 실적 갱신이 실패해도 동기화는 성공한다", () => {
  const app = setup();
  app.context.refreshMonthReport_ = () => { throw new Error("시트 오류"); };
  const { error } = console;
  console.error = () => {};
  const result = post(app, { action: "syncNaver", reservations: [naver("1001", "Moi 1", "13:00", "15:00")] });
  console.error = error;
  assert.deepEqual([result.ok, result.created], [true, 1]);
});

const clubRows = (app) => plain(app.context.readTable_("동아리 목록", app.constants.COLUMNS.clubs).rows)
  .map((r) => [r.name, r.aliases, r.status, r.note]);
const addClubs = (app, ...rows) => app.context.appendRows_("동아리 목록", app.constants.COLUMNS.clubs, rows);

test("동아리 목록: 띄어쓰기만 다르면 저절로, 오타는 '다르게 적은 이름'으로 대표 이름에 맞춘다", () => {
  const app = setup();
  addClubs(app, { name: "픽앤캐쳐", status: "사용" }, { name: "라온" }, { name: "쉬는동아리", status: "중지" });
  const items = ["픽 앤 캐쳐", "픽 앤캐쳐", "팩앤캐쳐", "하모니"].map((clubName, i) =>
    naver(String(1001 + i), ["Moi 1", "Moi2", "Joy 1", "Joy 2"][i], "13:00", "15:00", { clubName }));
  post(app, { action: "syncNaver", reservations: items });
  const names = () => kiosk(app, "today").reservations.sort((a, b) => a.id.localeCompare(b.id)).map((r) => r.booker);
  assert.deepEqual(names(), ["픽앤캐쳐", "픽앤캐쳐", "팩앤캐쳐", "하모니"]);

  // 모르는 이름은 '확인 필요'로 한 번만 올리고, 비슷한 이름을 적어 준다. 아직 고를 수는 없다.
  post(app, { action: "syncNaver", reservations: items });
  assert.deepEqual(clubRows(app).slice(3), [["팩앤캐쳐", "", "확인 필요", "픽앤캐쳐"], ["하모니", "", "확인 필요", ""]]);
  assert.deepEqual(plain(kiosk(app, "today").clubs), ["라온", "픽앤캐쳐"]);

  // 직원이 시트를 고치면 바로 반영된다.
  const sheet = app.spreadsheet.getSheetByName("동아리 목록");
  sheet.rows[1][1] = "팩앤캐쳐, 픽엔캐쳐";
  sheet.rows[5][2] = "사용";
  assert.deepEqual(names(), ["픽앤캐쳐", "픽앤캐쳐", "픽앤캐쳐", "하모니"]);
  assert.deepEqual(plain(kiosk(app, "today").clubs), ["라온", "픽앤캐쳐", "하모니"]);
  post(app, { action: "syncNaver", reservations: items });
  assert.deepEqual(clubRows(app)[3], ["팩앤캐쳐", "", "합침", "픽앤캐쳐"]);

  // 네이버에 적힌 이름은 예약 시트에 그대로 남고, 실적에는 대표 이름이 나온다.
  assert.equal(reservations(app)[2].clubName, "팩앤캐쳐");
  const list = section(app, app.context.createPeriodReport_(TODAY, TODAY), "예약 목록");
  assert.deepEqual(list.slice(1).map((r) => r[6]).sort(), ["픽앤캐쳐", "픽앤캐쳐", "픽앤캐쳐", "하모니"]);
});

test("동아리 목록: 현장에서 적은 이름도 맞추고, 처음 보는 이름은 목록에 올린다", () => {
  const app = setup();
  addClubs(app, { name: "픽앤캐쳐", aliases: "팩앤캐쳐" });
  post(app, { action: "syncNaver", reservations: [naver("1001", "Moi 1", "13:00", "15:00", { clubName: "픽 앤 캐쳐" })] });
  checkIn(app, "N1001", 1, { isClub: true, clubName: "픽앤캐쳐" });
  walkIn(app, "joy1", "11:00", "12:00", 1, { isClub: true, clubName: "팩 앤캐쳐" });
  walkIn(app, "joy2", "11:00", "12:00", 1, { isClub: true, clubName: "새동아리" });
  assert.deepEqual(reservations(app).map((r) => r.clubName), ["픽 앤 캐쳐", "픽앤캐쳐", "새동아리"]);
  assert.deepEqual(clubRows(app).map((r) => [r[0], r[2]]), [["픽앤캐쳐", ""], ["새동아리", "확인 필요"]]);
});

// 실제로 받은 알림 메일(2026-12-30)과 같은 문구. 표 모양은 짐작이다.
const mail = (title, no, when, extra = {}) => ({
  from: '"네이버 예약" <noreply@naver.com>',
  date: `${TODAY}T10:00:00+09:00`,
  html: `<html><head><style>.a{color:red}</style></head><body><p>야탑유스센터</p><p>${title}</p><table>
    <tr><th>예약자명</th><td>안*우님</td></tr><tr><th>예약신청 일시</th><td>2026.12.30. 14:38:35</td></tr>
    <tr><th>예약번호</th><td>${no}</td></tr><tr><th>예약상품</th><td>[동아리실] 3층&nbsp;Moi2(소속 동아리 전용)</td></tr>
    <tr><th>이용일시</th><td>${when}</td></tr><tr><th>결제상태</th><td>-</td></tr></table></body></html>`,
  ...extra,
});
const RECEIVED = "<b>새로운 예약이 접수</b> 되었습니다. 기다리고 있는 고객님을 위해 빠른 예약 확정 부탁 드립니다.";
const CONFIRMED = "<b>새로운 예약이 확정</b> 되었습니다.";
const CANCELLED = "고객님이 <b>예약을 취소</b> 하셨습니다.";

test("알림 메일: 확정되면 넣고, 취소되면 빼고, 접수만 된 예약은 넣지 않는다", () => {
  const app = setup();
  app.inbox.push(
    mail(RECEIVED, "1453970458", "2026.12.10.(목) 오전 10:00~오후 12:00"),
    mail(RECEIVED, "1453964113", "2027.01.29.(금) 오후 1:30~오후 2:30"),
    mail(CONFIRMED, "1453970458", "2026.12.10.(목) 오전 10:00~오후 12:00", { date: `${TODAY}T10:01:00+09:00` }),
    mail(CONFIRMED, "1453970999", "2026.12.10.(목) 오후 1:00~오후 2:00", { from: "가짜 <a@naver.com.example.org>" }),
  );
  const first = plain(app.context.readNaverMailTrigger());
  assert.deepEqual(first, { mails: 3, unreadable: 0, rejected: 1, created: 1, cancelled: 0 });
  const [row] = reservations(app);
  assert.deepEqual([row.naverNo, row.room, row.date, row.start, row.end, row.booker, row.status],
    ["1453970458", "moi2", "2026-12-10", "10:00", "12:00", "안*우", "확정"]);
  assert.equal(app.properties.LAST_SYNC_AT, undefined);
  assert.equal(app.context.readNaverMailTrigger().created, 0);

  // PC가 켜지면 메일에 없던 동아리명이 채워지고, 같은 예약이 두 번 들어가지 않는다.
  post(app, { action: "syncNaver", reservations: [naver("1453970458", "Moi2", "10:00", "12:00", { clubName: "스펙트럼" })] });
  assert.deepEqual(reservations(app).map((r) => r.clubName), ["스펙트럼"]);

  app.inbox.push(mail(CANCELLED, "1453970458", "2026.12.10.(목) 오전 10:00~오후 12:00", { date: `${TODAY}T10:04:00+09:00` }));
  assert.equal(app.context.readNaverMailTrigger().cancelled, 1);
  assert.deepEqual(reservations(app).map((r) => r.status), ["취소"]);

  // 직원이 되살린 예약은 같은 메일을 다시 읽어도 취소되지 않는다.
  app.context.changeStatus_(["N1453970458"], "restore");
  assert.equal(app.context.readNaverMailTrigger().cancelled, 0);
  assert.equal(reservations(app)[0].status, "확정");
});
