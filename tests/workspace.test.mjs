import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {WorkspaceRenderer} from "../static/js/ui/workspace-renderer.js";
import {AnalysisController} from "../static/js/features/analysis.js";
import {WorkflowController} from "../static/js/features/workflow.js";
import {createStore, initialState} from "../static/js/state/store.js";
import {ApiClient, SESSION_HEADER} from "../static/js/api/client.js";

test("a loaded image preserves public-mode model restrictions", () => {
  const fields = new Map();
  globalThis.document = {body:{classList:{contains: () => true}}, querySelector(name) {
    if (!fields.has(name)) fields.set(name, {value:1, classList:{toggle() {}}});
    return fields.get(name);
  }};
  try {
    new WorkspaceRenderer({}).renderControls({image:true, active:false, unavailable:false, scaleSet:true, hasResults:true});
    assert.equal(fields.get("#model-path").disabled, true);
    assert.equal(fields.get("#enable-tta").disabled, true);
    assert.equal(fields.get("#iou-threshold").disabled, false);
  } finally { delete globalThis.document; }
});

test("all workspace controls have unique IDs", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(ids.length, new Set(ids).size);
});

function setup(t, api, refresh = async () => {}) {
  globalThis.document = {querySelector: () => ({addEventListener() {}, value: "0.5"})};
  globalThis.window = {setTimeout, clearTimeout};
  t.after(() => { delete globalThis.document; delete globalThis.window; });
  const store = createStore({
    ...initialState,
    snapshot: {image: {revision: 1}, calibration: {nm_per_pixel: 2}},
  });
  const messages = [];
  const toast = {show: message => messages.push(message)};
  const controller = new AnalysisController({store, api, toast, refresh});
  t.after(() => controller.destroy());
  return {store, controller, messages, toast};
}

test("loading the model blocks a second submission and external file drop", async t => {
  let submissions = 0;
  const api = {
    publicMode: true,
    loadModel: async () => ({path: "model", sha256: "sha"}),
    startDetection: async () => ({state: "running", task_id: ++submissions}),
    getTask: async () => ({state: "completed", result: {}}),
  };
  const {store, controller, toast} = setup(t, api);
  const pending = controller.start();
  assert.equal(store.getState().ui.analysisPending, true);
  const workflow = Object.assign(Object.create(WorkflowController.prototype), {store, toast});
  const repeated = controller.start();
  const dropped = workflow.upload({name: "other.png"});
  assert.equal(await dropped, null);
  await Promise.all([pending, repeated]);
  assert.equal(submissions, 1);
  assert.equal(store.getState().ui.analysisPending, false);
});

test("a changed image during startup cannot inherit the previous ROI", async t => {
  let started = false;
  const {controller, store} = setup(t, {
    publicMode: true,
    loadModel: async () => ({path: "model", sha256: "sha"}),
    startDetection: () => { started = true; },
  });
  const pending = controller.start();
  store.dispatch({type: "SESSION_RECEIVED", payload: {image: {revision: 2}}});
  assert.equal(await pending, null);
  assert.equal(started, false);
  assert.equal(store.getState().ui.analysisPending, false);
});

test("a failed result refresh stops retrying after five attempts", async t => {
  let attempts = 0;
  const {controller, messages} = setup(t, {
    getTask: async () => ({state: "completed", result: {}}),
  }, async () => { attempts++; throw new Error("offline"); });
  window.setTimeout = fn => { if (attempts <= 5) queueMicrotask(fn); };
  controller.resume("task");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(attempts, 5);
  assert.match(messages.at(-1), /刷新页面/);
});

test("private mode retains the session in memory if storage is denied", t => {
  globalThis.window = {get sessionStorage() { throw new Error("denied"); }};
  t.after(() => { delete globalThis.window; });
  const client = new ApiClient({baseUrl: ""});
  client.rememberSession(new Response(null, {headers: {[SESSION_HEADER]: "sid"}}));
  assert.equal(client.makeHeaders({}).get(SESSION_HEADER), "sid");
});
