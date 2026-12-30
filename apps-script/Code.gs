// 청년이봄 야탑 동아리실 예약·출석 관리 서버 (Google Apps Script)
//
// 이 파일(Code.gs)을 Apps Script 편집기에 붙여넣고 웹 앱으로 배포한다.
// - 현장 시간표 화면: GitHub Pages(index.html)가 웹 앱 주소로 POST한다(현장키 필요).
//   이용자 정보가 주소(URL)에 실리지 않도록 GET·JSONP는 쓰지 않는다.
// - 네이버 동기화 PC: 웹 앱 주소로 POST한다(동기화 키 필요).
// - 시트 메뉴 '동아리실 관리': 초기 설정, 지금 네이버 동기화, 키 재발급, 실적 시트 만들기
//
// 비밀값(현장키, 동기화 키)은 Script Properties에만 둔다. 이 파일에 적지 않는다.

const TZ = 'Asia/Seoul';

// 운영 설정. 방 이름·최대 인원·운영 시간이 바뀌면 여기만 고친다.
// pattern: 네이버 상품명에서 방을 찾는 정규식(대소문자 무시).
const CLUB_CONFIG = {
  title: '동아리실 오늘 예약',
  // 현장 화면(GitHub Pages) 주소.
  kioskPageUrl: 'https://snyouthyatap-glitch.github.io/JoyRoomRes/',
  openTime: '09:00',
  closeTime: '22:00',
  slotMinutes: 30,
  // 시작하고 이만큼(분) 지나도 출석이 없으면 시트에서 '자동취소'가 되고 그 칸은 현장 예약을 받을 수 있다.
  autoCancelMinutes: 15,
  rooms: [
    { id: 'moi1', label: 'Moi 1', pattern: 'moi\\s*1', maxHeadcount: 10 },
    { id: 'moi2', label: 'Moi 2', pattern: 'moi\\s*2', maxHeadcount: 10 },
    { id: 'joy1', label: 'Joy 1', pattern: 'joy\\s*1', maxHeadcount: 10 },
    { id: 'joy2', label: 'Joy 2', pattern: 'joy\\s*2', maxHeadcount: 10 },
    { id: 'joy3', label: 'Joy 3', pattern: 'joy\\s*3', maxHeadcount: 10 }
  ],
  // 지난 예약을 네이버에서 자동으로 노쇼 처리하는 기간(일). 이보다 오래된 노쇼는 직원이 직접 처리한다.
  naverNoShowMaxDays: 7,
  naverNoShowMaxTries: 3
};

const PROPS = {
  KIOSK_TOKEN: 'KIOSK_TOKEN',
  SYNC_KEY: 'SYNC_KEY',
  // '켜짐'일 때만 동기화 PC가 네이버에서 노쇼 처리한다. 없거나 다른 값이면 꺼짐(기본).
  NAVER_NO_SHOW: 'NAVER_NO_SHOW',
  // 시트 메뉴 '지금 네이버 동기화'를 누른 시각. 동기화 PC가 1분마다 확인하고 동기화한 뒤 지운다.
  SYNC_REQUESTED_AT: 'SYNC_REQUESTED_AT',
  LAST_SYNC_AT: 'LAST_SYNC_AT',
  // 네이버 예약 알림 메일을 어디까지 읽었는지(밀리초).
  MAIL_READ_UNTIL: 'MAIL_READ_UNTIL'
};

const SHEETS = {
  RESERVATIONS: '예약',
  ATTENDEES: '출석자',
  CLUBS: '동아리 목록'
};

const STATUS = {
  CONFIRMED: '확정',
  ATTENDED: '출석',
  NO_SHOW: '노쇼',
  // 시작 15분이 지나도록 출석이 없어 시트에서 취소한 예약. 네이버는 건드리지 않는다. 실적에서는 노쇼로 센다.
  AUTO_CANCELLED: '자동취소',
  CANCELLED: '취소'
};

const SOURCE = {
  NAVER: '네이버',
  WALK_IN: '현장'
};

// [키, 시트 머리글]. 코드는 키로, 직원은 머리글로 본다.
const COLUMNS = {
  reservations: [
    ['id', '예약 ID'],
    ['source', '출처'],
    ['naverNo', '네이버 예약번호'],
    ['room', '방'],
    ['date', '날짜'],
    ['start', '시작'],
    ['end', '종료'],
    ['booker', '예약자'],
    ['phoneTail', '연락처 끝자리'],
    // 출석하거나 바로 예약할 때 현장에서 적은 값. 현장 화면과 실적 시트에는 내보내지 않는다.
    ['repName', '대표자 이름'],
    ['phone', '대표자 연락처'],
    ['naverHeadcount', '네이버 인원'],
    ['purpose', '이용 목적'],
    ['clubName', '동아리명'],
    ['clubMember', '동아리 소속'],
    ['activity', '활동 내용'],
    ['status', '상태'],
    ['naverStatus', '네이버 상태'],
    ['attendeeCount', '출석 인원'],
    ['checkedInAt', '출석 시각'],
    ['noShowAt', '노쇼 처리 시각'],
    ['naverNoShow', '네이버 노쇼'],
    ['naverNoShowAt', '네이버 노쇼 처리 시각'],
    ['naverNoShowTries', '네이버 노쇼 시도'],
    ['naverNoShowNote', '네이버 노쇼 메모'],
    ['detailUrl', '네이버 상세 주소'],
    ['createdAt', '만든 시각'],
    ['updatedAt', '바뀐 시각'],
    ['lastSyncedAt', '마지막 동기화'],
    // 지난 동기화 때 네이버에 있던 값(JSON). 직원이 시트에서 고친 칸을 네이버 값으로 되돌리지 않으려고 쓴다.
    ['naverSnapshot', '네이버 원본(고치지 마세요)']
  ],
  attendees: [
    ['reservationId', '예약 ID'],
    ['date', '날짜'],
    ['room', '방'],
    ['start', '시작'],
    ['end', '종료'],
    ['source', '출처'],
    // 이름·나이는 예전 출석 기록에만 있다. 지금은 성별과 연령대만 받는다.
    ['name', '이름'],
    ['gender', '성별'],
    ['age', '나이'],
    ['ageGroup', '연령대'],
    ['checkedInAt', '출석 시각']
  ]
};

// '동아리 목록' 시트. 직원이 고치면 다음에 읽을 때 바로 쓰인다.
COLUMNS.clubs = [
  ['name', '대표 이름'],
  // 쉼표로 여러 개 적는다. 띄어쓰기·기호만 다른 이름은 적지 않아도 같은 이름으로 본다.
  ['aliases', '다르게 적은 이름'],
  // 빈칸이나 '사용'이면 현장 화면에서 고를 수 있다.
  ['status', '상태'],
  ['note', '비슷한 이름(참고)']
];
const CLUB_STATUS = { USE: '사용', CHECK: '확인 필요', MERGED: '합침' };

const AGE_GROUPS = ['초등', '중등', '고등', '성인'];
const GENDERS = ['남', '여'];

// ───────────────────────── 메뉴·초기 설정 ─────────────────────────

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('동아리실 관리')
    .addItem('초기 설정 (처음 한 번)', 'setupClubRoom')
    .addItem('현장 화면 주소 보기', 'showKioskUrl')
    .addItem('지금 네이버 동기화', 'requestSyncNow')
    .addItem('네이버 예약 메일 지금 확인', 'readNaverMailNow')
    .addSeparator()
    .addItem('선택한 예약 되살리기 (노쇼·취소 → 확정)', 'restoreSelected')
    .addItem('선택한 예약 취소하기', 'cancelSelected')
    .addItem('선택한 예약 출석으로 바꾸기', 'attendSelected')
    .addSeparator()
    .addItem('기간 골라 실적 시트 만들기', 'createPeriodReportFromMenu')
    .addItem('이번 달 실적 지금 갱신', 'refreshMonthReportNow')
    .addItem('출석 없는 예약 자동취소 지금 정리', 'closePastDaysNow')
    .addItem('네이버 노쇼 자동 처리 켜기/끄기', 'toggleNaverNoShow')
    .addSeparator()
    .addItem('현장 화면 주소 새로 발급', 'rotateKioskToken')
    .addItem('동기화 키 새로 발급', 'rotateSyncKey')
    .addToUi();
}

function setupClubRoom() {
  ensureSheets_();
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty(PROPS.KIOSK_TOKEN)) props.setProperty(PROPS.KIOSK_TOKEN, newSecret_());
  if (!props.getProperty(PROPS.SYNC_KEY)) props.setProperty(PROPS.SYNC_KEY, newSecret_());
  installTriggers_();
  SpreadsheetApp.getUi().alert(
    '동아리실 초기 설정을 마쳤어요',
    '1) 시트(예약·출석자·동아리 목록)를 만들었어요.\n' +
      '2) 시작 ' + CLUB_CONFIG.autoCancelMinutes + '분이 지나도 출석하지 않은 예약은 자동취소하고, 이번 달 실적 시트를 한 시간마다 갱신해요. 달이 바뀌면 지난달 시트는 숨겨요.\n' +
      '3) 네이버 예약 알림 메일을 5분마다 읽어서, PC가 꺼져 있어도 확정·취소를 반영해요.\n\n' +
      '네이버 동기화 PC 설정(automation/config.json)의 syncKey에 넣을 값:\n' +
      props.getProperty(PROPS.SYNC_KEY) + '\n\n' +
      '현장 화면 주소는 메뉴 「현장 화면 주소 보기」에서 확인하세요.\n' +
      '두 값 모두 GitHub 등 공개된 곳에 올리지 마세요.',
    SpreadsheetApp.getUi().ButtonSet.OK
  );
}

