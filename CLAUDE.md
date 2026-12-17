# 동아리실 예약·출석 관리 (JoyRoomRes) — 작업 메모

사용자에게는 한국어로, 쉬운 말로 답한다. 구조와 설정 절차는 `README.md`에 있다.

## 지금 운영 상태
- 현장 화면: GitHub Pages `https://snyouthyatap-glitch.github.io/JoyRoomRes/` (`index.html`, `js/config.js`).
- 서버: Apps Script 웹 앱(`apps-script/Code.gs`). 주소는 `js/config.js`에 있다.
  - **`Code.gs`를 고치면 사용자가 직접 붙여넣고 배포해야 한다.** 절차: Apps Script에 붙여넣기 → 저장 → 배포 관리 → 연필 → 새 버전 → 배포.
  - 이 저장소에 push해도 서버는 바뀌지 않는다. `index.html`/`js`는 push하면 Pages에 반영된다.
- 저장소: `snyouthyatap-glitch/JoyRoomRes`. ReolArum 계정은 push 권한만 있고 admin 권한은 없다. `main`에 바로 커밋하고 push해 왔다.
- 네이버 동기화 PC는 이 컴퓨터다.
  - 작업 스케줄러 `동아리실 네이버 동기화`가 10분마다 `automation/run-hidden.vbs`를 실행한다(창 없음, `node --use-system-ca`).
  - 실행 기록은 `outputs/naver-club-sync.log`에 남는다.
  - 설정은 `automation/config.json`에 있다. 동기화 키가 들어 있으니 git에 올리지 않는다. 채팅에 키를 다시 적지 않는다.
  - 네이버 로그인 정보는 `automation/.naver-state/chrome-profile`에 있다. 로그인이 풀리면 `node automation/naver-club-sync.js --setup-login`을 실행하고 사용자가 직접 로그인한다.
  - 이 셸에서 직접 실행할 때는 `NODE_USE_SYSTEM_CA=1`이 이미 잡혀 있다. 작업 스케줄러는 `--use-system-ca`가 있어야 한다.

## 정해진 규칙(사용자 결정)
- 대상은 네이버 상품 중 `[동아리실]`이 붙은 5개(Moi 1·2, Joy 1·2·3)다. 동기화는 오늘 예약만 읽는다(네이버 목록이 50건에서 잘리기 때문).
- 출석: 예약자가 자기 블록을 누르고 이용 인원 모두의 이름·성별·나이를 입력한다. 예약 정보와 맞출 필요는 없다.
- 당일 예약: 빈칸을 눌러 만들고, 만들면 바로 출석으로 처리한다. 네이버는 당일 예약이 안 되므로 겹치지 않는다.
- 노쇼: 운영 종료(22:00)까지 출석이 없으면 시트에서 노쇼가 된다.
  - 네이버는 다음 날 오전 9시 반쯤 예약을 자동으로 '완료'로 바꾸고, 그 뒤에는 노쇼 처리를 받지 않는다. 네이버의 '완료'는 출석으로 치지 않는다.
- **네이버 노쇼 자동 처리는 지금 꺼져 있다.**
  - 시트 메뉴 `동아리실 관리 → 네이버 노쇼 자동 처리 켜기/끄기`로 켜고 끈다(Script Property `NAVER_NO_SHOW`가 '켜짐'일 때만 동작).
  - 꺼져 있을 때 노쇼가 된 예약은 '네이버 노쇼' 칸이 '안 함'이 되고, 나중에 켜도 처리하지 않는다.
  - 실제 네이버 노쇼 버튼은 아직 한 번도 눌러 보지 않았다. 흐름은 상세의 노쇼 링크(`data-tst_click_link='noshow'`) → 노쇼 패널 → 초록 '노쇼' 버튼이다. 누르면 예약자에게 알림이 간다.
- 현장 예약에 '어떻게 알고 오셨나요' 질문을 넣는 작업은 사용자가 롤백을 요청해 넣지 않았다. 다시 하자고 하면 보기 항목부터 물어본다.

## 아직 정하지 않은 것
- 방별 최대 인원이 임시값 10명이다.
- 개인정보 보관 기간과 삭제 규칙이 없다.

## 개발
- `npm test`(테스트 22개): `dev/virtual-apps-script.js`가 Apps Script를 흉내 낸다.
- `npm run mock`: 로컬 서버 `http://127.0.0.1:8790/?k=dev-kiosk`.
