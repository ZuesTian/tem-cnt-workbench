import { makeReview, reviewCsv, sensitivity } from "./qc-review.js?v=20261227-qc1";

const fmt = (number, digits = 3) => Number.isFinite(number) ? String(+number.toFixed(digits)) : "—";
const get = id => document.getElementById("review-" + id);
function node(tag, label, css) {
  const el = document.createElement(tag);
  if (label != null) el.textContent = String(label);
  if (css) el.className = css;
  return el;
}
function table(title, headers, rows) {
  const wrap = node("div", null, "qc-grid");
  const grid = node("table");
  grid.append(node("caption", title));
  const top = grid.createTHead().insertRow();
  for (const item of headers) top.append(node("th", item));
  const body = grid.createTBody();
  for (const items of rows) {
    const tr = body.insertRow();
    for (const item of items) tr.append(node("td", item));
  }
  wrap.append(grid);
  return wrap;
}

function showDistribution(s) {
  const target = get("distribution");
  target.replaceChildren();
  if (!s.n) return;
  const values = [s.p10, s.q1, s.median, s.q3, s.p90];
  const head = node("div", null, "qc-five");
  ["P10", "Q1", "中位", "Q3", "P90"].forEach((label, i) => {
    const item = node("div", label);
    item.append(node("b", fmt(values[i])));
    head.append(item);
  });
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 300 32");
  svg.setAttribute("aria-hidden", "true");
  const span = s.p90 - s.p10;
  const [x0, x1, m, x2, x3] = values.map(v => span ? 9 + (v-s.p10)/span * 282 : 150);
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", "M" + x0 + " 16H" + x1 + "M" + x2 + " 16H" + x3 +
    "M" + x0 + " 10v12M" + x3 + " 10v12M" + x1 + " 6H" + x2 + "v20H" + x1 + "ZM" + m + " 3v26");
  svg.append(path);
  target.append(node("h3", "管径分位数 · nm"), svg, head,
    node("p", "均值 " + fmt(s.mean) + " · 样本 SD " + fmt(s.sample_sd) + " · MAD " + fmt(s.mad) + " nm"));
}

function showSummary(report) {
  const s = report.summary;
  const batch = report.scope === "batch";
  get("count").textContent = s.n + " / " + s.total;
  get("rate").textContent = s.total ? fmt(100 * s.n / s.total, 1) + "% 有效" : "暂无记录";
  get("scope-tip").textContent = batch
    ? "采用 " + report.fields.length + " / " + report.queued_images + " 个已确认的队列快照。编辑后请重新确认。"
    : s.total ? "本图已保存的标定 " + fmt(report.fields[0]?.scale, 6) + " nm/px。只读复核，不改变原始 QC。"
              : "导入图像并完成校准后，运行识别或手工测量。只有服务端正式纳入的有效直径参与统计。";
  get("qc").textContent = "正式纳入 " + s.accepted + " · 未纳入 " + (s.total - s.accepted) + " · 有效尾部点 " + s.flagged;
  get("warnings").replaceChildren(...report.warnings.map(msg => node("p", msg)));
  get("warnings").hidden = !report.warnings.length;
  get("analysis").hidden = !s.total;
  get("valid").hidden = !s.n;
  if (!s.n) {
    // Hidden inputs must not block exporting an exclusion-only report.
    for (const input of [get("scale"), get("threshold")]) {
      if (!input.validity.valid) input.value = input.defaultValue;
    }
  }
  showDistribution(s);
  const ci = report.interval;
  const basis = batch ? "图片等权均值" : "本图记录均值";
  get("estimate").textContent = basis + " " + fmt(batch ? report.image_mean : s.mean) + " nm";
  get("interval").textContent = ci
    ? "95% 条件区间 " + fmt(ci.low) + " – " + fmt(ci.high) + " nm"
    : "95% 条件区间暂不可估计";
  get("assumption").textContent = batch
    ? report.usable_images + " 张图片有有效测量，按图等权。5–5000 张可区分的图片以图均值重采样。请确认视野相互独立。"
    : "仅在本图 10–5000 条有效记录内按记录重采样。同一管重复测量或相邻测点可能使区间偏窄。";
  const parts = [];
  if (batch) parts.push(table("各图概览 · nm", ["图片", "有效/总数", "均值", "中位"],
    report.fields.map(f => [f.number + " · " + f.filename, f.n + "/" + f.total, fmt(f.mean), fmt(f.median)])));
  if (report.excluded.length) parts.push(table("未用于本次统计的原因", ["原因", "条数"],
    report.excluded.map(g => [g.label, g.total])));
  for (const [title, groups] of [["测量方法", report.methods], ["记录壁型", report.walls]]) {
    if (groups.length) parts.push(table(title + " · nm", ["分组", "有效/总数", "均值", "中位"],
      groups.map(g => [g.label, g.n + "/" + g.total, fmt(g.mean), fmt(g.median)])));
  }
  get("groups").replaceChildren(...parts);
  get("review-tip").textContent = s.fences
    ? "Q1 − 1.5 IQR 至 Q3 + 1.5 IQR 为 " + fmt(s.fences[0]) + " 至 " + fmt(s.fences[1]) + " nm。尾部点仍参与统计。"
    : "尾部筛查要求至少 8 条有效记录且四分位距大于零。";
}