function showKioskUrl() {
  const token = getRequiredProperty_(PROPS.KIOSK_TOKEN);
  const pageUrl = CLUB_CONFIG.kioskPageUrl;
  SpreadsheetApp.getUi().alert(
    '현장 화면 주소',
    pageUrl
      ? pageUrl + '?k=' + token + '\n\n현장 태블릿·PC에서 이 주소를 한 번 열면 기기에 저장돼요. 공개된 곳에 올리지 마세요.'
      : 'Code.gs 맨 위 CLUB_CONFIG.kioskPageUrl에 GitHub Pages 주소를 먼저 넣어 주세요.\n현장키: ' + token,
    SpreadsheetApp.getUi().ButtonSet.OK
  );
}

function rotateKioskToken() {
  const ui = SpreadsheetApp.getUi();
  const answer = ui.alert(
    '현장 화면 주소 새로 발급',
    '새로 발급하면 지금 열려 있는 현장 화면은 더 이상 작동하지 않아요. 계속할까요?',
    ui.ButtonSet.YES_NO
  );
  if (answer !== ui.Button.YES) return;
  PropertiesService.getScriptProperties().setProperty(PROPS.KIOSK_TOKEN, newSecret_());
  showKioskUrl();
}

// ───── 직원이 예약 상태 바꾸기(예약 시트에서 줄을 고르고 메뉴를 누른다) ─────

function restoreSelected() { changeSelected_('restore', '되살리기'); }
function cancelSelected() { changeSelected_('cancel', '취소하기'); }
function attendSelected() { changeSelected_('attend', '출석으로 바꾸기'); }

function changeSelected_(action, label) {
  const ui = SpreadsheetApp.getUi();
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();
  const range = sheet.getActiveRange();
  if (sheet.getName() !== SHEETS.RESERVATIONS || !range) {
    ui.alert('「' + SHEETS.RESERVATIONS + '」 시트에서 바꿀 예약 줄의 칸을 먼저 눌러 주세요.');
    return;
  }
  const first = range.getRow();
  const last = first + range.getNumRows() - 1;
  const picked = readTable_(SHEETS.RESERVATIONS, COLUMNS.reservations).rows.filter(function(row) {
    return row._row >= first && row._row <= last && row.id;
  });
  if (!picked.length) {
    ui.alert('예약이 있는 줄을 골라 주세요.');
    return;
  }
  if (picked.length > 20) {
    ui.alert('한 번에 20건까지만 바꿀 수 있어요. 지금 ' + picked.length + '건을 골랐어요.');
    return;
  }
  const answer = ui.alert(
    '선택한 예약 ' + label,
    picked.map(describeReservation_).join('\n') + '\n\n' + picked.length + '건을 바꿀까요? 네이버 예약은 바뀌지 않아요.',
    ui.ButtonSet.YES_NO
  );
  if (answer !== ui.Button.YES) return;
  // 확인 창이 떠 있는 동안 줄이 밀릴 수 있어서 줄 번호가 아니라 예약 ID로 바꾼다.
  const ids = picked.map(function(row) { return row.id; });
  const result = withLock_(function() { return changeStatus_(ids, action); });
  ui.alert(result.changed + '건을 바꿨어요.' + (result.problems.length ? '\n\n바꾸지 못한 예약:\n' + result.problems.join('\n') : ''));
}

function describeReservation_(row) {
  return row.date + ' ' + row.start + '~' + row.end + ' ' + roomLabel_(row.room) + ' ' +
    (cleanClubName_(row.clubName) || row.booker) + ' (' + row.status + ')';
}

function changeStatus_(ids, action) {
  const table = readTable_(SHEETS.RESERVATIONS, COLUMNS.reservations);
  const today = today_();
  const now = nowText_();
  const problems = [];
  let changed = 0;
  table.rows.forEach(function(row) {
    if (ids.indexOf(row.id) === -1) return;
    const fail = function(reason) { problems.push(describeReservation_(row) + ': ' + reason); };
    const changes = { updatedAt: now };
    if (row.naverNoShow === '대기' && action !== 'cancel') changes.naverNoShow = '안 함';

    if (action === 'cancel') {
      if (row.status === STATUS.CANCELLED) return fail('이미 취소된 예약이에요.');
      changes.status = STATUS.CANCELLED;
    } else {
      if (row.status === STATUS.ATTENDED) return fail('이미 출석한 예약이에요.');
      if (action === 'restore' && row.status === STATUS.CONFIRMED) return fail('이미 확정된 예약이에요.');
      // 취소됐던 칸에 그사이 다른 예약이 들어왔으면 되살리지 않는다.
      const clash = table.rows.filter(function(other) {
        return other !== row && other.room === row.room && other.date === row.date && isActive_(other) &&
          other.status !== STATUS.NO_SHOW &&
          toMinutes_(other.start) < toMinutes_(row.end) && toMinutes_(row.start) < toMinutes_(other.end);
      })[0];
      if (clash) return fail('같은 시간에 다른 예약(' + clash.start + '~' + clash.end + ')이 있어요.');
      if (action === 'attend' || row.checkedInAt) {
        changes.status = STATUS.ATTENDED;
        if (!row.checkedInAt) changes.checkedInAt = now;
      } else if (row.date < today) {
        return fail('지난 예약은 「출석으로 바꾸기」를 써 주세요.');
      } else {
        changes.status = STATUS.CONFIRMED;
        // 이 칸이 채워져 있으면 그날은 다시 자동취소하지 않는다(isAutoCancelDue_).
        if (!row.noShowAt) changes.noShowAt = now;
      }
    }
    writeRowChanges_(table, row, changes);
    changed += 1;
  });
  return { changed: changed, problems: problems };
}

// 시트 메뉴: 동기화 PC가 1분 안에 네이버를 읽도록 요청한다(동기화는 네이버에 로그인한 PC에서만 할 수 있다).
function requestSyncNow() {
  const props = PropertiesService.getScriptProperties();
  props.setProperty(PROPS.SYNC_REQUESTED_AT, nowText_());
  const last = props.getProperty(PROPS.LAST_SYNC_AT);
  SpreadsheetApp.getUi().alert(
    '네이버 동기화를 요청했어요',
    '동기화 PC가 1분 안에 요청을 받아 네이버 예약을 시트에 반영해요(1~2분 걸려요).\n' +
      '동기화 PC가 꺼져 있으면 켜진 뒤에 반영돼요.\n\n' +
      '마지막 동기화: ' + (last || '기록 없음'),
    SpreadsheetApp.getUi().ButtonSet.OK
  );
}

function isNaverNoShowOn_() {
  return PropertiesService.getScriptProperties().getProperty(PROPS.NAVER_NO_SHOW) === '켜짐';
}

function toggleNaverNoShow() {
  const ui = SpreadsheetApp.getUi();
  const on = isNaverNoShowOn_();
  const answer = ui.alert(
    '네이버 노쇼 자동 처리',
    '지금: ' + (on ? '켜짐' : '꺼짐') + '\n\n' +
      (on
        ? '끄면 시트에서만 자동취소되고 네이버는 그대로 둬요. 끌까요?'
        : '켜면 출석 없이 자동취소된 네이버 예약을 동기화 PC가 네이버에서도 노쇼 처리해요(예약자에게 노쇼 알림이 가요). 동기화 PC가 그날 밤에 켜져 있어야 해요. 켤까요?'),
    ui.ButtonSet.YES_NO
  );
  if (answer !== ui.Button.YES) return;
  PropertiesService.getScriptProperties().setProperty(PROPS.NAVER_NO_SHOW, on ? '꺼짐' : '켜짐');
  ui.alert('네이버 노쇼 자동 처리가 ' + (on ? '꺼졌어요.' : '켜졌어요.'));
}

function rotateSyncKey() {
  const ui = SpreadsheetApp.getUi();
  const answer = ui.alert(
    '동기화 키 새로 발급',
    '새로 발급하면 네이버 동기화 PC의 설정(automation/config.json)도 바꿔야 해요. 계속할까요?',
    ui.ButtonSet.YES_NO
  );
  if (answer !== ui.Button.YES) return;
  const key = newSecret_();
  PropertiesService.getScriptProperties().setProperty(PROPS.SYNC_KEY, key);
  ui.alert('새 동기화 키', key + '\n\n네이버 동기화 PC의 automation/config.json에 넣어 주세요.', ui.ButtonSet.OK);
}

function installTriggers_() {
  const handlers = ['closePastDaysTrigger', 'createLastMonthReportTrigger', 'refreshMonthReportTrigger', 'readNaverMailTrigger'];
  ScriptApp.getProjectTriggers().forEach(function(trigger) {
    if (handlers.indexOf(trigger.getHandlerFunction()) !== -1) ScriptApp.deleteTrigger(trigger);
  });
  ScriptApp.newTrigger('closePastDaysTrigger').timeBased().everyDays(1).atHour(0).create();
  ScriptApp.newTrigger('refreshMonthReportTrigger').timeBased().everyHours(1).create();
  ScriptApp.newTrigger('readNaverMailTrigger').timeBased().everyMinutes(5).create();
}

function closePastDaysTrigger() {
  withLock_(function() { return closePastDays_(); });
  refreshMonthReportTrigger();
}

function closePastDaysNow() {
  const result = withLock_(function() { return closePastDays_(); });
  SpreadsheetApp.getUi().alert('시작 ' + CLUB_CONFIG.autoCancelMinutes + '분이 지나도 출석하지 않은 ' + result.noShows + '건을 자동취소했어요.');
}

