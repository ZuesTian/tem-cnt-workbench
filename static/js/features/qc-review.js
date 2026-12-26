import { quantile, summarizeDistribution } from "./histogram.js";

const positive = x => Number.isFinite(x) && x > 0;
const word = x => typeof x === "string" && x.trim() ? x.trim() : "";
const pair = x => Array.isArray(x) && x.length === 2 && x.every(Number.isFinite) ? [...x] : null;
const average = xs => xs.length ? xs.reduce((sum, v) => sum + v, 0) / xs.length : null;
const sorted = xs => [...xs].sort((a, b) => a - b);

// Fixed seed for repeatable review exports, never for cryptographic purposes.
function meanInterval(values, unit) {
  if (values.length < (unit === "image" ? 5 : 10) || values.length > 5000 ||
      values.every(v => v === values[0])) return null;
  let seed = 20261227;
  const means = [];
  for (let b = 0; b < 2000; b++) {
    let sum = 0;
    for (let i = 0; i < values.length; i++) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      sum += values[Math.floor((seed >>> 0) / 4294967296 * values.length)];
    }
    means.push(sum / values.length);
  }
  means.sort((a, b) => a - b);
  return { unit, replicates: means.length, seed: 20261227,
    low: quantile(means, .025), high: quantile(means, .975) };
}

function rowFor(m, field, position) {
  const accepted = m.included_in_statistics === true;
  let reason = "";
  if (!accepted) reason = word(m.reject_reason) || word(m.qc_status) || "未通过正式 QC";
  else if (!positive(field.scale)) reason = "缺少有效标定";
  else if (["rejected", "stale"].includes(m.qc_status)) reason = "QC 状态冲突";
  else if (!positive(m.diameter_nm)) reason = "缺少正的有限直径";
  else if (field.revision != null && m.image_revision != null && m.image_revision !== field.revision)
    reason = "图像版本不一致";
  const source = word(m.source);
  const auto = source !== "manual" && (Number.isInteger(m.detection_index) ||
    ["auto", "automatic", "yolo", "model"].includes(source.toLowerCase()));
  const scored = auto && Number.isFinite(m.confidence) && m.confidence >= 0 && m.confidence <= 1;
  // Keep a field allowlist. In particular, never serialize an entire session or checkpoint.
  return {
    field: field.number, index: m.index ?? position + 1,
    measurement_id: word(m.measurement_id), run_id: word(m.run_id),
    image_revision: m.image_revision ?? null, detection_index: m.detection_index ?? null,
    method: source === "manual" ? "手工" : word(m.source_method || m.method || source) || "未知",
    source, wall: word(m.reported_wall_type || m.wall_type || m.tube_type) || "未知",
    diameter_nm: positive(m.diameter_nm) ? m.diameter_nm : null,
    diameter_px: positive(m.diameter_px ?? m.diameter_pixels) ? (m.diameter_px ?? m.diameter_pixels) : null,
    p1: pair(m.p1 || m.point1), p2: pair(m.p2 || m.point2),
    scale_status: word(m.scale_status), created_at: word(m.created_at),
    confidence: scored ? m.confidence : null,
    qc_version: m.qc_schema_version ?? null, qc_status: word(m.qc_status),
    included_in_statistics: accepted, valid: !reason, reason, flagged: false
  };
}

function groups(records, by) {
  const mapped = new Map();
  for (const row of records) {
    const label = by(row);
    if (!mapped.has(label)) mapped.set(label, []);
    mapped.get(label).push(row);
  }
  return [...mapped.entries()].map(([label, rows]) => {
    const d = sorted(rows.filter(r => r.valid).map(r => r.diameter_nm));
    return { label, total: rows.length, n: d.length, median: quantile(d, .5), mean: average(d) };
  }).sort((a, b) => b.total - a.total);
}

