#!/usr/bin/env node
// 네이버 예약 → 동아리실 시트 동기화, 그리고 지난 예약 노쇼 처리.
//
// 1) 네이버 '예약자관리'에서 [동아리실] 상품의 오늘 예약을 읽는다.
//    (네이버 목록은 한 화면에 50건까지만 보여 주므로 여러 날을 한꺼번에 읽지 않는다.)
// 2) Apps Script 서버로 보낸다. 서버는 오늘 확정 예약을 시트에 넣고, 운영 종료(22시) 뒤 출석 없는 예약을 노쇼로 바꾼다.
// 3) 서버가 돌려준 '네이버 노쇼 대기' 예약을 네이버 상세 화면에서 노쇼 처리하고 결과를 서버에 알린다.
//
//   node automation/naver-club-sync.js --setup-login     처음 한 번: 열린 크롬에서 네이버 로그인
//   node automation/naver-club-sync.js                   동기화 + 노쇼 처리
//   node automation/naver-club-sync.js --noshow-dry-run  노쇼 버튼을 찾기만 하고 누르지 않음(처음 확인용)
//   node automation/naver-club-sync.js --if-due          작업 스케줄러용(1분마다): 시트에서 '지금 네이버 동기화'를
//                                                        눌렀거나 지난 동기화에서 10분이 지났을 때만 동기화한다
//   node automation/naver-club-sync.js --help

const fs = require("fs");
const path = require("path");
const { cleanNaverBookerName, findPhones, isNaverProxyBooking } = require("./naver-booker");
const { DEFAULT_PRODUCT_KEYWORD, seoulDate, toUploadItem } = require("./naver-parse");

const ROOT = path.resolve(__dirname, "..");
const CONFIG_FILE = path.join(__dirname, "config.json");
const OUTPUT_DIR = path.join(ROOT, "outputs");
const STATE_DIR = path.join(__dirname, ".naver-state");
const DETAIL_CACHE_FILE = path.join(OUTPUT_DIR, "naver-detail-cache.json");
const LOG_FILE = path.join(OUTPUT_DIR, "naver-club-sync.log");
const LAST_SYNC_FILE = path.join(OUTPUT_DIR, "naver-club-last-sync.json");
// --if-due일 때 시트 요청이 없어도 이만큼 지나면 동기화한다(스케줄러가 1분마다 깨우므로 조금 일찍 잡는다).
const DUE_INTERVAL_MS = 9.5 * 60 * 1000;
// 스케줄러는 1분마다 깨우지만, 운영 시간에는 깨어 있는 동안 10초마다 요청을 확인해 새로고침에 바로 답한다.
const POLL_EVERY_MS = 10 * 1000;
const POLL_FOR_MS = 50 * 1000;
const POLL_HOURS = { from: 8, to: 22 };
// 상세 화면에서 읽는 항목이 바뀌면 올린다. 저장해 둔 상세 결과를 다시 읽게 된다.
const DETAIL_CACHE_VERSION = 2;
const DEFAULT_BASE_URL = "https://partner.booking.naver.com/bizes/1002115/booking-list-view";
const LIST_PAGE_LIMIT = 50;
// PC를 꺼도 시간표가 나오게 앞으로 며칠 예약을 미리 읽는다. 하루씩 읽으므로 한 시간에 한 번만 한다.
const AHEAD_DAYS = 7;
const AHEAD_INTERVAL_MS = 60 * 60 * 1000;
const LAST_AHEAD_FILE = path.join(OUTPUT_DIR, "naver-club-last-ahead.json");
const DETAIL_FETCH_LIMIT = 15;
// 예약 상세 패널의 '노쇼' 버튼(확정 예약에만 있다. 네이버가 다음 날 아침 자동 완료하면 사라진다).
const NO_SHOW_SELECTOR = "[data-tst_click_link='noshow'], a[href$='/noshow'], button:has-text('노쇼')";