// ───────────────────────── 현장 시간표 화면 ─────────────────────────

function doGet() {
  return ContentService.createTextOutput('동아리실 서버가 동작 중이에요.').setMimeType(ContentService.MimeType.TEXT);
}

const KIOSK_ACTIONS = ['today', 'checkIn', 'walkIn', 'requestSync'];

// 현장 화면(index.html)의 요청. doPost가 부른다.
function kioskApi(token, action, payload) {
  requireKioskToken_(token);
  const data = payload || {};
  if (action === 'today') return kioskToday_();
  if (action === 'checkIn') return withLock_(function() { return checkIn_(data); });
  if (action === 'walkIn') return withLock_(function() { return walkIn_(data); });
  if (action === 'requestSync') return requestSyncFromKiosk_();
  throw new Error('지원하지 않는 요청입니다.');
}

function requireKioskToken_(token) {
  const stored = getRequiredProperty_(PROPS.KIOSK_TOKEN);
  if (str_(token) !== stored) throw new Error('현장 화면 주소가 바뀌었어요. 직원에게 문의해 주세요.');
}

// 현장 화면을 새로고침하면 동기화 PC에 네이버를 바로 읽어 달라고 요청한다.
// 이미 기다리는 요청이 있으면 그대로 둔다. 2분이 지나도 처리되지 않은 요청은 새 요청으로 바꾼다.
function requestSyncFromKiosk_() {
  const pending = syncState_().requestedAt;
  const pendingAge = pending ? Date.now() - new Date(pending.replace(' ', 'T') + '+09:00').getTime() : Infinity;
  if (pendingAge > 2 * 60 * 1000) {
    PropertiesService.getScriptProperties().setProperty(PROPS.SYNC_REQUESTED_AT, nowText_());
  }
  return { ok: true, sync: syncState_() };
}

function syncState_() {
  const props = PropertiesService.getScriptProperties();
  return {
    requestedAt: str_(props.getProperty(PROPS.SYNC_REQUESTED_AT)),
    lastSyncAt: str_(props.getProperty(PROPS.LAST_SYNC_AT))
  };
}

function kioskToday_() {
  const today = today_();
  const clubs = readClubs_();
  let table = readTable_(SHEETS.RESERVATIONS, COLUMNS.reservations);
  const nowMin = nowMinutes_();
  if (table.rows.some(function(row) { return isAutoCancelDue_(row, today, nowMin); })) {
    withLock_(function() { return closePastDays_(); });
    table = readTable_(SHEETS.RESERVATIONS, COLUMNS.reservations);
  }
  return {
    ok: true,
    date: today,
    nowMinutes: nowMinutes_(),
    config: publicConfig_(),
    sync: syncState_(),
    clubs: clubs.choices,
    reservations: table.rows
      .filter(function(row) { return row.date === today && isActive_(row); })
      .map(function(row) { return publicReservation_(row, clubs); })
  };
}

function publicConfig_() {
  return {
    title: CLUB_CONFIG.title,
    openTime: CLUB_CONFIG.openTime,
    closeTime: CLUB_CONFIG.closeTime,
    slotMinutes: CLUB_CONFIG.slotMinutes,
    rooms: CLUB_CONFIG.rooms.map(function(room) {
      return { id: room.id, label: room.label, maxHeadcount: room.maxHeadcount };
    })
  };
}

// 현장 화면에는 가린 이름(동아리명이 있으면 동아리명)과 시간·상태·활동 내용만 보낸다.
// 연락처·출석자 명단은 보내지 않는다.
function publicReservation_(row, clubs) {
  const club = clubs.resolve(row.clubName);
  return {
    id: row.id,
    room: row.room,
    start: row.start,
    end: row.end,
    status: row.status,
    source: row.source,
    booker: club || maskName_(row.booker),
    isClub: Boolean(club),
    kind: clubKind_(row),
    activity: str_(row.activity) || str_(row.purpose),
    headcount: Number(row.naverHeadcount) || 0,
    attendeeCount: Number(row.attendeeCount) || 0
  };
}

// 네이버에 적힌 값으로 개인인지 동아리인지 정한다. 모르면 빈칸을 주고 현장 화면이 묻는다.
function clubKind_(row) {
  const member = str_(row.clubMember);
  if (cleanClubName_(row.clubName) || /^해당/.test(member)) return '동아리';
  return /^비\s*해당/.test(member) ? '개인' : '';
}

// 네이버 '동아리명' 칸에 동아리가 아닌 답(없음, -, 해당 없음 등)을 쓴 경우는 버린다.
function cleanClubName_(value) {
  const name = str_(value).replace(/\s+/g, ' ').slice(0, 30);
  const bare = name.replace(/[\s.\-_()·]/g, '');
  if (!bare) return '';
  if (/^(x|o|없음|없습니다|해당없음|해당사항없음|비해당|비소속|무|미해당|none|na|null)$/i.test(bare)) return '';
  return name;
}

// ───── 동아리 이름 맞추기 ─────

// 띄어쓰기·기호·대소문자를 빼고 비교한다. '픽 앤 캐쳐'와 '픽앤캐쳐'는 같은 이름이다.
function clubKey_(value) {
  return cleanClubName_(value).toLowerCase().replace(/[^0-9a-z가-힣ㄱ-ㅎㅏ-ㅣ]/g, '');
}

function splitAliases_(value) {
  return str_(value).split(/[,，\n]/).map(function(name) { return name.trim(); }).filter(Boolean);
}

// choices: 현장 화면에서 고를 이름. resolve(적힌 이름): 대표 이름(목록에 없으면 적힌 그대로).
function readClubs_() {
  const table = readTable_(SHEETS.CLUBS, COLUMNS.clubs);
  const byKey = {};
  const add = function(value, name) {
    const key = clubKey_(value);
    if (key && !byKey[key]) byKey[key] = name;
  };
  const named = table.rows.filter(function(row) { return row.name && row.status !== CLUB_STATUS.MERGED; });
  const confirmed = named.filter(function(row) { return row.status !== CLUB_STATUS.CHECK; });
  // 직원이 확인한 이름과 '다르게 적은 이름'이 먼저다.
  confirmed.forEach(function(row) { add(row.name, row.name); });
  confirmed.forEach(function(row) {
    splitAliases_(row.aliases).forEach(function(alias) { add(alias, row.name); });
  });
  named.forEach(function(row) { add(row.name, row.name); });
  return {
    table: table,
    confirmed: confirmed,
    has: function(value) { return Boolean(byKey[clubKey_(value)]); },
    resolve: function(value) { return byKey[clubKey_(value)] || cleanClubName_(value); },
    choices: confirmed
      .filter(function(row) { return !row.status || row.status === CLUB_STATUS.USE; })
      .map(function(row) { return row.name; })
      .sort(function(a, b) { return a.localeCompare(b, 'ko'); })
  };
}

// 목록에 없는 이름을 '확인 필요'로 올리고, 다른 이름에 합쳐진 '확인 필요' 줄은 '합침'으로 바꾼다.
function updateClubList_(names) {
  const clubs = readClubs_();
  clubs.table.rows.forEach(function(row) {
    if (row.status !== CLUB_STATUS.CHECK || !row.name) return;
    const name = clubs.resolve(row.name);
    if (name !== row.name) writeRowChanges_(clubs.table, row, { status: CLUB_STATUS.MERGED, note: name });
  });
  const seen = {};
  const added = [];
  names.forEach(function(value) {
    const name = cleanClubName_(value);
    const key = clubKey_(name);
    if (!key || seen[key] || clubs.has(name)) return;
    seen[key] = true;
    added.push({ name: name, aliases: '', status: CLUB_STATUS.CHECK, note: similarClub_(key, clubs.confirmed) });
  });
  appendRows_(SHEETS.CLUBS, COLUMNS.clubs, added);
}

function similarClub_(key, rows) {
  const limit = key.length <= 3 ? 1 : 2;
  let best = '';
  let bestDistance = limit + 1;
  rows.forEach(function(row) {
    [row.name].concat(splitAliases_(row.aliases)).forEach(function(name) {
      const distance = editDistance_(key, clubKey_(name));
      if (distance < bestDistance && distance < key.length) {
        best = row.name;
        bestDistance = distance;
      }
    });
  });
  return best;
}

// 한 이름을 다른 이름으로 바꾸려면 몇 글자를 고쳐야 하는지.
function editDistance_(a, b) {
  let previous = [];
  for (let j = 0; j <= b.length; j += 1) previous.push(j);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current.push(Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)));
    }
    previous = current;
  }
  return previous[b.length];
}

function updateClubListFromReservations_() {
  updateClubList_(readTable_(SHEETS.RESERVATIONS, COLUMNS.reservations).rows.map(function(row) { return row.clubName; }));
}

function isActive_(row) {
  return row.status !== STATUS.CANCELLED && row.status !== STATUS.AUTO_CANCELLED;
}

function normalizeActivity_(value) {
  const activity = str_(value).replace(/\s+/g, ' ');
  if (!activity) throw new Error('활동 내용을 입력해 주세요.');
  if (activity.length > 100) throw new Error('활동 내용은 100자 안으로 적어 주세요.');
  return activity;
}

// 숫자만 남겨 확인하고 010-1234-5678 꼴로 맞춘다.
function normalizePhone_(value) {
  const digits = str_(value).replace(/\D/g, '');
  if (!digits) throw new Error('대표자 연락처를 입력해 주세요.');
  if (!/^(01\d{8,9}|02\d{7,8}|0[3-9]\d{8,9})$/.test(digits)) throw new Error('대표자 연락처를 다시 확인해 주세요.');
  const area = digits.indexOf('02') === 0 ? 2 : 3;
  return digits.slice(0, area) + '-' + digits.slice(area, -4) + '-' + digits.slice(-4);
}

