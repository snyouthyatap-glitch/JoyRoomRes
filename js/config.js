// 현장 화면이 요청을 보낼 Apps Script 웹 앱 주소(…/exec). 비밀값이 아니다.
// 배포 후 「배포 → 배포 관리」에 나오는 웹 앱 주소를 넣는다.
window.CLUB_ROOM_CONFIG = {
  appsScriptUrl: "https://script.google.com/macros/s/AKfycbz63iVjECCE79zHbeRyhVWiGkHkpech6mgNWD7jtdffK_Rft8HVCEAkU5jQt7zUhTc8pw/exec"
};

// 내 컴퓨터의 모의 서버(npm run mock)에서 열면 그 서버로 보낸다.
if (/^(127\.0\.0\.1|localhost)$/.test(location.hostname)) {
  window.CLUB_ROOM_CONFIG.appsScriptUrl = location.origin + "/exec";
}