function readConfigFile() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw new Error(`automation/config.json을 읽지 못했어요: ${error.message}`);
  }
}

function parseArgs(argv) {
  const file = readConfigFile();
  const out = {
    appsScriptUrl: process.env.CLUB_APPS_SCRIPT_URL || file.appsScriptUrl || "",
    syncKey: process.env.CLUB_SYNC_KEY || file.syncKey || "",
    baseUrl: process.env.NAVER_BOOKING_BASE_URL || file.baseUrl || DEFAULT_BASE_URL,
    productKeyword: file.productKeyword || DEFAULT_PRODUCT_KEYWORD,
    profileDir: process.env.NAVER_BOOKING_PROFILE_DIR || file.profileDir || path.join(STATE_DIR, "chrome-profile"),
    naverId: process.env.NAVER_BOOKING_ID || "",
    naverPassword: process.env.NAVER_BOOKING_PASSWORD || "",
    timeoutMs: Number(process.env.NAVER_BOOKING_TIMEOUT_MS || 30000),
    headless: false,
    setupLogin: false,
    noShow: file.naverNoShow !== false,
    noShowDryRun: false,
    upload: true,
    ifDue: false,
    fromFile: "",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--headless") out.headless = true;
    else if (arg === "--setup-login") out.setupLogin = true;
    else if (arg === "--no-noshow") out.noShow = false;
    else if (arg === "--noshow-dry-run") out.noShowDryRun = true;
    else if (arg === "--no-upload") out.upload = false;
    else if (arg === "--if-due") out.ifDue = true;
    else if (arg === "--from-file") out.fromFile = path.resolve(argv[++i]);
    else if (arg === "--apps-script-url") out.appsScriptUrl = argv[++i];
    else if (arg === "--help") {
      printHelp();
      process.exit(0);
    } else throw new Error(`알 수 없는 옵션: ${arg}`);
  }
  return out;
}

function printHelp() {
  console.log(`사용법: node automation/naver-club-sync.js [옵션]

  --setup-login       크롬을 열어 네이버 로그인을 저장한다(처음 한 번)
  --headless          화면 없이 실행
  --no-noshow         네이버 노쇼 처리를 하지 않는다
  --noshow-dry-run    노쇼 버튼을 찾기만 하고 누르지 않는다(처음 확인용)
  --no-upload         서버로 보내지 않고 outputs/naver-club-sync.json에만 저장
  --if-due            시트의 '지금 네이버 동기화' 요청이 있거나 10분이 지났을 때만 동기화(작업 스케줄러용)
  --from-file <json>  네이버를 열지 않고 저장해 둔 결과를 보낸다(점검용)
  --apps-script-url   설정 파일 대신 이 주소로 보낸다

설정: automation/config.json (config.example.json 참고)`);
}

function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  console.log(line);
  try {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    fs.appendFileSync(LOG_FILE, line + "\n", "utf8");
  } catch {
    // 로그를 못 남겨도 동기화는 계속한다.
  }
}

function loadPlaywright() {
  try {
    return require("playwright");
  } catch {
    throw new Error("Playwright가 없어요. 이 폴더에서 npm install을 먼저 실행해 주세요.");
  }
}

// ───────────── 서버 통신 ─────────────

async function postToServer(config, body) {
  if (!config.appsScriptUrl) throw new Error("config.json에 appsScriptUrl을 넣어 주세요.");
  if (!config.syncKey) throw new Error("config.json에 syncKey를 넣어 주세요.");
  // Apps Script는 POST 응답을 다른 주소로 넘겨준다(302). fetch가 따라가서 결과를 읽는다.
  const response = await fetch(config.appsScriptUrl, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ ...body, key: config.syncKey }),
    redirect: "follow",
  });
  const text = await response.text();
  let result;
  try {
    result = JSON.parse(text);
  } catch {
    throw new Error(`서버 응답을 읽지 못했어요(HTTP ${response.status}). 웹 앱 배포 주소와 접근 권한(모든 사용자)을 확인해 주세요.`);
  }
  if (!result.ok) throw new Error(`서버 오류: ${result.error}`);
  return result;
}

