import test from "node:test";
import assert from "node:assert/strict";
import { makeReview, reviewCsv, sensitivity } from "../static/js/features/qc-review.js";

const measurement = (value, index) => ({
  measurement_id: String(index), diameter_nm: value, source: "yolo", image_revision: 7,
  included_in_statistics: true, confidence: index % 2 ? .99 : .43, wall_type: "SWCNT",
  qc_status: "passed", p1: [40, 42], p2: [42, 42], session_token: "sensitive",
});
const state = data => ({
  measurements: data, statistics: {included_count: data.filter(r => r.included_in_statistics === true).length},
  snapshot: {image: {filename:"=formula", revision:7, sha256:"sample", content_url:"sensitive"},
    calibration: {nm_per_pixel:.5}},
  batch:{items:[],measurements:[]},
});

test("QC is strict and diagnostics never restore rejected or stale values", () => {
  const rows = [
    measurement(2,0),
    {...measurement(200,1), included_in_statistics:false, reject_reason:"not eligible"},
    {...measurement(300,2), included_in_statistics:"true"},
    {...measurement(3,3), qc_status:"stale"},
    {...measurement(4,4), image_revision:6},
    ...[null, NaN, Infinity, 0, -1].map(measurement),
  ];
  const data = state(rows);
  const report = makeReview(data, "current");
  assert.equal(report.summary.total, rows.length);
  assert.equal(report.summary.n, 1);
  assert.equal(report.summary.mean, 2);
  assert.equal(report.summary.sample_sd, null);
  assert.equal(report.interval, null);
  assert.ok(report.warnings.length);
  assert.equal(report.excluded.reduce((s,g) => s+g.total,0), rows.length-1);
  assert.equal(data.measurements[3].included_in_statistics,true);
  data.snapshot.calibration.nm_per_pixel = null;
  assert.equal(makeReview(data,"current").summary.n,0);
});

test("P10, P90, MAD, bootstrap, and IQR flags leave all official valid records in place", () => {
  const data = state([1,2,3,4,5,6,7,8,9,100].map(measurement));
  const report = makeReview(data,"current");
  assert.deepEqual([report.summary.n,report.summary.mean,report.summary.median,report.summary.mad], [10,14.5,5.5,2.5]);
  assert.equal(report.summary.p10, 1.9);
  assert.ok(Math.abs(report.summary.p90-18.1)<1e-8);
  assert.equal(report.summary.flagged, 1);
  assert.equal(report.rows.at(-1).valid, true);
  assert.equal(report.interval.unit, "measurement");
  assert.ok(report.interval.low<14.5 && report.interval.high>14.5);
  assert.deepEqual(makeReview(data, "current").interval, report.interval);
  assert.ok(!Object.hasOwn(data.measurements.at(-1),"flagged"));
  data.statistics.included_count=9;
  assert.equal(makeReview(data,"current").interval,null);
});

test("confidence scenario excludes manual, unknown and out-of-domain scores and keeps calibration uncertainty separate", () => {
  const data = state([measurement(1,0),measurement(3,1),
    {...measurement(4,2),source:"manual",confidence:1,measurement_confidence:.9},
    {...measurement(5,3),confidence:null,measurement_confidence:.95},
    {...measurement(7,4),confidence:2}]);
  const report = makeReview(data,"current");
  const check = sensitivity(report,.5,10);
  assert.deepEqual([check.scored,check.retained,check.scored_mean,check.retained_mean],[2,1,2,3]);
  assert.deepEqual(check.scale_range_nm,[3.6,4.4]);
  assert.equal(report.summary.mean,4);
  assert.throws(()=>sensitivity(report,-1,5));
  assert.throws(()=>sensitivity(report,.9,NaN));
  assert.throws(()=>sensitivity(report,null,0));
  assert.equal(sensitivity(report,1,0).retained_mean,null);
});

function batchState() {
  const data = state([]);
  for(let i=0;i<7;i++){
    const n = i===0 ? 10 : i===5 ? 0 : 1;
    data.batch.items.push({id:i,name:"name",imageHash:"abc"+i, imageRevision:7,nmPerPixel:.25,
      includedCount:n, saved:i!==6, status:i===6?"review":"saved", hasCheckpoint:true});
    for(let j=0;j<n;j++) data.batch.measurements.push({...measurement(i+1,j),batch_item_id:i});
  }
  return data;
}

test("image-weighted bootstrap only uses confirmed valid fields, not pooled rows", () => {
  const data = batchState();
  const r = makeReview(data, "batch");
  assert.deepEqual([r.queued_images,r.fields.length,r.usable_images,r.summary.n],[7,6,5,14]);
  assert.equal(r.summary.mean, 24/14);
  assert.equal(r.image_mean, 3);
  assert.equal(r.interval.unit,"image");
  assert.ok(r.interval.low<3 && r.interval.high>3);
  assert.equal(r.rows.at(-1).field,5);
  data.batch.items[0].imageHash=data.batch.items[1].imageHash;
  assert.equal(makeReview(data,"batch").interval,null);
  data.batch.items[0].imageHash=null;
  assert.equal(makeReview(data,"batch").interval,null);
});

test("missing measurements and zero spread cannot fabricate a confidence interval", () => {
  for (const n of [0,1,7,12]) {
    const r=makeReview(state(Array(n).fill(1).map(measurement)),"current");
    assert.equal(r.interval,null);
    assert.equal(r.summary.flagged,0);
    assert.equal(r.summary.median,n?1:null);
  }
});

test("trace export protects spreadsheet cells and does not serialize private session fields", () => {
  const r = makeReview(state([measurement(1,1),
    {...measurement(2,2),included_in_statistics:false,reject_reason:" @reject"}]),"current");
  const scenario=sensitivity(r,.5,2);
  const csv=reviewCsv(r,scenario);
  assert.match(csv, /'=formula/);
  assert.match(csv, /'@reject/);
  assert.ok(csv.includes("measurement_id") && csv.includes("sha256") && csv.includes("qc_status"));
  assert.doesNotMatch(csv + JSON.stringify(r), /sensitive|session_token|content_url/);
});