// 현장에서 적은 대표자 이름·연락처와 동아리명. 개인이면 club은 빈칸이다.
function normalizeContact_(payload) {
  const name = str_(payload.booker).replace(/\s+/g, ' ');
  if (!name || name.length > 30) throw new Error('대표자 이름을 입력해 주세요.');
  const club = readClubs_().resolve(str_(payload.clubName).slice(0, 60));
  if (payload.isClub === true && !club) throw new Error('동아리명을 입력해 주세요.');
  return { name: name, club: payload.isClub === true ? club : '', phone: normalizePhone_(payload.phone) };
}

function checkIn_(payload) {
  const today = today_();
  const table = readTable_(SHEETS.RESERVATIONS, COLUMNS.reservations);
  const row = table.rows.filter(function(item) { return item.id === str_(payload.reservationId); })[0];
  if (!row) throw new Error('예약을 찾지 못했어요. 화면을 새로고침해 주세요.');
  if (row.date !== today) throw new Error('오늘 예약만 출석할 수 있어요.');
  if (row.status === STATUS.ATTENDED) throw new Error('이미 출석이 끝난 예약이에요.');
  if (isAutoCancelDue_(row, today, nowMinutes_())) {
    closePastDays_();
    throw new Error('시작 ' + CLUB_CONFIG.autoCancelMinutes + '분이 지나 자동취소된 예약이에요. 빈 시간에 바로 예약해 주세요.');
  }
  if (row.status !== STATUS.CONFIRMED) throw new Error(row.status + ' 처리된 예약이라 출석할 수 없어요.');
  const contact = normalizeContact_(payload);
  const activity = normalizeActivity_(payload.activity);
  if (payload.consent !== true) throw new Error('개인정보 수집·이용에 동의해 주세요.');
  const room = roomById_(row.room);
  const attendees = normalizeAttendees_(payload.attendees, room ? room.maxHeadcount : 20);

  const now = nowText_();
  appendAttendees_(row, attendees, now);
  const changes = {
    status: STATUS.ATTENDED,
    repName: contact.name,
    phone: contact.phone,
    activity: activity,
    attendeeCount: attendees.length,
    checkedInAt: now,
    updatedAt: now
  };
  // 네이버에 다르게 적혀 있어도 같은 동아리면 원래 적힌 이름을 그대로 둔다.
  if (contact.club !== readClubs_().resolve(row.clubName)) changes.clubName = contact.club;
  writeRowChanges_(table, row, changes);
  updateClubList_([contact.club]);
  return { ok: true, reservationId: row.id, attendeeCount: attendees.length };
}

function walkIn_(payload) {
  const today = today_();
  const room = roomById_(str_(payload.room));
  if (!room) throw new Error('방을 다시 골라 주세요.');
  const start = normTime_(payload.start);
  const end = normTime_(payload.end);
  const slot = CLUB_CONFIG.slotMinutes;
  const startMin = toMinutes_(start);
  const endMin = toMinutes_(end);
  if (!start || !end || startMin % slot !== 0 || endMin % slot !== 0) throw new Error('시간을 다시 골라 주세요.');
  if (startMin < toMinutes_(CLUB_CONFIG.openTime) || endMin > toMinutes_(CLUB_CONFIG.closeTime) || endMin <= startMin) {
    throw new Error('운영 시간(' + CLUB_CONFIG.openTime + '~' + CLUB_CONFIG.closeTime + ') 안에서 골라 주세요.');
  }
  if (startMin + slot <= nowMinutes_()) throw new Error('이미 지난 시간은 예약할 수 없어요.');
  const contact = normalizeContact_(payload);
  const activity = normalizeActivity_(payload.activity);
  if (payload.consent !== true) throw new Error('개인정보 수집·이용에 동의해 주세요.');
  const attendees = normalizeAttendees_(payload.attendees, room.maxHeadcount);

  // 시작 15분이 지난 예약은 먼저 자동취소해서 그 칸을 비운다.
  closePastDays_();
  const table = readTable_(SHEETS.RESERVATIONS, COLUMNS.reservations);
  const clash = table.rows.filter(function(row) {
    return row.room === room.id && row.date === today && isActive_(row) &&
      toMinutes_(row.start) < endMin && startMin < toMinutes_(row.end);
  })[0];
  if (clash) throw new Error(clash.start + '~' + clash.end + '에 이미 예약이 있어요. 다른 시간을 골라 주세요.');

  const now = nowText_();
  const row = {
    id: 'W' + Utilities.getUuid().replace(/-/g, '').slice(0, 12),
    source: SOURCE.WALK_IN,
    naverNo: '',
    room: room.id,
    date: today,
    start: start,
    end: end,
    booker: contact.name,
    phoneTail: contact.phone.slice(-4),
    repName: contact.name,
    phone: contact.phone,
    naverHeadcount: '',
    purpose: '',
    clubName: contact.club,
    clubMember: '',
    activity: activity,
    status: STATUS.ATTENDED,
    naverStatus: '',
    attendeeCount: attendees.length,
    checkedInAt: now,
    noShowAt: '',
    naverNoShow: '',
    naverNoShowAt: '',
    naverNoShowTries: '',
    naverNoShowNote: '',
    detailUrl: '',
    createdAt: now,
    updatedAt: now,
    lastSyncedAt: ''
  };
  appendRows_(SHEETS.RESERVATIONS, COLUMNS.reservations, [row]);
  appendAttendees_(row, attendees, now);
  updateClubList_([contact.club]);
  return { ok: true, reservationId: row.id, attendeeCount: attendees.length };
}

// 출석자는 성별과 연령대(초등·중등·고등·성인)만 받는다.
function normalizeAttendees_(value, maxCount) {
  const list = Array.isArray(value) ? value : [];
  if (list.length < 1) throw new Error('이용 인원을 1명 이상 입력해 주세요.');
  if (list.length > maxCount) throw new Error('이 방은 최대 ' + maxCount + '명까지 이용할 수 있어요.');
  return list.map(function(item, index) {
    const label = (index + 1) + '번째 사람의 ';
    const gender = str_(item && item.gender);
    const ageGroup = str_(item && item.ageGroup);
    if (GENDERS.indexOf(gender) === -1) throw new Error(label + '성별을 골라 주세요.');
    if (AGE_GROUPS.indexOf(ageGroup) === -1) throw new Error(label + '연령대를 골라 주세요.');
    return { name: '', gender: gender, age: '', ageGroup: ageGroup };
  });
}

function appendAttendees_(reservation, attendees, now) {
  appendRows_(SHEETS.ATTENDEES, COLUMNS.attendees, attendees.map(function(person) {
    return {
      reservationId: reservation.id,
      date: reservation.date,
      room: reservation.room,
      start: reservation.start,
      end: reservation.end,
      source: reservation.source,
      name: person.name,
      gender: person.gender,
      age: person.age,
      ageGroup: person.ageGroup,
      checkedInAt: now
    };
  }));
}

// 예전 출석 기록(나이 숫자)을 실적에서 새 연령대로 센다. 한국 학제 기준 만 나이로 어림한다.
function ageGroupFromAge_(age) {
  if (!Number.isFinite(age) || age < 1) return '';
  if (age <= 12) return AGE_GROUPS[0];
  if (age <= 15) return AGE_GROUPS[1];
  if (age <= 18) return AGE_GROUPS[2];
  return AGE_GROUPS[3];
}

function attendeeAgeGroup_(person) {
  if (AGE_GROUPS.indexOf(person.ageGroup) !== -1) return person.ageGroup;
  return ageGroupFromAge_(Number(person.age));
}

// ───────────────────────── 자동취소(노쇼) 정리 ─────────────────────────

// 시작하고 autoCancelMinutes(15분)가 지나도 출석 정보가 없는 확정 예약은 시트에서 '자동취소'가 된다.
// 지난 날짜도 마찬가지다. 네이버는 건드리지 않는다(네이버 노쇼 자동 처리를 켠 경우만 네이버 노쇼 대기에 올린다).
// 네이버의 '완료'는 다음 날 아침 저절로 바뀐 것이라 출석으로 치지 않는다. 출석은 현장 화면 입력으로만 판단한다.
function isAutoCancelDue_(row, today, nowMin) {
  if (row.status !== STATUS.CONFIRMED || !row.date) return false;
  if (row.date < today) return true;
  // 자동취소된 예약을 직원이 시트에서 '확정'으로 되살린 경우다. 그날은 다시 자동취소하지 않는다.
  if (row.noShowAt) return false;
  return row.date === today && nowMin >= toMinutes_(row.start) + CLUB_CONFIG.autoCancelMinutes;
}

function closePastDays_() {
  const today = today_();
  const nowMin = nowMinutes_();
  const table = readTable_(SHEETS.RESERVATIONS, COLUMNS.reservations);
  const now = nowText_();
  const naverNoShowOn = isNaverNoShowOn_();
  let noShows = 0;
  table.rows.forEach(function(row) {
    if (!isAutoCancelDue_(row, today, nowMin)) return;
    const isNaver = row.source === SOURCE.NAVER;
    const alreadyNoShowOnNaver = row.naverStatus === STATUS.NO_SHOW;
    writeRowChanges_(table, row, {
      status: STATUS.AUTO_CANCELLED,
      noShowAt: now,
      // 꺼져 있을 때 노쇼가 된 예약은 '안 함'으로 둬서, 나중에 켜도 지난 예약이 한꺼번에 처리되지 않게 한다.
      naverNoShow: isNaver ? (alreadyNoShowOnNaver ? '완료' : (naverNoShowOn ? '대기' : '안 함')) : '',
      naverNoShowAt: alreadyNoShowOnNaver ? now : '',
      updatedAt: now
    });
    noShows += 1;
  });
  return { ok: true, noShows: noShows };
}

