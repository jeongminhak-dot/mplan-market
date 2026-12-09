// m.plan 자료 창고 실행 파일. m.plan 프로그램의 tools/feed/update.ts와 src/lib/market.ts를 묶은 것입니다 (npm run feed로 다시 만듭니다). 여기서 직접 고치지 마세요.
import { appendFile, readFile, rename, writeFile } from "node:fs/promises";
// src/lib/market.ts
/**
* 홈에 보여 주는 지표. 코드는 2026-12-09에 ECOS에서 확인했다.
* 광주는 KB 지수(901Y062)에 없어서 한국부동산원의 아파트 매매 실거래가격지수(901Y089)를 쓴다. 실거래 신고를 모아 만들어 석 달쯤 늦게 나온다.
* 한국부동산원의 정기 조사 지수(901Y149 등)는 2026년 6월부터 광주를 전남과 묶어(전남광주) 내므로, 광주만 따로 1년을 볼 수 있는 것은 이 지수뿐이다.
*/
const MARKET = [
	{
		id: "base",
		name: "기준금리",
		note: "한국은행",
		stat: "722Y001",
		cycle: "D",
		item: "0101000",
		unit: "pct"
	},
	{
		id: "deposit",
		name: "정기예금 금리",
		note: "은행 신규 취급 평균",
		stat: "121Y002",
		cycle: "M",
		item: "BEABAA211",
		unit: "pct"
	},
	{
		id: "mortgage",
		name: "주택담보대출 금리",
		note: "은행 신규 취급 평균",
		stat: "121Y006",
		cycle: "M",
		item: "BECBLA0302",
		unit: "pct"
	},
	{
		id: "kospi",
		name: "코스피",
		note: "종가",
		stat: "802Y001",
		cycle: "D",
		item: "0001000",
		unit: "point"
	},
	{
		id: "apt",
		name: "아파트값 · 전국",
		note: "KB 매매가격지수",
		stat: "901Y062",
		cycle: "M",
		item: "P63AC",
		unit: "index"
	},
	{
		id: "aptSeoul",
		name: "아파트값 · 서울",
		note: "KB 매매가격지수",
		stat: "901Y062",
		cycle: "M",
		item: "P63ACA",
		unit: "index"
	},
	{
		id: "aptGwangju",
		name: "아파트값 · 광주",
		note: "한국부동산원 실거래가격지수",
		stat: "901Y089",
		cycle: "M",
		item: "800",
		unit: "index"
	}
];
const ECOS_SOURCE = "한국은행 경제통계시스템(ECOS)";
const p2$1 = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}${p2$1(d.getMonth() + 1)}${p2$1(d.getDate())}`;
const ymOf = (d) => `${d.getFullYear()}${p2$1(d.getMonth() + 1)}`;
/**
* 한 지표를 1년 남짓 받는 ECOS 주소의 조각들 ('/'로 이으면 주소가 된다).
* 달마다 나오는 통계는 한두 달(실거래가격지수는 석 달쯤) 늦게 나오므로, 마지막 값의 1년 전까지 들어오게 16개월 앞부터 받는다.
*/
function ecosParts(key, def, today) {
	const from = def.cycle === "D" ? ymd(new Date(today.getFullYear() - 1, today.getMonth(), today.getDate() - 10)) : ymOf(new Date(today.getFullYear(), today.getMonth() - 16, 1));
	const to = def.cycle === "D" ? ymd(today) : ymOf(today);
	return [
		"StatisticSearch",
		key.trim(),
		"json",
		"kr",
		"1",
		def.cycle === "D" ? "500" : "40",
		def.stat,
		def.cycle,
		from,
		to,
		def.item
	];
}
/** ECOS가 돌려준 오류 코드를 사람이 읽는 말로 */
function ecosError(code, message) {
	if (code === "INFO-100") return "인증키가 맞지 않습니다. ECOS에서 받은 키를 다시 확인해 주세요.";
	if (code === "INFO-200") return "이 기간의 자료가 아직 없습니다.";
	if (code === "ERROR-602") return "짧은 시간에 너무 많이 불러 잠시 막혔습니다. 조금 뒤에 다시 받아 주세요.";
	return `한국은행 서버의 답: ${message || code}`;
}
/** StatisticSearch의 답을 읽는다. 자료가 없다는 답(INFO-200)은 빈 목록으로 본다 */
function readSeries(text) {
	let j;
	try {
		j = JSON.parse(text);
	} catch {
		return { error: "한국은행 서버의 답을 읽지 못했습니다." };
	}
	const o = j ?? {};
	const result = o.RESULT;
	if (result) {
		const code = String(result.CODE ?? "");
		if (code === "INFO-200") return { points: [] };
		return {
			error: ecosError(code, String(result.MESSAGE ?? "")),
			badKey: code === "INFO-100"
		};
	}
	const body = o.StatisticSearch;
	if (!body || !Array.isArray(body.row)) return { error: "한국은행 서버의 답이 예상과 다릅니다." };
	return { points: body.row.map((r) => ({
		t: String(r.TIME ?? ""),
		v: Number(r.DATA_VALUE)
	})).filter((p) => /^\d{6}(\d{2})?$/.test(p.t) && Number.isFinite(p.v)).sort((a, b) => a.t < b.t ? -1 : a.t > b.t ? 1 : 0) };
}
/** 모든 지표를 받는다. 인증키가 틀리면 첫 답에서 멈춘다 */
async function fetchMarket(key, get, today = /* @__PURE__ */ new Date()) {
	const data = {
		at: (/* @__PURE__ */ new Date()).toISOString(),
		series: {},
		errors: {}
	};
	const first = await get(ecosParts(key, MARKET[0], today)).then(readSeries, (e) => ({ error: netError(e) }));
	if ("error" in first) {
		data.errors[MARKET[0].id] = first.error;
		if ("badKey" in first && first.badKey) return {
			data,
			badKey: true
		};
	} else data.series[MARKET[0].id] = first.points;
	(await Promise.all(MARKET.slice(1).map((def) => get(ecosParts(key, def, today)).then(readSeries, (e) => ({ error: netError(e) }))))).forEach((r, i) => {
		const id = MARKET[i + 1].id;
		if ("error" in r) data.errors[id] = r.error;
		else data.series[id] = r.points;
	});
	return {
		data,
		badKey: false
	};
}
function netError(e) {
	const m = e instanceof Error ? e.message : String(e);
	const http = /HTTP (\d{3})/.exec(m);
	if (http) return `한국은행 서버가 오류로 답했습니다 (HTTP ${http[1]}). 조금 뒤에 다시 받아 주세요.`;
	return /timeout|abort/i.test(m) ? "한국은행 서버가 답하지 않습니다. 인터넷 연결을 확인해 주세요." : "한국은행 서버에 닿지 못했습니다. 인터넷 연결을 확인해 주세요.";
}
/** 지난번에 받아 둔 자료와 합친다: 이번에 받지 못한 지표와 빈 목록이 온 지표는 지난 값을 그대로 둔다 */
function mergeMarket(prev, next) {
	if (!prev) return next;
	const series = { ...prev.series };
	for (const [id, pts] of Object.entries(next.series)) if (pts.length || !series[id]?.length) series[id] = pts;
	const errors = {};
	for (const [id, err] of Object.entries(next.errors)) errors[id] = err;
	return {
		at: next.at,
		series,
		errors
	};
}
/** 자료 창고 파일을 읽는다. 판이 다르거나 모양이 틀리면 null */
function readFeed(text) {
	let j;
	try {
		j = JSON.parse(text);
	} catch {
		return null;
	}
	const o = j ?? {};
	if (o.v !== 1 || Number.isNaN(Date.parse(String(o.at)))) return null;
	const data = readMarket(o);
	return data && Object.values(data.series).some((p) => p.length) ? data : null;
}
/** 남겨 둔 자료나 자료 창고 파일을 읽는다. 바깥에서 온 글일 수 있으므로 모양이 맞는 값만 남긴다 */
function readMarket(raw) {
	const o = raw;
	if (!o || typeof o.at !== "string" || !o.series || typeof o.series !== "object") return null;
	const series = {};
	for (const [id, pts] of Object.entries(o.series)) if (Array.isArray(pts)) series[id] = pts.filter((p) => p && typeof p.t === "string" && /^\d{6}(\d{2})?$/.test(p.t) && typeof p.v === "number" && Number.isFinite(p.v)).map((p) => ({
		t: p.t,
		v: p.v
	}));
	const errors = {};
	if (o.errors && typeof o.errors === "object") {
		for (const [id, err] of Object.entries(o.errors)) if (typeof err === "string") errors[id] = err;
	}
	return {
		at: o.at,
		series,
		errors
	};
}
/** 값 쓰기: 금리 '3.25%', 코스피 '5,328.41', 지수 '110.8' */
function valueText(def, v) {
	if (def.unit === "pct") return `${Number(v.toFixed(3)).toLocaleString("ko-KR", { maximumFractionDigits: 3 })}%`;
	if (def.unit === "point") return v.toLocaleString("ko-KR", {
		minimumFractionDigits: 2,
		maximumFractionDigits: 2
	});
	return v.toLocaleString("ko-KR", {
		minimumFractionDigits: 1,
		maximumFractionDigits: 1
	});
}
/** 시점 쓰기: '12월 8일', '2026년 10월' */
function whenText(t, todayYear) {
	const y = Number(t.slice(0, 4));
	const m = Number(t.slice(4, 6));
	if (t.length === 8) return `${y !== todayYear ? `${y}년 ` : ""}${m}월 ${Number(t.slice(6, 8))}일`;
	return `${y}년 ${m}월`;
}
// tools/feed/build.ts
/** 말이 되는 값의 범위. 벗어나면 ECOS의 단위나 모양이 바뀐 것으로 보고, 그 지표는 지난 값을 그대로 둔다 */
const PLAUSIBLE = {
	pct: [-5, 30],
	point: [100, 1e5],
	index: [1, 1e3]
};
const p2 = (n) => String(n).padStart(2, "0");
const stamp = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
/** 한 번 돌린다. now의 날짜(한국 시간으로 돌린다: 워크플로의 TZ)를 오늘로 보고 1년 남짓 받는다 */
async function buildFeed(key, get, prevText, now) {
	const k = key.trim();
	if (!k) return {
		text: null,
		code: 1,
		lines: ["ECOS_KEY 비밀값이 없습니다. 저장소의 Settings → Secrets and variables → Actions에서 ECOS_KEY를 넣어 주세요."]
	};
	const prev = prevText ? readFeed(prevText) : null;
	const { data, badKey } = await fetchMarket(k, get, now);
	if (badKey) return {
		text: null,
		code: 1,
		lines: ["한국은행이 인증키가 맞지 않다고 답했습니다 (INFO-100). ECOS_KEY 비밀값을 확인해 주세요. market.json은 그대로 두었습니다."]
	};
	for (const def of MARKET) {
		const pts = data.series[def.id];
		if (!pts) continue;
		const [lo, hi] = PLAUSIBLE[def.unit];
		const odd = pts.find((p) => p.v < lo || p.v > hi);
		const before = prev?.series[def.id]?.length ?? 0;
		let why = "";
		if (!pts.length) why = "이 기간의 자료가 비어 있습니다.";
		else if (odd) why = `값이 이상합니다 (${odd.t}: ${odd.v}).`;
		else if (before >= 10 && pts.length < before / 2) why = `받은 자료가 지난번보다 크게 줄었습니다 (${before}개 → ${pts.length}개).`;
		if (why) {
			delete data.series[def.id];
			data.errors[def.id] = why;
		}
	}
	data.at = now.toISOString();
	const lines = [`한국은행에서 받은 때: ${stamp(now)} (한국 시간)`];
	if (!MARKET.some((d) => data.series[d.id])) {
		lines.push("지표를 하나도 받지 못했습니다. market.json은 그대로 두었습니다.");
		for (const d of MARKET) lines.push(`- ${d.name}: ${data.errors[d.id] ?? "받지 못함"}`);
		return {
			text: null,
			code: 1,
			lines
		};
	}
	const merged = mergeMarket(prev, data);
	const series = {};
	for (const d of MARKET) if (merged.series[d.id]?.length) series[d.id] = merged.series[d.id];
	const out = {
		at: merged.at,
		series,
		errors: merged.errors
	};
	let again = false;
	for (const d of MARKET) {
		const pts = out.series[d.id];
		const err = out.errors[d.id];
		if (err) {
			const twice = !!prev?.errors[d.id];
			if (twice) again = true;
			lines.push(`- ${d.name}: 받지 못함 — ${err}${pts ? " (지난 값 그대로)" : ""}${twice ? " · 지난번에도 받지 못함" : ""}`);
		} else if (pts) {
			const last = pts[pts.length - 1];
			lines.push(`- ${d.name}: ${valueText(d, last.v)} (${whenText(last.t, now.getFullYear())}) · ${pts.length}개`);
		}
	}
	if (again) lines.push("두 번 잇달아 받지 못한 지표가 있습니다. 한국은행 쪽 통계 코드가 바뀌었는지 살펴봐 주세요.");
	return {
		text: feedText(out),
		code: again ? 1 : 0,
		lines
	};
}
/** market.json 글: 하루치 값 하나를 한 줄에 써서, GitHub에서 바뀐 날을 줄 단위로 볼 수 있게 한다 */
function feedText(d) {
	const ids = MARKET.map((m) => m.id).filter((id) => d.series[id]);
	const out = [
		"{",
		`  "v": 1,`,
		`  "source": ${JSON.stringify(ECOS_SOURCE)},`,
		`  "at": ${JSON.stringify(d.at)},`,
		"  \"series\": {"
	];
	ids.forEach((id, i) => {
		const pts = d.series[id];
		out.push(`    ${JSON.stringify(id)}: [`);
		pts.forEach((p, j) => out.push(`      ${JSON.stringify({
			t: p.t,
			v: p.v
		})}${j < pts.length - 1 ? "," : ""}`));
		out.push(`    ]${i < ids.length - 1 ? "," : ""}`);
	});
	out.push("  },", `  "errors": ${JSON.stringify(d.errors)}`, "}");
	return out.join("\n") + "\n";
}
// tools/feed/update.ts
const ECOS = "https://ecos.bok.or.kr/api/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** 한 번 불러 본다. 서버가 잠깐 탈이 났거나 늦으면 retry로 알린다 */
async function once(url) {
	const ctrl = new AbortController();
	const timer = setTimeout(() => ctrl.abort(), 3e4);
	try {
		const r = await fetch(url, {
			signal: ctrl.signal,
			redirect: "error",
			headers: { Accept: "application/json" }
		});
		if (r.status >= 500) return { retry: `HTTP ${r.status}` };
		if (!r.ok) return { fail: `HTTP ${r.status}` };
		const text = await r.text();
		return text.length > 4e6 ? { fail: "응답이 너무 큽니다" } : { text };
	} catch (e) {
		return { retry: e instanceof Error && e.name === "AbortError" ? "timeout" : "network error" };
	} finally {
		clearTimeout(timer);
	}
}
/** ECOS에서 글을 받는다 (두 번까지). 주소에 인증키가 있으므로 오류에는 주소를 담지 않는다 */
async function ecosGet(parts) {
	if (parts[0] !== "StatisticSearch" || !parts.every((p) => /^[A-Za-z0-9_-]{1,64}$/.test(p))) throw new Error("잘못된 요청");
	const url = ECOS + parts.join("/");
	let why = "";
	for (let i = 0; i < 2; i++) {
		if (i) await sleep(4e3);
		const r = await once(url);
		if (r.text !== void 0) return r.text;
		if (r.fail) throw new Error(r.fail);
		why = r.retry ?? "";
	}
	throw new Error(why);
}
async function main() {
	const file = process.argv[2] || "market.json";
	const key = (process.env.ECOS_KEY ?? "").trim();
	const safe = (s) => key ? s.split(key).join("***") : s;
	let prevText = null;
	try {
		prevText = await readFile(file, "utf8");
	} catch {
		prevText = null;
	}
	const run = await buildFeed(key, ecosGet, prevText, /* @__PURE__ */ new Date());
	for (const line of run.lines) console.log(safe(line));
	if (run.text !== null) {
		await writeFile(file + ".tmp", run.text, "utf8");
		await rename(file + ".tmp", file);
		console.log(`${file}에 썼습니다.`);
	}
	const summary = process.env.GITHUB_STEP_SUMMARY;
	if (summary) await appendFile(summary, `### m.plan 자료 창고\n\n${run.lines.map(safe).join("\n")}\n`, "utf8");
	if (run.code) console.log(`::error::${safe(run.lines[run.lines.length - 1] ?? "자료 창고가 멈췄습니다.")}`);
	return run.code;
}
main().then((code) => {
	process.exitCode = code;
}, (e) => {
	console.log(`::error::뜻밖의 오류로 멈췄습니다 (${e instanceof Error ? e.name : typeof e}).`);
	process.exitCode = 1;
});
export {};