// ───────────── 네이버 화면 ─────────────

async function waitForPageReady(page, timeoutMs) {
  await page.waitForLoadState("domcontentloaded", { timeout: timeoutMs });
  await page.waitForTimeout(1500);
}

async function isNaverLoginPage(page) {
  if (/nid\.naver\.com\/nidlogin/i.test(page.url())) return true;
  return page.locator("#id, input[name='id'], input[name='pw'], #pw").first().isVisible().catch(() => false);
}

function isBookingListPage(page) {
  try {
    const url = new URL(page.url());
    return url.hostname === "partner.booking.naver.com" && url.pathname.includes("booking-list-view");
  } catch {
    return false;
  }
}

async function setupLogin(page, timeoutMs) {
  console.log("열린 크롬에서 네이버에 로그인해 주세요. 예약자관리 화면이 보이면 자동으로 저장하고 끝나요.");
  const deadline = Date.now() + Math.max(timeoutMs, 10 * 60 * 1000);
  while (Date.now() < deadline) {
    // 로그인 화면 주소에도 돌아갈 주소(booking-list-view)가 들어 있으므로, 실제로 예약 사이트에 있는지 본다.
    if (isBookingListPage(page) && !(await isNaverLoginPage(page))) {
      await page.waitForTimeout(2000);
      if (!isBookingListPage(page)) continue;
      console.log("로그인을 저장했어요.");
      return;
    }
    await page.waitForTimeout(1000);
  }
  throw new Error("10분 안에 로그인이 끝나지 않았어요. 다시 실행해 주세요.");
}

async function tryCredentialLogin(page, config) {
  if (!(await isNaverLoginPage(page))) return;
  if (!config.naverId || !config.naverPassword) {
    throw new Error("NAVER_LOGIN_REQUIRED: 네이버 로그인이 풀렸어요. --setup-login으로 다시 로그인해 주세요.");
  }
  await page.locator("#id, input[name='id']").first().fill(config.naverId);
  await page.locator("#pw, input[name='pw']").first().fill(config.naverPassword);
  await page.getByRole("button", { name: "로그인", exact: true }).click({ timeout: config.timeoutMs });
  await page.waitForURL((url) => !/nid\.naver\.com\/nidlogin/i.test(url.href), { timeout: 10000 }).catch(() => {});
  await waitForPageReady(page, config.timeoutMs);
  if (await isNaverLoginPage(page)) {
    throw new Error("NAVER_LOGIN_REQUIRED: 자동 로그인이 안 됐어요(추가 인증 등). --setup-login으로 직접 로그인해 주세요.");
  }
}

function listUrl(baseUrl, startDate, endDate) {
  const url = new URL(baseUrl);
  url.searchParams.set("dateDropdownType", "MONTH");
  url.searchParams.set("startDateTime", startDate);
  url.searchParams.set("endDateTime", endDate);
  url.searchParams.set("dateFilter", "USEDATE");
  return url.toString();
}

async function isCheckboxChecked(locator) {
  return locator
    .evaluate((node) => {
      const input = node.matches("input") ? node : node.querySelector("input[type='checkbox']");
      if (input) return input.checked;
      return node.getAttribute("aria-checked") === "true";
    })
    .catch(() => false);
}