export function makeReview(state, scope) {
  const batch = scope === "batch";
  const image = state.snapshot?.image;
  const saved = state.batch.items.filter(item => item.saved && item.status === "saved" && item.hasCheckpoint);
  const fields = batch ? saved.map((item, i) => ({
    number: i + 1, filename: item.name, sha256: item.imageHash, revision: item.imageRevision,
    scale: item.nmPerPixel, expected: item.includedCount,
  })) : [{
    number: 1, filename: image?.filename || "当前图像", sha256: image?.sha256 ?? null,
    revision: image?.revision ?? null, scale: state.snapshot?.calibration?.nm_per_pixel ?? null,
    expected: state.statistics?.included_count ?? null,
  }];
  const byId = new Map(saved.map((item, i) => [item.id, fields[i]]));
  const rows = [];
  for (const m of batch ? state.batch.measurements : state.measurements) {
    const field = batch ? byId.get(m.batch_item_id) : fields[0];
    if (field) rows.push(rowFor(m, field, rows.length));
  }
  const valid = rows.filter(r => r.valid);
  const d = sorted(valid.map(r => r.diameter_nm));
  const stats = summarizeDistribution(d);
  const summary = {
    n: d.length, total: rows.length, accepted: rows.filter(r => r.included_in_statistics).length,
    mean: stats.mean, median: stats.median, sample_sd: d.length > 1 ? stats.sampleStd : null,
    p10: quantile(d, .1), q1: stats.q1, q3: stats.q3, p90: quantile(d, .9), iqr: stats.iqr,
    mad: quantile(sorted(d.map(v => Math.abs(v - stats.median))), .5), flagged: 0
  };
  if (d.length >= 8 && stats.iqr > 0) {
    summary.fences = [stats.q1 - 1.5 * stats.iqr, stats.q3 + 1.5 * stats.iqr];
    for (const row of valid) {
      row.flagged = row.diameter_nm < summary.fences[0] || row.diameter_nm > summary.fences[1];
      if (row.flagged) summary.flagged++;
    }
  }
  const warnings = [];
  if (summary.n !== summary.accepted) warnings.push("部分纳入项的标定、版本或数值无效，已单独标明并暂停区间估计。");
  if (summary.n && !summary.fences) warnings.push("有效记录不足 8 条或四分位距为零，不做尾部筛查。");
  const fieldRows = fields.map(() => []);
  for (const row of rows) fieldRows[row.field-1].push(row);
  fields.forEach((field, i) => {
    const records = fieldRows[i];
    const values = sorted(records.filter(r => r.valid).map(r => r.diameter_nm));
    Object.assign(field, { total: records.length, n: values.length, mean: average(values), median: quantile(values, .5) });
  });
  const mismatch = fields.some(field => (field.expected != null || field.total) && field.expected !== field.n);
  if (mismatch) warnings.push("有效数与统计快照不一致，请刷新或重新确认该图。");
  const used = fields.filter(field => field.n);
  const means = sorted(used.map(field => field.mean));
  const noHash = used.some(field => !field.sha256);
  const duplicate = new Set(used.filter(field => field.sha256).map(field => field.sha256)).size <
    used.filter(field => field.sha256).length;
  if (batch && noHash) warnings.push("部分图片缺少摘要，无法排除重复视野，暂停区间估计。");
  if (batch && duplicate) warnings.push("发现重复图像摘要，汇总仍按队列逐项计算，暂停区间估计。");
  if (batch && fields.length > means.length)
    warnings.push("已确认图片中有 " + (fields.length - means.length) + " 张没有有效测量，不计入图片均值。");
  const interval = mismatch || summary.n !== summary.accepted || (batch && (noHash || duplicate)) ? null :
    meanInterval(batch ? means : d, batch ? "image" : "measurement");
  return {
    schema: "tem-qc-review-1", scope, fields, summary, rows, warnings, interval,
    image_mean: average(means), usable_images: means.length, queued_images: batch ? state.batch.items.length : 1,
    methods: groups(rows, r => r.method), walls: groups(rows, r => r.wall),
    excluded: groups(rows.filter(row => !row.valid), r => r.reason)
  };
}

export function sensitivity(report, threshold, pct) {
  if (!Number.isFinite(threshold) || !Number.isFinite(pct) ||
      threshold < 0 || threshold > 1 || pct < 0 || pct > 25) throw new RangeError("检查参数范围");
  const scored = report.rows.filter(row => row.valid && row.confidence != null);
  const kept = scored.filter(row => row.confidence >= threshold);
  const center = report.summary.mean;
  return {
    threshold, scored: scored.length, retained: kept.length,
    scored_mean: average(scored.map(r => r.diameter_nm)), retained_mean: average(kept.map(r => r.diameter_nm)),
    scale_perturbation_pct: pct,
    scale_range_nm: center == null ? null : [center*(1-pct/100), center*(1+pct/100)]
  };
}

function csvCell(value) {
  if (value == null) return "";
  if (Array.isArray(value)) value = JSON.stringify(value);
  if (typeof value !== "string") return String(value);
  if (/^[\s\uFEFF]*[=+@-]/.test(value)) value = "'" + value;
  return '"' + value.replaceAll('"', '""') + '"';
}

export function reviewCsv(report, scenario) {
  const lines = [[report.schema, report.scope, "unit", "nm", "image_mean", report.image_mean,
    "usable_images", report.usable_images, "queued_images", report.queued_images]];
  function add(label, items) {
    if (!items.length) return;
    const keys = Object.keys(items[0]);
    lines.push([], [label], keys);
    for (const row of items) lines.push(keys.map(key => row[key]));
  }
  add("SUMMARY", [report.summary]);
  if (report.interval) add("MEAN_BOOTSTRAP_95", [report.interval]);
  add("SENSITIVITY_ONLY", [scenario]);
  add("FIELDS", report.fields);
  add("METHODS", report.methods);
  add("WALL_LABELS", report.walls);
  add("EXCLUSIONS", report.excluded);
  add("WARNINGS", report.warnings.map(warning => ({ warning })));
  add("RECORDS", report.rows);
  return "\uFEFF" + lines.map(row => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
