// 동아리실 모의 서버: 실제 구글 시트 없이 현장 시간표 화면을 내 컴퓨터에서 써 본다.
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
const KIOSK_FILE = path.join(__dirname, "..", "apps-script", "Kiosk.html");

const app = createVirtualAppsScript({ properties: { KIOSK_TOKEN, SYNC_KEY } });
app.context.ensureSheets_();

function seoulToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date());
}

function seed() {
  const today = seoulToday();
  const item = (no, room, start, end, booker, headcount) => ({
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
  });
  app.context.syncNaver_({
    reservations: [
      item("900001", "Moi 1", "10:00", "12:00", "김*늘", 4),
      item("900002", "Moi 1", "19:00", "21:00", "이*다", 6),
      item("900003", "Moi2", "13:00", "16:00", "박*준", 3),
      item("900004", "Joy 1", "14:00", "16:00", "최*봄", 2),
      item("900005", "Joy 2", "09:30", "11:00", "정*우", 2),
      item("900006", "Joy 3", "16:00", "18:30", "한*름", 5),
      item("900007", "Joy 2", "18:00", "20:00", "윤*솔", 4),
    ],
  });
  app.context.checkIn_({
    reservationId: "N900005",
    consent: true,
    attendees: [
      { name: "정가람", gender: "남", age: 24 },
      { name: "송나래", gender: "여", age: 27 },
    ],
  });
}

function kioskPage() {
  const shim = `<script>
  // 모의 서버용: google.script.run 대신 /kiosk-api로 보낸다.
  window.google = { script: { get run() {
    var ok = function () {}, fail = function () {};
    var runner = {
      withSuccessHandler: function (f) { ok = f; return runner; },
      withFailureHandler: function (f) { fail = f; return runner; },
      kioskApi: function () {
        fetch("/kiosk-api", { method: "POST", body: JSON.stringify(Array.prototype.slice.call(arguments)) })
          .then(function (r) { return r.json(); }).then(ok, fail);
      }
    };
    return runner;
  } } };
  </script>`;
  return fs
    .readFileSync(KIOSK_FILE, "utf8")
    .replace("<?= kioskToken ?>", KIOSK_TOKEN)
    .replace("</head>", `<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>동아리실 (모의 서버)</title>\n${shim}\n</head>`);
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
    if (req.method === "GET" && url.pathname === "/") {
      if (url.searchParams.get("k") !== KIOSK_TOKEN) {
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("현장에 비치된 기기에서 열어 주세요. (모의 서버 주소: /?k=dev-kiosk)");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(kioskPage());
      return;
    }
    if (req.method === "POST" && url.pathname === "/kiosk-api") {
      const [token, action, payload] = JSON.parse(await readBody(req));
      const result = JSON.parse(JSON.stringify(app.context.kioskApi(token, action, payload)));
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(result));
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