// 상품 필터에서 [동아리실] 상품만 켜고 나머지는 끈다(같은 네이버 계정을 다른 부서도 쓰므로 매번 맞춘다).
async function selectClubProducts(page, keyword, timeoutMs) {
  await page.keyboard.press("Escape").catch(() => {});
  // 목록의 행 선택 체크박스는 건드리지 않도록, 상품 필터를 열기 전에 보이던 체크박스에 표시해 둔다.
  await page.evaluate(() => {
    document.querySelectorAll("input[type='checkbox'], [role='checkbox']").forEach((node) => {
      if (node.offsetParent !== null || node.getClientRects().length) node.setAttribute("data-club-pre", "1");
    });
  });
  const host = page.locator("#dropdownHost").first();
  if (await host.count()) await host.click({ timeout: timeoutMs });
  else await page.getByRole("button", { name: /상품/ }).first().click({ timeout: timeoutMs });
  await page.waitForTimeout(600);

  const boxes = page.locator(
    "input[type='checkbox']:not([data-club-pre]), [role='checkbox']:not([data-club-pre])"
  );
  const count = await boxes.count();
  let selected = 0;
  for (let i = 0; i < count; i += 1) {
    const box = boxes.nth(i);
    if (!(await box.isVisible().catch(() => false))) continue;
    const label = await box
      .evaluate((node) => {
        const own = node.getAttribute("aria-label") || node.labels?.[0]?.textContent || "";
        const row = node.closest("label, li, [role='option'], div");
        return (own || row?.textContent || "").replace(/\s+/g, " ").trim();
      })
      .catch(() => "");
    if (!label || label.length > 60) continue;
    const want = label.includes(keyword);
    const checked = await isCheckboxChecked(box);
    if (label === "전체") {
      if (checked) {
        await box.click({ timeout: timeoutMs });
        await page.waitForTimeout(250);
      }
      continue;
    }
    if (want !== checked) {
      await box.click({ timeout: timeoutMs });
      await page.waitForTimeout(250);
    }
    if (want) selected += 1;
  }
  await page.keyboard.press("Escape").catch(() => {});
  await page.waitForTimeout(1200);
  if (!selected) throw new Error(`상품 필터에서 '${keyword}' 상품을 찾지 못했어요. 네이버 화면이 바뀌었는지 확인해 주세요.`);
  return selected;
}

async function collectRows(page) {
  return page.evaluate(() => {
    const clean = (value) => (value || "").replace(/\s+/g, " ").trim();
    const anchors = Array.from(document.querySelectorAll("a[href*='booking-list-view/bookings/']"));
    const map = new Map();
    for (const anchor of anchors) {
      const href = anchor.getAttribute("href") || "";
      const match = href.match(/bookings\/(\d+)/);
      if (!match) continue;
      const reservationNo = match[1];
      const holdsOther = (node) =>
        Array.from(node.querySelectorAll("a[href*='booking-list-view/bookings/']"))
          .some((other) => !(other.getAttribute("href") || "").includes(`bookings/${reservationNo}`));
      const startsWithStatus = (node) => /^(확정|신청|취소|완료|노쇼)/.test(clean(node.textContent));
      let row = anchor.closest("tr");
      if (!row || holdsOther(row)) {
        row = anchor;
        let node = anchor.parentElement;
        while (node && node !== document.body && !holdsOther(node)) {
          if (startsWithStatus(node)) row = node;
          node = node.parentElement;
        }
      }
      const text = clean(row.textContent);
      if (!text || text.length < 10) continue;
      if (!map.has(reservationNo) || map.get(reservationNo).text.length < text.length) {
        map.set(reservationNo, { reservationNo, href, text });
      }
    }
    return Array.from(map.values()).map((item) => {
      const source = item.text;
      const status = (source.match(/^(확정|신청|취소|완료|노쇼)/) || [null])[0];
      const phones = [...source.matchAll(/(?:01[0-9]|\*{3})-(?:\d{3,4}|\*{3,4})-\d{4}/g)].map((m) => m[0]);
      const bookerText = status
        ? clean(phones[0] ? source.replace(status, "").split(phones[0])[0] : source.replace(status, ""))
        : null;
      return { reservationNo: item.reservationNo, detailPath: item.href, rawText: source, status, bookerText, phones };
    });
  });
}