// ───────────────────────── POST 요청 (현장 화면·동기화 PC) ─────────────────────────

// 현장 화면: { kioskToken, action: today|checkIn|walkIn|requestSync, payload }
// 동기화 PC: { key, action: syncStatus|syncNaver|naverNoShowResult, ... }
function doPost(e) {
  let result;
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (KIOSK_ACTIONS.indexOf(body.action) !== -1) {
      result = kioskApi(body.kioskToken, body.action, body.payload);
      return json_(result);
    }
    const stored = getRequiredProperty_(PROPS.SYNC_KEY);
    if (str_(body.key) !== stored) throw new Error('동기화 키가 맞지 않아요.');
    if (body.action === 'syncStatus') {
      result = syncStatus_();
    } else if (body.action === 'syncNaver') {
      result = withLock_(function() { return syncNaver_(body); });
      // 동아리 목록이나 실적 시트를 못 고쳐도 동기화는 끝난 것이다. 다음 차례에 다시 고친다.
      try {
        withLock_(updateClubListFromReservations_);
        refreshMonthReportTrigger();
      } catch (error) {
        console.error('동아리 목록·월별 실적 갱신 실패: ' + (error.message || error));
      }
    } else if (body.action === 'naverNoShowResult') {
      result = withLock_(function() { return applyNaverNoShowResults_(body); });
    } else {
      throw new Error('지원하지 않는 요청입니다.');
    }
  } catch (error) {
    result = { ok: false, error: error.message || String(error) };
  }
  return json_(result);
}

function json_(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(ContentService.MimeType.JSON);
}

// 동기화 PC가 1분마다 묻는다: 시트 메뉴에서 '지금 네이버 동기화'를 눌렀는지.
function syncStatus_() {
  return { ok: true, requestedAt: str_(PropertiesService.getScriptProperties().getProperty(PROPS.SYNC_REQUESTED_AT)) };
}

// 동기화를 마치면 기록을 남기고, 이번 동기화가 받은 요청이면 지운다(동기화 중에 새로 누른 요청은 남긴다).
function markSynced_(handledRequest) {
  const props = PropertiesService.getScriptProperties();
  props.setProperty(PROPS.LAST_SYNC_AT, nowText_());
  const requested = str_(props.getProperty(PROPS.SYNC_REQUESTED_AT));
  if (requested && requested === str_(handledRequest)) props.deleteProperty(PROPS.SYNC_REQUESTED_AT);
}

// body.reservations: [{ naverNo, status, productName, date, start, end, booker, phoneTail, headcount, purpose, clubName, clubMember, detailUrl }]
// body.handledRequest: 이번 동기화가 처리한 '지금 동기화' 요청 시각(syncStatus에서 받은 값)
// - 오늘 이후 예약: 확정·완료면 시트에 없을 때 새로 넣고, 있으면 바뀐 내용을 맞춘다.
// - 지난 예약: 새로 넣지 않는다(처음 설치할 때 지난 예약이 한꺼번에 노쇼되지 않게). 상태만 맞춘다.
// - 네이버에서 취소되면 출석 전 예약은 '취소'로 바꾼다.
// - 직원이 시트에서 고친 칸은 그대로 둔다. 그 뒤 네이버에서 그 값이 실제로 바뀌었을 때만 네이버 값으로 맞춘다.
function syncNaver_(body) {
  const today = today_();
  const items = Array.isArray(body.reservations) ? body.reservations.slice(0, 300) : [];
  const table = readTable_(SHEETS.RESERVATIONS, COLUMNS.reservations);
  const byNaverNo = {};
  table.rows.forEach(function(row) { if (row.naverNo) byNaverNo[row.naverNo] = row; });

  const now = nowText_();
  const summary = { created: 0, updated: 0, cancelled: 0, skipped: [] };
  const newRows = [];

  items.forEach(function(item) {
    const naverNo = str_(item.naverNo).replace(/\D/g, '');
    const naverStatus = normalizeNaverStatus_(item.status);
    const room = roomForProduct_(item.productName);
    const date = normDate_(item.date);
    const start = normTime_(item.start);
    const end = normTime_(item.end);
    if (!naverNo || !room || !date || !start || !end) {
      summary.skipped.push({ naverNo: naverNo, reason: !room ? '방을 알 수 없는 상품: ' + str_(item.productName) : '날짜·시간을 읽지 못함' });
      return;
    }
    const fields = {
      room: room.id,
      date: date,
      start: start,
      end: end,
      booker: str_(item.booker),
      phoneTail: str_(item.phoneTail).replace(/\D/g, '').slice(-4),
      naverHeadcount: Number(item.headcount) > 0 ? Number(item.headcount) : '',
      purpose: str_(item.purpose).slice(0, 200),
      clubName: str_(item.clubName).slice(0, 60),
      clubMember: str_(item.clubMember).slice(0, 30),
      detailUrl: str_(item.detailUrl),
      naverStatus: naverStatus,
      lastSyncedAt: now
    };

    const snapshot = {};
    NAVER_FIELDS.forEach(function(key) { snapshot[key] = String(fields[key]); });

    const existing = byNaverNo[naverNo];
    if (!existing) {
      const active = naverStatus === STATUS.CONFIRMED || naverStatus === '완료';
      if (!active || date < today) return;
      const row = Object.assign({
        id: 'N' + naverNo,
        source: SOURCE.NAVER,
        naverNo: naverNo,
        status: STATUS.CONFIRMED,
        activity: '',
        attendeeCount: '',
        checkedInAt: '',
        noShowAt: '',
        naverNoShow: '',
        naverNoShowAt: '',
        naverNoShowTries: '',
        naverNoShowNote: '',
        naverSnapshot: JSON.stringify(snapshot),
        createdAt: now,
        updatedAt: now
      }, fields);
      newRows.push(row);
      byNaverNo[naverNo] = row;
      summary.created += 1;
      return;
    }

    const changes = {};
    if (existing.naverStatus !== naverStatus) changes.naverStatus = naverStatus;
    if (existing.status === STATUS.CONFIRMED) {
      if (naverStatus === STATUS.CANCELLED) {
        // 이미 네이버 취소를 반영한 뒤 직원이 '확정'으로 되살린 예약은 다시 취소하지 않는다.
        if (existing.naverStatus !== STATUS.CANCELLED) {
          changes.status = STATUS.CANCELLED;
          summary.cancelled += 1;
        }
      } else if (date >= today) {
        const before = parseSnapshot_(existing.naverSnapshot);
        NAVER_FIELDS.forEach(function(key) {
          // 네이버에서 읽지 못한 값(빈칸)은 지난번 값을 그대로 기억한다.
          if (fields[key] === '') {
            if (before && before[key]) snapshot[key] = before[key];
            return;
          }
          const naverChanged = !before || before[key] !== String(fields[key]);
          if (naverChanged && String(existing[key]) !== String(fields[key])) changes[key] = fields[key];
        });
        const text = JSON.stringify(snapshot);
        if (existing.naverSnapshot !== text) changes.naverSnapshot = text;
      }
    }
    const missed = existing.status === STATUS.NO_SHOW || existing.status === STATUS.AUTO_CANCELLED;
    if (missed && existing.naverNoShow === '대기' && naverStatus === STATUS.NO_SHOW) {
      changes.naverNoShow = '완료';
      changes.naverNoShowAt = now;
    }
    // 바뀐 것이 없으면 시트에 쓰지 않는다(쓰기 횟수를 줄이려고).
    if (!Object.keys(changes).length) return;
    const onlySnapshot = Object.keys(changes).every(function(key) { return key === 'naverSnapshot'; });
    if (onlySnapshot) {
      writeRowChanges_(table, existing, changes);
      return;
    }
    changes.updatedAt = now;
    changes.lastSyncedAt = now;
    if (changes.status !== STATUS.CANCELLED) summary.updated += 1;
    writeRowChanges_(table, existing, changes);
  });

  if (newRows.length) appendRows_(SHEETS.RESERVATIONS, COLUMNS.reservations, newRows);
  const closed = closePastDays_();
  // 메일로 읽은 것은 네이버를 직접 확인한 것이 아니므로 동기화 시각을 남기지 않는다.
  if (!body.fromMail) markSynced_(body.handledRequest);
  return {
    ok: true,
    created: summary.created,
    updated: summary.updated,
    cancelled: summary.cancelled,
    noShows: closed.noShows,
    skipped: summary.skipped,
    noShowQueue: naverNoShowQueue_()
  };
}

// 네이버에서 읽어 시트에 넣는 칸.
const NAVER_FIELDS = ['room', 'date', 'start', 'end', 'booker', 'phoneTail', 'naverHeadcount', 'purpose', 'clubName', 'clubMember', 'detailUrl'];

function parseSnapshot_(text) {
  try {
    const value = JSON.parse(str_(text));
    return value && typeof value === 'object' ? value : null;
  } catch (error) {
    return null;
  }
}