export function setupReview(store) {
  const tab = document.getElementById("results-view-review");
  const scope = get("scope");
  let report, scenario, page = 0, pending = false, reviewRows = [];

  function recalculate() {
    const pct = get("scale").valueAsNumber;
    const threshold = get("threshold").valueAsNumber;
    const invalid = !Number.isFinite(pct) || !Number.isFinite(threshold) ||
      !get("scale").validity.valid || !get("threshold").validity.valid;
    const canExport = report?.summary.total && !invalid;
    for (const id of ["export-csv", "export-json"]) get(id).disabled = !canExport;
    scenario = null;
    if (!report) return;
    get("invalid").hidden = !invalid;
    get("scale-result").textContent = get("score-result").textContent = "";
    if (invalid) return;
    scenario = sensitivity(report, threshold, pct);
    if (scenario.scale_range_nm) get("scale-result").textContent =
      "按记录加权的均值范围 " + scenario.scale_range_nm.map(v => fmt(v)).join(" – ") + " nm";
    get("score-result").textContent = scenario.scored
      ? "已评分自动记录 " + scenario.scored + " 条 → 保留 " + scenario.retained +
        " 条，均值 " + fmt(scenario.scored_mean) + " → " + fmt(scenario.retained_mean) + " nm。"
      : "缺少带检测置信度的有效自动记录，不计算筛选影响。";
  }

  function locate(id) {
    const state = store.getState();
    const records = [...state.measurements].sort((a,b) =>
      ((a.diameter_nm || 0) - (b.diameter_nm || 0)) * (state.ui.sortDescending ? -1 : 1));
    const index = records.findIndex(r => r.measurement_id === id);
    if (index < 0 || pending) return;
    store.dispatch({ type: "SELECT_MEASUREMENT", payload: id });
    store.dispatch({ type: "UI_PATCH", payload: { page: Math.floor(index / state.ui.pageSize) + 1 } });
    document.getElementById("tab-measurements").click();
    document.querySelector("#results-tbody .is-selected")?.scrollIntoView({ block: "nearest" });
  }

  function list() {
    const lines = get("records");
    const pages = Math.max(1, Math.ceil(reviewRows.length / 10));
    get("position").textContent = (page+1) + " / " + pages;
    get("prev").disabled = !page;
    get("next").disabled = page >= pages-1;
    get("nav").hidden = pages === 1;
    lines.replaceChildren();
    for (const r of reviewRows.slice(page*10, page*10+10)) {
      const clickable = scope.value === "current" && r.measurement_id;
      const row = node(clickable ? "button" : "div", null, "qc-row");
      const prefix = scope.value === "batch" ? "图 " + r.field + " · " : "";
      row.append(node("b", prefix + "#" + r.index + "  " + fmt(r.diameter_nm) + " nm"),
        node("span", r.flagged ? "尾部点 · 仍纳入" : r.reason),
        node("small", clickable ? "定位 ↗" : r.method));
      if (clickable) {
        row.type = "button";
        row.addEventListener("click", () => locate(r.measurement_id));
      }
      lines.append(row);
    }
    if (!reviewRows.length) lines.append(node("p", "没有需要单列复核的记录。"));
  }

  function render() {
    if (tab.hidden) return;
    const state = store.getState();
    const batch = scope.value === "batch";
    const busy = !batch && (pending || state.ui.analysisPending || state.ui.imageLoading ||
      ["queued","running","cancelling"].includes(state.task?.state));
    get("wait").hidden = !busy;
    get("output").hidden = busy;
    if (busy) { report = null; recalculate(); return; }
    if (!report) {
      report = makeReview(state, scope.value);
      showSummary(report);
      reviewRows = report.rows.filter(r => !r.valid || r.flagged);
      page = 0;
      list();
      recalculate();
    }
  }
  function save(format) {
    if (!report || !scenario || !report.summary.total) return;
    const data = format === "csv" ? reviewCsv(report, scenario) :
      JSON.stringify({ ...report, scenario, exported_at: new Date().toISOString() }, null, 2);
    const type = format === "csv" ? "text/csv;charset=utf-8" : "application/json";
    const anchor = node("a");
    anchor.href = URL.createObjectURL(new Blob([data], { type }));
    anchor.download = "TEM-QC-" + report.scope + "." + format;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(anchor.href), 1500);
  }
  get("export-csv").onclick = () => save("csv");
  get("export-json").onclick = () => save("json");
  get("prev").onclick = () => { page--; list(); };
  get("next").onclick = () => { page++; list(); };
  get("threshold").oninput = get("scale").oninput = recalculate;
  scope.onchange = () => { report = null; render(); };
  new MutationObserver(render).observe(tab, { attributes: true, attributeFilter: ["hidden"] });
  store.subscribe((state, action) => {
    if (action.type === "SESSION_RECEIVED") pending = true;
    if (action.type === "STATISTICS_RECEIVED" || action.type === "RESET_IMAGE_STATE") pending = false;
    if (action.type === "BATCH_RECEIVED") {
      get("batch").disabled = !state.batch.items.some(item => item.saved && item.status === "saved" && item.hasCheckpoint);
      if (get("batch").disabled) scope.value = "current";
    }
    if (["SESSION_RECEIVED", "MEASUREMENTS_RECEIVED", "STATISTICS_RECEIVED",
      "RESET_IMAGE_STATE", "BATCH_RECEIVED"].includes(action.type)) report = null;
    render();
  });
}