async function collectDetailFields(page) {
  return page.evaluate(() => {
    const clean = (value) => (value || "").replace(/\s+/g, " ").trim();
    const fields = [];
    for (const labelNode of document.querySelectorAll("dt, th, label, [class*='label'], [class*='title'], [class*='key']")) {
      const label = clean(labelNode.textContent);
      if (!label || label.length > 30) continue;
      const valueNode =
        labelNode.nextElementSibling ||
        labelNode.parentElement?.querySelector("dd, td, [class*='value'], [class*='content'], [class*='desc']");
      const value = clean(valueNode?.textContent || "");
      if (!value || value === label || value.length > 200) continue;
      fields.push({ label, value });
    }
    return fields.slice(0, 80);
  });
}

function fieldValue(fields, pattern) {
  const field = fields.find((item) => pattern.test(item.label || ""));
  return field ? field.value : "";
}

function parseDetail(fields) {
  const rawBooker = fieldValue(fields, /^예약자$/);
  const rawVisitor = fieldValue(fields, /^방문자(명)?$/);
  const visitorName = cleanNaverBookerName(rawVisitor);
  const proxy = isNaverProxyBooking(rawBooker) || Boolean(visitorName);
  const visitorPhone = findPhones(rawVisitor)[0] || "";
  const phoneField = fields.find((item) => /^전화번호$/.test(item.label) && findPhones(item.value)[0]);
  const headcount = (fieldValue(fields, /^이용 인원/).match(/\d+/) || [""])[0];
  return {
    detailBookerName: visitorName || cleanNaverBookerName(rawBooker) || "",
    detailPhone: visitorPhone || (!proxy && phoneField ? findPhones(phoneField.value)[0] : ""),
    detailProductName: fieldValue(fields, /^상품$/),
    detailUseDateTime: fieldValue(fields, /^이용일시$/),
    detailPurpose: fieldValue(fields, /^이용 목적$/),
    // 예약자입력정보: "동아리명(소속 동아리일 경우에만 작성)", "야탑유스센터 동아리 소속 여부"
    detailClubName: fieldValue(fields, /^동아리\s*명/),
    detailClubMember: fieldValue(fields, /동아리\s*소속\s*여부/),
    detailHeadcount: headcount ? Number(headcount) : null,
  };
}

function loadDetailCache() {
  try {
    return JSON.parse(fs.readFileSync(DETAIL_CACHE_FILE, "utf8"));
  } catch {
    return {};
  }
}

function saveDetailCache(cache) {
  const cutoff = Date.now() - 40 * 86400000;
  const kept = Object.fromEntries(Object.entries(cache).filter(([, item]) => Date.parse(item.seenAt || 0) >= cutoff));
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.writeFileSync(DETAIL_CACHE_FILE, JSON.stringify(kept), "utf8");
}

// 상세 화면은 새 예약·바뀐 예약만 연다(목록 글자가 같으면 지난 결과를 쓴다).
async function enrichWithDetails(context, config, rows) {
  const cache = loadDetailCache();
  let budget = DETAIL_FETCH_LIMIT;
  const out = [];
  for (const row of rows) {
    const detailUrl = new URL(row.detailPath, config.baseUrl).toString();
    const cached = cache[row.reservationNo];
    if (cached && cached.signature === row.rawText && cached.version === DETAIL_CACHE_VERSION) {
      cached.seenAt = new Date().toISOString();
      out.push({ ...row, ...cached.parsed, detailUrl });
      continue;
    }
    if (budget <= 0) {
      out.push({ ...row, ...(cached ? cached.parsed : {}), detailUrl });
      continue;
    }
    budget -= 1;
    const page = await context.newPage();
    try {
      await page.goto(detailUrl, { waitUntil: "domcontentloaded", timeout: config.timeoutMs });
      await waitForPageReady(page, config.timeoutMs);
      const parsed = parseDetail(await collectDetailFields(page));
      cache[row.reservationNo] = { signature: row.rawText, version: DETAIL_CACHE_VERSION, parsed, seenAt: new Date().toISOString() };
      out.push({ ...row, ...parsed, detailUrl });
    } catch (error) {
      log(`상세 화면을 읽지 못함 ${row.reservationNo}: ${error.message}`);
      out.push({ ...row, detailUrl });
    } finally {
      await page.close().catch(() => {});
    }
  }
  saveDetailCache(cache);
  return out;
}