// 네이버에서 노쇼 처리해야 할 예약(최근 며칠 것만, 한 번에 10건).
function naverNoShowQueue_() {
  if (!isNaverNoShowOn_()) return [];
  const table = readTable_(SHEETS.RESERVATIONS, COLUMNS.reservations);
  const oldest = addDays_(today_(), -CLUB_CONFIG.naverNoShowMaxDays);
  const now = nowText_();
  const queue = [];
  table.rows.forEach(function(row) {
    if (row.naverNoShow !== '대기') return;
    // 직원이 시트에서 되살리거나 출석한 예약은 네이버에서 노쇼 처리하지 않는다.
    if (row.status !== STATUS.AUTO_CANCELLED && row.status !== STATUS.NO_SHOW) return;
    if (row.naverStatus === '완료') {
      writeRowChanges_(table, row, {
        naverNoShow: '실패',
        naverNoShowNote: '네이버가 이미 자동으로 완료 처리해 노쇼로 바꿀 수 없어요',
        updatedAt: now
      });
      return;
    }
    if (row.date < oldest) {
      writeRowChanges_(table, row, {
        naverNoShow: '실패',
        naverNoShowNote: CLUB_CONFIG.naverNoShowMaxDays + '일이 지나 자동 처리하지 않음 · 네이버에서 직접 처리해 주세요',
        updatedAt: now
      });
      return;
    }
    if (queue.length < 10 && row.detailUrl) {
      queue.push({ id: row.id, naverNo: row.naverNo, detailUrl: row.detailUrl, date: row.date, start: row.start, end: row.end, room: row.room });
    }
  });
  return queue;
}

// body.results: [{ id, ok, note }]
function applyNaverNoShowResults_(body) {
  const results = Array.isArray(body.results) ? body.results : [];
  const table = readTable_(SHEETS.RESERVATIONS, COLUMNS.reservations);
  const byId = {};
  table.rows.forEach(function(row) { byId[row.id] = row; });
  const now = nowText_();
  let done = 0;
  let failed = 0;
  results.forEach(function(result) {
    const row = byId[str_(result.id)];
    if (!row || row.naverNoShow !== '대기') return;
    if (result.ok === true) {
      writeRowChanges_(table, row, { naverNoShow: '완료', naverNoShowAt: now, naverNoShowNote: '', updatedAt: now });
      done += 1;
      return;
    }
    const tries = (Number(row.naverNoShowTries) || 0) + 1;
    const giveUp = tries >= CLUB_CONFIG.naverNoShowMaxTries;
    writeRowChanges_(table, row, {
      naverNoShowTries: tries,
      naverNoShow: giveUp ? '실패' : '대기',
      naverNoShowNote: str_(result.note).slice(0, 200) + (giveUp ? ' · 네이버에서 직접 처리해 주세요' : ''),
      updatedAt: now
    });
    failed += 1;
  });
  return { ok: true, done: done, failed: failed };
}

// ───────────────────────── 네이버 예약 알림 메일 ─────────────────────────
// 동기화 PC가 꺼져 있어도 확정·취소를 반영하려고, 이 구글 계정의 Gmail로 오는 네이버 예약 알림을 읽는다.
// - 확정 메일: 시트에 없는 예약만 새로 넣는다. 이미 있으면 PC가 네이버에서 직접 읽은 값을 그대로 둔다.
// - 취소 메일: 시트에 있는 예약을 취소로 바꾼다.
// - 접수 메일: 아직 확정 전이라 넣지 않는다.
// 메일은 읽기만 하고 지우거나 보내지 않는다. 같은 메일을 다시 읽어도 결과는 같다.

// 네이버에서 오는 다른 메일까지 열면 느려서, 보낸 사람 이름이 '네이버 예약'인 것만 찾는다.
const NAVER_MAIL_QUERY = 'from:"네이버 예약"';
const NAVER_MAIL_SENDER = /@([a-z0-9-]+\.)*(naver|navercorp)\.com$/i;
const NAVER_MAIL_FIRST_DAYS = 7;
const NAVER_MAIL_PAGE = 100;
const NAVER_MAIL_MAX_PAGES = 5;

function readNaverMailTrigger() {
  const props = PropertiesService.getScriptProperties();
  const until = Number(props.getProperty(PROPS.MAIL_READ_UNTIL)) || 0;
  const startedAt = Date.now();
  // 늦게 도착하는 메일을 놓치지 않게 한 시간을 겹쳐 읽는다.
  const since = until ? until - 60 * 60 * 1000 : startedAt - NAVER_MAIL_FIRST_DAYS * 86400000;
  const result = readNaverMail_(since);
  props.setProperty(PROPS.MAIL_READ_UNTIL, String(startedAt));
  return result;
}

function readNaverMailNow() {
  const result = readNaverMail_(Date.now() - NAVER_MAIL_FIRST_DAYS * 86400000);
  SpreadsheetApp.getUi().alert(
    '네이버 예약 메일 확인',
    '최근 ' + NAVER_MAIL_FIRST_DAYS + '일 동안 온 동아리실 예약 메일 ' + result.mails + '통을 읽었어요.\n' +
      '새 예약 ' + result.created + '건, 취소 ' + result.cancelled + '건을 반영했어요.' +
      (result.unreadable ? '\n내용을 읽지 못한 메일이 ' + result.unreadable + '통 있어요.' : '') +
      (result.rejected ? '\n보낸 주소가 네이버가 아니어서 쓰지 않은 메일이 ' + result.rejected + '통 있어요.' : '') +
      (result.mails ? '' : '\n\n네이버 알림을 받는 Gmail이 이 시트를 만든 구글 계정인지 확인해 주세요.'),
    SpreadsheetApp.getUi().ButtonSet.OK
  );
}

function readNaverMail_(since) {
  const summary = { mails: 0, unreadable: 0, rejected: 0, created: 0, cancelled: 0 };
  const found = [];
  naverMessagesSince_(since).forEach(function(message) {
    const text = mailText_(message.getBody());
    if (text.indexOf('예약번호') === -1 || text.indexOf('[동아리실]') === -1) return;
    const address = str_(message.getFrom()).replace(/^.*<|>.*$/g, '').trim();
    if (!NAVER_MAIL_SENDER.test(address)) {
      summary.rejected += 1;
      return;
    }
    summary.mails += 1;
    const item = parseNaverMail_(text);
    if (item) found.push({ at: message.getDate().getTime(), item: item });
    else summary.unreadable += 1;
  });

  // 예약마다 가장 나중 메일만 쓴다.
  const latest = {};
  found.sort(function(a, b) { return a.at - b.at; }).forEach(function(entry) {
    if (entry.item.status !== '접수') latest[entry.item.naverNo] = entry.item;
  });
  const numbers = Object.keys(latest);
  if (!numbers.length) return summary;

  return withLock_(function() {
    const known = {};
    readTable_(SHEETS.RESERVATIONS, COLUMNS.reservations).rows.forEach(function(row) { known[row.naverNo] = true; });
    const items = numbers.map(function(no) { return latest[no]; }).filter(function(item) {
      return item.status === STATUS.CANCELLED ? known[item.naverNo] : !known[item.naverNo];
    });
    // 한 번에 받는 양(300건)을 넘지 않게 나눈다.
    for (let i = 0; i < items.length; i += 300) {
      const result = syncNaver_({ reservations: items.slice(i, i + 300), fromMail: true });
      summary.created += result.created;
      summary.cancelled += result.cancelled;
    }
    return summary;
  });
}

function naverMessagesSince_(since) {
  const query = NAVER_MAIL_QUERY + ' after:' + Math.floor(since / 1000);
  const messages = [];
  for (let page = 0; page < NAVER_MAIL_MAX_PAGES; page += 1) {
    const threads = GmailApp.search(query, page * NAVER_MAIL_PAGE, NAVER_MAIL_PAGE);
    // 제목이 같은 메일은 한 묶음으로 오므로 묶음 안의 메일을 모두 본다.
    // 한 통씩 부르면 느리므로 한꺼번에 가져온다.
    GmailApp.getMessagesForThreads(threads).forEach(function(threadMessages) {
      threadMessages.forEach(function(message) {
        if (message.getDate().getTime() >= since) messages.push(message);
      });
    });
    if (threads.length < NAVER_MAIL_PAGE) break;
  }
  return messages;
}

