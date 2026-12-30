// 동아리실 모의 서버: 실제 구글 시트 없이 현장 시간표 화면(index.html)을 내 컴퓨터에서 써 본다.
// 화면은 GitHub Pages처럼 정적 파일로 내보내고, /exec는 Apps Script 웹 앱처럼 POST를 받는다.
//   npm run mock
//   현장 화면:  http://127.0.0.1:8790/?k=dev-kiosk
//   가상 시트:  http://127.0.0.1:8790/sheet
//   동기화 점검: node automation/naver-club-sync.js --from-file <json> --apps-script-url http://127.0.0.1:8790/exec
//               (이때 동기화 키는 dev-sync)
// 이름은 모두 가짜다. 실제 구글 시트·네이버에는 아무것도 보내지 않는다.
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { createVirtualAppsScript } = require("./virtual-apps-script");

const PORT = Number(process.env.MOCK_PORT || 8790);
const KIOSK_TOKEN = "dev-kiosk";
const SYNC_KEY = "dev-sync";
const ROOT = path.join(__dirname, "..");
const STATIC_FILES = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/js/config.js": ["js/config.js", "text/javascript; charset=utf-8"],
  "/sw.js": ["sw.js", "text/javascript; charset=utf-8"],
  "/manifest.webmanifest": ["manifest.webmanifest", "application/manifest+json; charset=utf-8"],
  "/icons/icon-192.png": ["icons/icon-192.png", "image/png"],
  "/icons/icon-512.png": ["icons/icon-512.png", "image/png"],
  "/icons/icon-maskable-512.png": ["icons/icon-maskable-512.png", "image/png"],
  "/icons/apple-touch-icon.png": ["icons/apple-touch-icon.png", "image/png"],
};

const app = createVirtualAppsScript({ properties: { KIOSK_TOKEN, SYNC_KEY } });
app.context.ensureSheets_();

function seoulToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date());
}

function seed() {
  const today = seoulToday();
  const item = (no, room, start, end, booker, headcount, extra = {}) => ({
    naverNo: no,
    status: "확정",
    productName: `[동아리실] 3층 ${room}`,
    date: today,
    start,
    end,
    booker,
    phoneTail: "0000",
    headcount,
    detailUrl: `https://partner.booking.naver.com/bizes/1002115/booking-list-view/bookings/${no}`,
    ...extra,
  });
  app.context.syncNaver_({
    reservations: [
      item("900001", "Moi 1", "10:00", "12:00", "김*늘", 4),
      item("900002", "Moi 1", "19:00", "21:00", "이*다", 6),
      item("900003", "Moi2", "13:00", "16:00", "박*준", 3, { purpose: "공연 전 합주", clubName: "스펙트럼", clubMember: "해당(소속 동아리)" }),
      item("900004", "Joy 1", "14:00", "16:00", "최*봄", 2, { purpose: "댄스 연습" }),
      item("900005", "Joy 2", "09:30", "11:00", "정*우", 2),
      item("900006", "Joy 3", "16:00", "18:30", "한*름", 5),
      item("900007", "Joy 2", "18:00", "20:00", "윤*솔", 4, { clubMember: "비해당(비소속 동아리)" }),
    ],
  });
  app.context.appendRows_("동아리 목록", app.constants.COLUMNS.clubs, [
    { name: "픽앤캐쳐", aliases: "팩앤캐쳐" }, { name: "스펙트럼" }, { name: "라온" }, { name: "별무리" }, { name: "밍숭맹숭" },
  ]);
  // 지금 시각에 따라 이미 자동취소된 예약일 수 있다(시작 15분이 지나면). 그때는 출석 예시를 건너뛴다.
  const sample = app.context.readTable_("예약", app.constants.COLUMNS.reservations).rows.find((r) => r.id === "N900005");
  if (sample.status !== "확정") return;
  app.context.checkIn_({
    reservationId: "N900005",
    booker: "예시",
    phone: "010-0000-0000",
    consent: true,
    activity: "보드게임",
    attendees: [
      { gender: "남", ageGroup: "성인" },
      { gender: "여", ageGroup: "고등" },
    ],
  });
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);
}

function sheetPage() {
  const sheets = app.spreadsheet.getSheets().map((sheet) => {
    const rows = sheet.rows.map((row, i) =>
      `<tr>${row.map((cell) => (i === 0 ? `<th>${escapeHtml(cell)}</th>` : `<td>${escapeHtml(cell)}</td>`)).join("")}</tr>`
    );
    return `<h2>${escapeHtml(sheet.getName())}</h2><table>${rows.join("")}</table>`;
  });
  return `<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="refresh" content="10"><title>가상 시트</title>
<style>body{font-family:sans-serif;padding:16px}table{border-collapse:collapse;font-size:13px}td,th{border:1px solid #ccc;padding:4px 6px;white-space:nowrap}th{background:#e8f0fe}</style>
<p>가상 시트(10초마다 새로고침). 실제 구글 시트가 아니에요.</p>${sheets.join("")}`;
}

function readBody(req) {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => resolve(body));
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (req.method === "GET" && STATIC_FILES[url.pathname]) {
      const [file, type] = STATIC_FILES[url.pathname];
      res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
      res.end(fs.readFileSync(path.join(ROOT, file)));
      return;
    }
    if (req.method === "POST" && url.pathname === "/exec") {
      const output = app.context.doPost({ postData: { contents: await readBody(req) } });
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(output.getContent());
      return;
    }
    if (req.method === "GET" && url.pathname === "/sheet") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(sheetPage());
      return;
    }
    res.writeHead(404);
    res.end("not found");
  } catch (error) {
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(String(error.stack || error));
  }
});

seed();
server.listen(PORT, "127.0.0.1", () => {
  console.log(`현장 화면: http://127.0.0.1:${PORT}/?k=${KIOSK_TOKEN}`);
  console.log(`가상 시트: http://127.0.0.1:${PORT}/sheet`);
});