// 네이버 상세 화면에서 노쇼 버튼을 누른다. 확인 창이 뜨면 확인을 누르고, 다시 열어 버튼이 사라졌는지 본다.
async function markNoShowOnNaver(context, config, item) {
  const page = await context.newPage();
  try {
    await page.goto(item.detailUrl, { waitUntil: "domcontentloaded", timeout: config.timeoutMs });
    await waitForPageReady(page, config.timeoutMs);
    if (await isNaverLoginPage(page)) return { id: item.id, ok: false, note: "네이버 로그인이 필요해요" };

    const button = page.locator(NO_SHOW_SELECTOR).first();
    if (!(await button.isVisible().catch(() => false))) {
      const text = await page.locator("body").innerText().catch(() => "");
      if (/노쇼\s*(처리\s*)?(완료|됨)/.test(text)) return { id: item.id, ok: true, note: "이미 노쇼 처리됨" };
      if (/진행이력\s*완료[^]{0,40}시스템자동/.test(text)) {
        return { id: item.id, ok: false, note: "네이버가 이미 자동으로 완료 처리해 노쇼로 바꿀 수 없어요" };
      }
      return { id: item.id, ok: false, note: "노쇼 버튼을 찾지 못했어요(네이버 화면 확인 필요)" };
    }
    if (config.noShowDryRun) return { id: item.id, ok: false, dryRun: true, note: "버튼 확인만 함(--noshow-dry-run)" };

    // 상세 패널의 '노쇼' 링크 → '노쇼' 패널(노쇼 안내 문구 + 아래 초록 '노쇼' 버튼) → 버튼을 눌러야 처리된다.
    page.once("dialog", (dialog) => dialog.accept().catch(() => {}));
    await button.click({ timeout: config.timeoutMs });
    await page.waitForURL(/\/noshow(\?|$)/, { timeout: config.timeoutMs }).catch(() => {});
    await page.waitForTimeout(1500);
    const confirm = page.locator("button").filter({ hasText: /^\s*노쇼\s*$/ }).last();
    if (!(await confirm.isVisible().catch(() => false))) {
      return { id: item.id, ok: false, note: "노쇼 화면의 확인 버튼을 찾지 못했어요(네이버 화면 확인 필요)" };
    }
    await confirm.click({ timeout: config.timeoutMs });
    await page.waitForTimeout(2500);
    await page.goto(item.detailUrl, { waitUntil: "domcontentloaded", timeout: config.timeoutMs });
    await waitForPageReady(page, config.timeoutMs);
    const stillThere = await page.locator(NO_SHOW_SELECTOR).first().isVisible().catch(() => false);
    return stillThere
      ? { id: item.id, ok: false, note: "노쇼 버튼을 눌렀지만 상태가 바뀌지 않았어요" }
      : { id: item.id, ok: true };
  } catch (error) {
    return { id: item.id, ok: false, note: `오류: ${error.message}`.slice(0, 180) };
  } finally {
    await page.close().catch(() => {});
  }
}