function mailText_(html) {
  return str_(html)
    .replace(/<(style|script|title)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#(\d+);/g, function(match, code) { return String.fromCharCode(Number(code)); })
    .replace(/&#x([0-9a-f]+);/gi, function(match, code) { return String.fromCharCode(parseInt(code, 16)); })
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');
}

// 메일 글자 → { naverNo, status: 접수|확정|취소, productName, date, start, end, booker }. 읽지 못하면 null.
function parseNaverMail_(text) {
  const pick = function(pattern) { return (text.match(pattern) || [])[1] || ''; };
  // 제목 문장으로 판단한다. 접수 메일 아래쪽에도 '예약 확정'이라는 말이 있어 조사까지 맞춘다.
  const status = /예약이 ?접수/.test(text) ? '접수'
    : /예약[을이] ?취소/.test(text) ? STATUS.CANCELLED
    : /예약이 ?확정/.test(text) ? STATUS.CONFIRMED : '';
  const naverNo = pick(/예약번호 ?(\d{6,})/);
  const productName = pick(/예약상품 ?(.+?) ?이용일시/);
  const when = text.match(/이용일시 ?(\d{4})\. ?(\d{1,2})\. ?(\d{1,2})\.? ?\(.\) ?(오전|오후) ?(\d{1,2}):(\d{2}) ?~ ?(오전|오후)? ?(\d{1,2}):(\d{2})/);
  if (!status || !naverNo || !productName || !when) return null;
  const time = function(period, hour, minute) {
    return pad2_((Number(hour) % 12) + (period === '오후' ? 12 : 0)) + ':' + minute;
  };
  return {
    naverNo: naverNo,
    status: status,
    productName: productName,
    date: when[1] + '-' + pad2_(Number(when[2])) + '-' + pad2_(Number(when[3])),
    start: time(when[4], when[5], when[6]),
    end: time(when[7] || when[4], when[8], when[9]),
    booker: pick(/예약자명 ?(\S+?) ?님/)
  };
}

function normalizeNaverStatus_(value) {
  const status = str_(value).replace(/\s+/g, '');
  if (status.indexOf('취소') !== -1) return STATUS.CANCELLED;
  if (status.indexOf('노쇼') !== -1) return STATUS.NO_SHOW;
  if (status.indexOf('완료') !== -1) return '완료';
  if (status.indexOf('확정') !== -1) return STATUS.CONFIRMED;
  if (status.indexOf('신청') !== -1) return '신청';
  return status;
}

function roomForProduct_(productName) {
  const name = str_(productName);
  return CLUB_CONFIG.rooms.filter(function(room) {
    return new RegExp(room.pattern, 'i').test(name);
  })[0] || null;
}

function roomById_(id) {
  return CLUB_CONFIG.rooms.filter(function(room) { return room.id === id; })[0] || null;
}

// 직원이 시트에 'Joy 1'처럼 적어도 방을 알아본다.
function normRoom_(value) {
  const room = roomForProduct_(value);
  return room ? room.id : str_(value);
}

function roomLabel_(id) {
  const room = roomById_(id);
  return room ? room.label : id;
}

// ───────────────────────── 실적 시트 ─────────────────────────
// 이 파일 안에 시트로 만든다.
// - 월별: '실적 2026-12'. 저절로 만들고 갱신한다. 달이 바뀌면 새 시트를 만들고 지난달 시트는 숨긴다.
// - 기간: '실적 2026-12-01~2026-12-15'. 직원이 메뉴에서 기간을 골라 만든다.

const MONTH_REPORT_NAME = /^실적 \d{4}-\d{2}$/;
// 달이 바뀐 뒤에도 이 날짜까지는 지난달 시트를 함께 고친다(직원이 지난 예약을 늦게 고치는 경우).
const LAST_MONTH_REFRESH_DAYS = 7;

function createPeriodReportFromMenu() {
  const ui = SpreadsheetApp.getUi();
  const first = ui.prompt('기간 골라 실적 시트 만들기', '시작일을 입력해 주세요 (예: 2026-12-01)', ui.ButtonSet.OK_CANCEL);
  if (first.getSelectedButton() !== ui.Button.OK) return;
  const second = ui.prompt('기간 골라 실적 시트 만들기', '종료일을 입력해 주세요 (예: 2026-12-31)', ui.ButtonSet.OK_CANCEL);
  if (second.getSelectedButton() !== ui.Button.OK) return;
  let name;
  try {
    name = createPeriodReport_(first.getResponseText(), second.getResponseText());
  } catch (error) {
    ui.alert(error.message || String(error));
    return;
  }
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  sheet.showSheet();
  sheet.activate();
  ui.alert('「' + name + '」 시트를 만들었어요.');
}

function createPeriodReport_(startInput, endInput) {
  const start = normDate_(startInput);
  const end = normDate_(endInput);
  if (!start || !end || end < start) throw new Error('시작일과 종료일을 YYYY-MM-DD 형식으로 입력해 주세요.');
  if (datesBetween_(start, end).length > 366) throw new Error('기간은 최대 366일까지 고를 수 있어요.');
  const name = '실적 ' + start + '~' + end;
  withLock_(function() {
    closePastDays_();
    writeReportSheet_(name, start, end);
  });
  return name;
}

function refreshMonthReportNow() {
  const name = refreshMonthReportTrigger();
  SpreadsheetApp.getUi().alert('「' + name + '」 시트를 갱신했어요.');
}

function refreshMonthReportTrigger() {
  return withLock_(function() { return refreshMonthReport_(); });
}

// 예전 버전이 매달 1일에 걸어 둔 트리거가 부르는 이름이다. 초기 설정을 다시 하면 그 트리거는 없어진다.
function createLastMonthReportTrigger() {
  refreshMonthReportTrigger();
}

function refreshMonthReport_() {
  const today = today_();
  const month = today.slice(0, 7);
  const name = '실적 ' + month;
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  const isNewMonth = !spreadsheet.getSheetByName(name);

  const last = lastMonthRange_(today);
  const lastName = '실적 ' + last.start.slice(0, 7);
  if (spreadsheet.getSheetByName(lastName) && (isNewMonth || Number(today.slice(8)) <= LAST_MONTH_REFRESH_DAYS)) {
    writeReportSheet_(lastName, last.start, last.end);
  }
  writeReportSheet_(name, month + '-01', today);

  // 달이 바뀐 때 한 번만 숨긴다. 직원이 나중에 숨김을 풀면 그대로 둔다.
  if (isNewMonth) {
    spreadsheet.getSheets().forEach(function(sheet) {
      if (sheet.getName() !== name && MONTH_REPORT_NAME.test(sheet.getName())) sheet.hideSheet();
    });
  }
  return name;
}

function lastMonthRange_(today) {
  const end = addDays_(today.slice(0, 7) + '-01', -1);
  return { start: end.slice(0, 7) + '-01', end: end };
}

// 한 시트에 요약, 일별, 예약 목록, 출석자 명단을 위에서 아래로 쓴다. 같은 이름의 시트가 있으면 새로 고쳐 쓴다.
function writeReportSheet_(name, start, end) {
  const report = buildReportData_(
    readTable_(SHEETS.RESERVATIONS, COLUMNS.reservations).rows,
    readTable_(SHEETS.ATTENDEES, COLUMNS.attendees).rows,
    start,
    end,
    readClubs_().resolve
  );
  const sections = [
    { title: '요약', values: report.summary, numbers: true },
    { title: '일별', values: report.daily, numbers: true },
    { title: '예약 목록', values: report.reservations },
    { title: '출석자 명단', values: report.attendees }
  ];
  const width = Math.max.apply(null, sections.map(function(section) { return section.values[0].length; }));
  const lines = [['동아리실 ' + name], ['기간 ' + start + ' ~ ' + end + ' · 마지막 갱신 ' + nowText_().slice(0, 16)]];
  sections.forEach(function(section) {
    lines.push([], [section.title]);
    section.headerRow = lines.length + 1;
    section.values.forEach(function(line) { lines.push(line); });
  });
  const values = lines.map(function(line) {
    const full = line.slice();
    while (full.length < width) full.push('');
    return full;
  });

  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = spreadsheet.getSheetByName(name) || spreadsheet.insertSheet(name, spreadsheet.getSheets().length);
  sheet.clear();
  if (values.length > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), values.length - sheet.getMaxRows());

  // 날짜·시간이 날짜 값으로 바뀌지 않게 글자로 두고, 건수·인원만 숫자로 둬서 더할 수 있게 한다.
  sheet.getRange(1, 1, values.length, width).setNumberFormat('@');
  sections.forEach(function(section) {
    if (section.numbers) {
      sheet.getRange(section.headerRow + 1, 2, section.values.length - 1, section.values[0].length - 1).setNumberFormat('General');
    }
  });
  sheet.getRange(1, 1, values.length, width).setValues(values);
  sheet.getRange(1, 1).setFontWeight('bold').setFontSize(14);
  sections.forEach(function(section) {
    sheet.getRange(section.headerRow - 1, 1).setFontWeight('bold').setFontSize(12);
    sheet.getRange(section.headerRow, 1, 1, section.values[0].length).setFontWeight('bold').setBackground('#e8f0fe');
  });
}

function bucketHeaders_() {
  const headers = [];
  AGE_GROUPS.forEach(function(group) {
    GENDERS.forEach(function(gender) { headers.push(group + '(' + gender + ')'); });
  });
  return headers;
}

function emptyBuckets_() {
  return bucketHeaders_().map(function() { return 0; });
}

function addToBuckets_(buckets, person) {
  const group = AGE_GROUPS.indexOf(attendeeAgeGroup_(person));
  const gender = GENDERS.indexOf(person.gender);
  if (group >= 0 && gender >= 0) buckets[group * GENDERS.length + gender] += 1;
}

// 시트에 쓸 2차원 배열(머리글 포함)을 만든다. 계산만 하고 시트는 건드리지 않는다.
function buildReportData_(reservations, attendees, start, end, clubNameOf) {
  const inRange = function(row) { return row.date >= start && row.date <= end; };
  const resRows = reservations.filter(inRange);
  // 출석한 뒤 취소한 예약의 이용자는 세지 않는다.
  const dropped = {};
  reservations.forEach(function(row) { if (!isActive_(row)) dropped[row.id] = true; });
  const people = attendees.filter(function(row) { return inRange(row) && !dropped[row.reservationId]; });
  const buckets = bucketHeaders_();

  // '노쇼'에는 시작 15분 뒤 자동취소된 예약도 센다. '취소'는 네이버에서 직접 취소한 예약이다.
  const isMissed = function(r) { return r.status === STATUS.NO_SHOW || r.status === STATUS.AUTO_CANCELLED; };
  const summaryHeader = ['방', '네이버 예약', '현장 예약', '출석', '노쇼', '취소', '진행 중', '출석률', '이용 인원'].concat(buckets);
  const summaryRow = function(label, roomRes, roomPeople) {
    const count = function(test) { return roomRes.filter(test).length; };
    const attended = count(function(r) { return r.status === STATUS.ATTENDED; });
    const noShow = count(isMissed);
    const counts = emptyBuckets_();
    roomPeople.forEach(function(person) { addToBuckets_(counts, person); });
    return [
      label,
      count(function(r) { return r.source === SOURCE.NAVER && r.status !== STATUS.CANCELLED; }),
      count(function(r) { return r.source === SOURCE.WALK_IN; }),
      attended,
      noShow,
      count(function(r) { return r.status === STATUS.CANCELLED; }),
      count(function(r) { return r.status === STATUS.CONFIRMED; }),
      attended + noShow ? Math.round((attended / (attended + noShow)) * 1000) / 10 + '%' : '-',
      roomPeople.length
    ].concat(counts);
  };
  const summary = [summaryHeader];
  CLUB_CONFIG.rooms.forEach(function(room) {
    summary.push(summaryRow(
      room.label,
      resRows.filter(function(r) { return r.room === room.id; }),
      people.filter(function(p) { return p.room === room.id; })
    ));
  });
  summary.push(summaryRow('합계', resRows, people));

  const daily = [['날짜', '출석 건수', '노쇼', '이용 인원'].concat(buckets)];
  datesBetween_(start, end).forEach(function(date) {
    const dayRes = resRows.filter(function(r) { return r.date === date; });
    const dayPeople = people.filter(function(p) { return p.date === date; });
    const counts = emptyBuckets_();
    dayPeople.forEach(function(person) { addToBuckets_(counts, person); });
    daily.push([
      date,
      dayRes.filter(function(r) { return r.status === STATUS.ATTENDED; }).length,
      dayRes.filter(isMissed).length,
      dayPeople.length
    ].concat(counts));
  });

  const sortByTime = function(a, b) {
    return (a.date + a.start + a.room).localeCompare(b.date + b.start + b.room);
  };
  const reservationTable = [['날짜', '시작', '종료', '방', '출처', '예약자', '동아리명', '활동 내용', '상태', '출석 인원', '네이버 예약번호', '네이버 노쇼']];
  resRows.slice().sort(sortByTime).forEach(function(r) {
    reservationTable.push([
      r.date, r.start, r.end, roomLabel_(r.room), r.source, r.booker, clubNameOf(r.clubName),
      r.activity || r.purpose, r.status, r.attendeeCount || 0, r.naverNo, r.naverNoShow
    ]);
  });

  const attendeeTable = [['날짜', '시작', '종료', '방', '출처', '성별', '연령대', '출석 시각']];
  people.slice().sort(sortByTime).forEach(function(p) {
    attendeeTable.push([p.date, p.start, p.end, roomLabel_(p.room), p.source, p.gender, attendeeAgeGroup_(p), p.checkedInAt]);
  });

  return { summary: summary, daily: daily, reservations: reservationTable, attendees: attendeeTable };
}

// ───────────────────────── 시트 읽기·쓰기 ─────────────────────────

function ensureSheets_() {
  getSheet_(SHEETS.RESERVATIONS, COLUMNS.reservations);
  getSheet_(SHEETS.ATTENDEES, COLUMNS.attendees);
  getSheet_(SHEETS.CLUBS, COLUMNS.clubs);
}

// 날짜·시간이 자동으로 날짜 값으로 바뀌지 않게 모든 칸을 '일반 텍스트'로 둔다.
function getSheet_(name, columns) {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = spreadsheet.getSheetByName(name);
  if (!sheet) {
    sheet = spreadsheet.insertSheet(name);
    sheet.getRange(1, 1, sheet.getMaxRows(), columns.length).setNumberFormat('@');
  }
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, columns.length).setValues([columns.map(function(column) { return column[1]; })]);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, columns.length).setFontWeight('bold').setBackground('#e8f0fe');
    return sheet;
  }
  addMissingColumns_(sheet, columns);
  return sheet;
}

// 새로 생긴 열(동아리명·활동 내용 등)이 이미 쓰던 시트에 없으면 맨 오른쪽에 머리글을 붙인다.
function addMissingColumns_(sheet, columns) {
  const width = Math.max(sheet.getLastColumn(), 1);
  const header = sheet.getRange(1, 1, 1, width).getValues()[0].map(function(value) { return str_(value); });
  const missing = columns.map(function(column) { return column[1]; }).filter(function(name) {
    return header.indexOf(name) === -1;
  });
  if (!missing.length) return;
  if (width + missing.length > sheet.getMaxColumns()) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), width + missing.length - sheet.getMaxColumns());
  }
  const range = sheet.getRange(1, width + 1, 1, missing.length);
  range.setValues([missing]).setFontWeight('bold').setBackground('#e8f0fe');
  sheet.getRange(1, width + 1, sheet.getMaxRows(), missing.length).setNumberFormat('@');
}

// 머리글 이름으로 열을 찾는다(직원이 열 순서를 바꿔도 읽을 수 있게).
function readTable_(name, columns) {
  const sheet = getSheet_(name, columns);
  const values = sheet.getDataRange().getValues();
  const header = (values[0] || []).map(function(value) { return str_(value); });
  const index = {};
  columns.forEach(function(column) { index[column[0]] = header.indexOf(column[1]); });
  const rows = [];
  for (let r = 1; r < values.length; r += 1) {
    const raw = values[r];
    if (!raw.some(function(value) { return str_(value) !== ''; })) continue;
    const row = { _row: r + 1 };
    columns.forEach(function(column) {
      const key = column[0];
      const value = index[key] >= 0 ? raw[index[key]] : '';
      if (key === 'date' || key === 'startDate' || key === 'endDate') row[key] = normDate_(value);
      else if (key === 'start' || key === 'end') row[key] = normTime_(value);
      else if (key === 'room') row[key] = normRoom_(value);
      else row[key] = value instanceof Date ? Utilities.formatDate(value, TZ, 'yyyy-MM-dd HH:mm:ss') : str_(value);
    });
    rows.push(row);
  }
  return { sheet: sheet, columns: columns, index: index, rows: rows };
}

function writeRowChanges_(table, row, changes) {
  Object.keys(changes).forEach(function(key) {
    const column = table.index[key];
    if (column === undefined || column < 0) return;
    if (String(row[key]) === String(changes[key])) return;
    table.sheet.getRange(row._row, column + 1).setValue(changes[key]);
    row[key] = changes[key];
  });
}

function appendRows_(name, columns, objects) {
  if (!objects.length) return;
  const sheet = getSheet_(name, columns);
  const header = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), columns.length)).getValues()[0]
    .map(function(value) { return str_(value); });
  const width = header.length;
  const values = objects.map(function(obj) {
    const line = [];
    for (let c = 0; c < width; c += 1) line.push('');
    columns.forEach(function(column) {
      const at = header.indexOf(column[1]);
      if (at >= 0) line[at] = obj[column[0]] === undefined || obj[column[0]] === null ? '' : obj[column[0]];
    });
    return line;
  });
  const firstRow = sheet.getLastRow() + 1;
  const needed = firstRow + values.length - 1;
  if (needed > sheet.getMaxRows()) {
    const add = needed - sheet.getMaxRows() + 500;
    sheet.insertRowsAfter(sheet.getMaxRows(), add);
  }
  const range = sheet.getRange(firstRow, 1, values.length, width);
  range.setNumberFormat('@');
  range.setValues(values);
}

// ───────────────────────── 공통 ─────────────────────────

function withLock_(callback) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    return callback();
  } finally {
    lock.releaseLock();
  }
}

function getRequiredProperty_(key) {
  const value = str_(PropertiesService.getScriptProperties().getProperty(key));
  if (!value) throw new Error('아직 초기 설정을 하지 않았어요. 시트 메뉴 「동아리실 관리 → 초기 설정」을 먼저 실행해 주세요.');
  return value;
}

function newSecret_() {
  return Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
}

function maskName_(value) {
  const name = str_(value);
  if (!name) return '';
  if (name.indexOf('*') !== -1) return name;
  if (name.length === 1) return name;
  if (name.length === 2) return name.charAt(0) + '*';
  return name.charAt(0) + '*'.repeat(name.length - 2) + name.charAt(name.length - 1);
}

function today_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
}

function nowText_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');
}

function nowMinutes_() {
  return toMinutes_(Utilities.formatDate(new Date(), TZ, 'HH:mm'));
}

function toMinutes_(time) {
  const match = str_(time).match(/^(\d{1,2}):(\d{2})/);
  return match ? Number(match[1]) * 60 + Number(match[2]) : NaN;
}

function normDate_(value) {
  if (value instanceof Date) return Utilities.formatDate(value, TZ, 'yyyy-MM-dd');
  const match = str_(value).match(/^(\d{4})[-.\/]\s*(\d{1,2})[-.\/]\s*(\d{1,2})/);
  return match ? match[1] + '-' + pad2_(match[2]) + '-' + pad2_(match[3]) : '';
}

function normTime_(value) {
  if (value instanceof Date) return Utilities.formatDate(value, TZ, 'HH:mm');
  const match = str_(value).match(/^(\d{1,2}):(\d{2})/);
  if (!match || Number(match[1]) > 24 || Number(match[2]) > 59) return '';
  return pad2_(match[1]) + ':' + match[2];
}

function addDays_(date, days) {
  const parts = date.split('-').map(Number);
  const value = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + days));
  return value.getUTCFullYear() + '-' + pad2_(value.getUTCMonth() + 1) + '-' + pad2_(value.getUTCDate());
}

function datesBetween_(start, end) {
  const dates = [];
  for (let date = start; date <= end && dates.length <= 400; date = addDays_(date, 1)) dates.push(date);
  return dates;
}

function pad2_(value) {
  return String(value).padStart(2, '0');
}

function str_(value) {
  return value === undefined || value === null ? '' : String(value).trim();
}