// 하루치 예약을 읽는다(기본은 오늘).
async function readNaver(context, page, config, today = seoulDate()) {
  const from = today;
  await page.goto(listUrl(config.baseUrl, from, today), { waitUntil: "domcontentloaded", timeout: config.timeoutMs });
  await waitForPageReady(page, config.timeoutMs);
  await tryCredentialLogin(page, config);
  if (!isBookingListPage(page)) {
    await page.goto(listUrl(config.baseUrl, from, today), { waitUntil: "domcontentloaded", timeout: config.timeoutMs });
    await waitForPageReady(page, config.timeoutMs);
  }
  const products = await selectClubProducts(page, config.productKeyword, config.timeoutMs);
  const rows = (await collectRows(page)).filter((row) => row.rawText.includes(config.productKeyword));
  log(`네이버 목록: 상품 ${products}개, ${today === seoulDate() ? "오늘" : "미리"}(${today}) 예약 ${rows.length}건`);
  if (rows.length >= LIST_PAGE_LIMIT) log(`주의: 목록이 ${LIST_PAGE_LIMIT}건으로 잘렸을 수 있어요. 뒤쪽 예약이 빠졌는지 확인해 주세요.`);
  const detailed = await enrichWithDetails(context, config, rows);
  return detailed.map((row) => toUploadItem(row, today, config.productKeyword)).filter(Boolean);
}

// 마지막으로 동기화를 '시작한' 시각. 실패해도 남겨서, 네이버 로그인이 풀렸을 때 1분마다 크롬을 띄우지 않게 한다.
function readLastAttempt(file = LAST_SYNC_FILE) {
  try {
    return Date.parse(JSON.parse(fs.readFileSync(file, "utf8")).startedAt) || 0;
  } catch {
    return 0;
  }
}

// 앞으로 7일 예약을 미리 넣는다. 실패해도 오늘 동기화는 이미 끝났으므로 기록만 남긴다.
async function syncAhead(context, page, config) {
  if (Date.now() - readLastAttempt(LAST_AHEAD_FILE) < AHEAD_INTERVAL_MS) return;
  writeLastAttempt(LAST_AHEAD_FILE);
  try {
    const items = [];
    for (let day = 1; day <= AHEAD_DAYS; day += 1) {
      items.push(...(await readNaver(context, page, config, seoulDate(day))));
    }
    const result = await postToServer(config, { action: "syncNaver", reservations: items });
    log(`미리 가져오기(${AHEAD_DAYS}일): 새 예약 ${result.created}, 바뀜 ${result.updated}, 취소 ${result.cancelled}`);
  } catch (error) {
    log(`미리 가져오기 실패: ${error.message}`);
  }
}

function writeLastAttempt(file = LAST_SYNC_FILE) {
  fs.writeFileSync(file, JSON.stringify({ startedAt: new Date().toISOString() }), "utf8");
}

// 서버가 주는 요청 시각("2026-12-18 14:05:09", 서울 시각) → 밀리초
function parseSeoulTime(text) {
  return Date.parse(String(text || "").replace(" ", "T") + "+09:00") || 0;
}

// --if-due: 지금 동기화할 차례인지 본다.
// - 시트에서 '지금 네이버 동기화'를 누른 뒤 아직 동기화를 시작하지 않았으면 바로 한다.
// - 아니면 지난 동기화 시작에서 10분이 지났을 때 한다(서버에 물어보지 못해도 이 간격은 지킨다).
async function checkDue(config) {
  const lastAttempt = readLastAttempt();
  let requestedAt = "";
  let failed = false;
  try {
    requestedAt = (await postToServer(config, { action: "syncStatus" })).requestedAt || "";
  } catch (error) {
    failed = true;
    if (!/지원하지 않는 요청/.test(error.message)) log(`동기화 요청 확인 실패: ${error.message}`);
  }
  if (requestedAt && parseSeoulTime(requestedAt) > lastAttempt) {
    return { due: true, requestedAt, reason: `시트·현장 화면에서 요청(${requestedAt})` };
  }
  if (Date.now() - lastAttempt >= DUE_INTERVAL_MS) return { due: true, requestedAt, reason: "" };
  return { due: false, failed };
}

function isPollingHour(now = Date.now()) {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Seoul", hour: "2-digit", hour12: false }).format(new Date(now)));
  return hour >= POLL_HOURS.from && hour < POLL_HOURS.to;
}

// 동기화할 차례가 될 때까지 잠깐씩 다시 확인한다. 다음 1분 실행과 겹치지 않게 50초 안에 끝낸다.
async function waitForDue(check, { now = Date.now, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  const deadline = now() + POLL_FOR_MS;
  for (;;) {
    const result = await check();
    if (result.due || result.failed || !isPollingHour(now()) || now() + POLL_EVERY_MS > deadline) return result;
    await sleep(POLL_EVERY_MS);
  }
}

async function main() {
  const config = parseArgs(process.argv.slice(2));
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  let handledRequest = "";
  if (config.ifDue && !config.setupLogin && !config.fromFile) {
    const due = await waitForDue(() => checkDue(config));
    if (!due.due) return;
    handledRequest = due.requestedAt;
    if (due.reason) log(`지금 동기화: ${due.reason}`);
  }

  if (config.fromFile) {
    const items = JSON.parse(fs.readFileSync(config.fromFile, "utf8")).reservations || [];
    const result = await postToServer(config, { action: "syncNaver", reservations: items });
    log(`서버 반영(파일): 새 예약 ${result.created}, 바뀜 ${result.updated}, 취소 ${result.cancelled}, 노쇼 ${result.noShows}, 네이버 노쇼 대기 ${result.noShowQueue.length}`);
    return;
  }

  const { chromium } = loadPlaywright();
  if (!config.setupLogin) writeLastAttempt();
  fs.mkdirSync(config.profileDir, { recursive: true });
  const context = await chromium.launchPersistentContext(config.profileDir, {
    channel: "chrome",
    headless: config.setupLogin ? false : config.headless,
    viewport: { width: 1440, height: 1100 },
    args: ["--lang=ko-KR"],
  });
  try {
    const page = context.pages()[0] || (await context.newPage());
    page.setDefaultTimeout(config.timeoutMs);
    if (config.setupLogin) {
      await page.goto(config.baseUrl, { waitUntil: "domcontentloaded" });
      await setupLogin(page, config.timeoutMs);
      return;
    }

    const items = await readNaver(context, page, config);
    fs.writeFileSync(
      path.join(OUTPUT_DIR, "naver-club-sync.json"),
      JSON.stringify({ syncedAt: new Date().toISOString(), reservations: items }, null, 2),
      "utf8"
    );
    if (!config.upload) {
      log(`서버로 보내지 않음(--no-upload). ${items.length}건을 outputs/naver-club-sync.json에 저장했어요.`);
      return;
    }

    const result = await postToServer(config, { action: "syncNaver", reservations: items, handledRequest });
    log(`서버 반영: 새 예약 ${result.created}, 바뀜 ${result.updated}, 취소 ${result.cancelled}, 노쇼 ${result.noShows}, 네이버 노쇼 대기 ${result.noShowQueue.length}`);
    for (const skipped of result.skipped || []) log(`건너뜀 ${skipped.naverNo}: ${skipped.reason}`);

    // 새로고침 요청으로 돌 때는 바로 끝내고, 정해진 차례에만 미리 읽는다.
    if (!handledRequest) await syncAhead(context, page, config);

    if (!config.noShow || !result.noShowQueue.length) return;
    const results = [];
    for (const item of result.noShowQueue) {
      const outcome = await markNoShowOnNaver(context, config, item);
      log(`네이버 노쇼 ${item.naverNo} (${item.date} ${item.start} ${item.room}): ${outcome.ok ? "완료" : outcome.note}`);
      results.push(outcome);
    }
    if (config.noShowDryRun) return;
    const applied = await postToServer(config, { action: "naverNoShowResult", results });
    log(`네이버 노쇼 결과 반영: 완료 ${applied.done}, 실패 ${applied.failed}`);
  } finally {
    await context.close().catch(() => {});
  }
}

if (require.main === module) {
  main().catch((error) => {
    log(`실패: ${error.message}`);
    process.exit(1);
  });
}

module.exports = { parseDetail, listUrl, parseSeoulTime, waitForDue };
