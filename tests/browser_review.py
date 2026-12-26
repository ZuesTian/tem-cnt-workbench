"""Exercise the actual result panel, manual line and saved queue against synthetic API responses."""
from io import BytesIO
import json
from pathlib import Path
import sys
from urllib.parse import urlsplit

from PIL import Image, ImageDraw
from playwright.sync_api import expect, sync_playwright


def run(browser, root):
    page = browser.new_page(viewport={"width": 1440, "height": 940}, locale="zh-CN")
    page.set_default_timeout(7000)
    buffer = BytesIO()
    source = Image.new("L", (640, 480), 230)
    ImageDraw.Draw(source).rectangle((60, 210, 580, 270), fill=55)
    source.save(buffer, "PNG")
    image = dict(filename="synthetic.png", sha256="a"*64, revision=7, width=640, height=480,
                 content_url="/api/check.png", original_url="/api/check.png")
    calibration = dict(nm=10, pixels=100, nm_per_pixel=0.1)
    session = dict(image=None, calibration=None)
    measurements, errors = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def route(handler):
        req = handler.request
        path = urlsplit(req.url).path
        headers = {"Access-Control-Allow-Origin":"*", "Access-Control-Allow-Headers":"*",
                   "Access-Control-Allow-Methods":"GET,POST,OPTIONS"}
        if req.method == "OPTIONS":
            return handler.fulfill(status=204, headers=headers)
        if path.startswith("/api/"):
            included = sum(item["included_in_statistics"] for item in measurements)
            if path == "/api/check.png":
                return handler.fulfill(content_type="image/png", body=buffer.getvalue(), headers=headers)
            if path == "/api/session":
                body = session
            elif path == "/api/config":
                body = dict(public_mode=True, features=dict(batch_queue=True, editable_checkpoints=True))
            elif path == "/api/image/upload":
                measurements.clear()
                session.update(image=image, calibration=None)
                body = session
            elif path == "/api/scale/set":
                session["calibration"] = calibration
                body = dict(session=session, nm_per_pixel=.1)
            elif path == "/api/measure/manual":
                row = dict(measurement_id="manual", source="manual", diameter_nm=6.0,
                           included_in_statistics=True, image_revision=7, **req.post_data_json)
                measurements.append(row)
                body = dict(session=session, measurement=row)
            elif path == "/api/data/measurements":
                body = dict(items=measurements)
            elif path == "/api/data/statistics":
                body = dict(total_count=len(measurements), included_count=included,
                            excluded_count=len(measurements)-included, diameter={})
            elif path == "/api/session/restore":
                checkpoint = req.post_data_json["checkpoint"]
                session.update(image=checkpoint["image"], calibration=calibration)
                measurements[:] = checkpoint["measurements"]
                body = dict(session=session)
            else:
                errors.append(path)
                return handler.abort()
            return handler.fulfill(json={"data": body}, headers=headers)
        file = root / (path.strip("/") or "index.html")
        mime = {".js":"text/javascript",".css":"text/css",".html":"text/html",".webp":"image/webp"}
        if file.is_file() and file.resolve().is_relative_to(root):
            return handler.fulfill(body=file.read_bytes(), content_type=mime.get(file.suffix,"image/png"))
        return handler.abort()

    def download(kind):
        with page.expect_download() as event:
            page.click("#review-export-" + kind)
        return event.value.path().read_text(encoding="utf-8-sig")

    page.route("**/*", route)
    page.goto("http://localhost/", wait_until="networkidle")
    page.click("#tab-review")
    expect(page.locator("#review-count")).to_have_text("0 / 0")
    expect(page.locator("#review-export-json")).to_be_disabled()
    page.set_input_files("#file-input", {"name":"synthetic.png","mimeType":"image/png","buffer":buffer.getvalue()})
    expect(page.locator("#image-filename")).to_have_text("synthetic.png")
    page.fill("#scale-nm","10")
    page.fill("#scale-px","100")
    # Simulate a slow statistics refresh after the calibration is already displayed.
    page.evaluate("""() => {
      const original = window.fetch;
      window.fetch = async (...args) => {
        const response = await original(...args);
        if (response.url.includes('/api/data/statistics')) {
          window.fetch = original;
          await new Promise(resolve => window.releaseStats = resolve);
        }
        return response;
      };
    }""")
    page.click("#btn-apply-scale")
    page.wait_for_function("typeof window.releaseStats === 'function'")
    page.click("#btn-measure-mode")
    page.evaluate("window.releaseStats()")
    expect(page.locator("#toast-region")).to_contain_text("比例尺已保存")
    expect(page.locator("#btn-measure-mode")).to_have_attribute("aria-pressed", "true")
    rect = page.locator("#main-canvas").bounding_box()
    x, y = rect["x"] + rect["width"]/2, rect["y"] + rect["height"]/2
    page.mouse.move(x,y-30)
    page.mouse.down()
    page.mouse.move(x,y+30,steps=6)
    page.mouse.up()
    expect(page.locator("#review-count")).to_have_text("1 / 1")
    assert json.loads(download("json"))["summary"]["mean"] == 6
    assert "manual" in download("csv")
    measurements.extend(dict(source="auto", source_method="normal", detection_index=i,
                              measurement_id="auto-"+str(i), index=i+2, image_revision=7, diameter_nm=float(i+1),
                              p1=[100,90+i*8], p2=[120,90+i*8], confidence=.3 if i < 5 else .95,
                              included_in_statistics=i < 10, reject_reason="人工复核" if i >= 10 else None)
                        for i in range(12))
    page.reload(wait_until="networkidle")
    page.click("#tab-review")
    expect(page.locator("#review-count")).to_have_text("11 / 13")
    expect(page.locator("#review-interval")).to_contain_text("区间")
    page.locator("#review-valid summary").click()
    expect(page.locator("#review-score-result")).to_contain_text("保留 5")
    page.fill("#review-threshold",".98")
    expect(page.locator("#review-score-result")).to_contain_text("保留 0")
    page.fill("#review-scale","30")
    expect(page.locator("#review-export-csv")).to_be_disabled()
    page.fill("#review-scale","5")
    assert json.loads(download("json"))["scenario"]["scale_perturbation_pct"]==5
    page.locator("#review-records button").first.click()
    expect(page.locator("#results-tbody .is-selected")).to_have_count(1)
    page.click("#tab-review")
    for width in (1440,1280,960,390,320):
        page.set_viewport_size({"width":width,"height":900})
        if width==960:
            page.click("#btn-results-drawer")
        if width==390:
            page.click("[data-theme-toggle]")
        page.locator("#review-distribution").scroll_into_view_if_needed()
        page.wait_for_timeout(240)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth+1"), width
        assert page.locator("#results-view-review").evaluate("el=>el.scrollWidth<=el.clientWidth+1"), width
    page.set_viewport_size({"width":1440,"height":900})
    awaitable = """async ({image, calibration}) => {
      const {BatchStorage} = await import('/static/js/features/batch-storage.js');
      const items = Array.from({length:5},(_,i) => ({
        id: 'image-' + i, name: i+'.png', path: i+'.png', file:new File(['test'], i+'.png'),
        saved: true, status: 'saved',
        checkpoint: {image: {...image,sha256:'digest'+i}, calibration,
          statistics: {included_count:1},
          measurements:[{included_in_statistics:true, diameter_nm:i+1, measurement_id:'entry-'+i}]}
      }));
      items.push({id:'reject',name:'reject.png',path:'reject.png',file:new File(['test'], 'reject.png'),
        saved:true, status:'saved',
        checkpoint:{image:{...image,sha256:'reject'},calibration,statistics:{included_count:0},
          measurements:[{measurement_id:'reject',included_in_statistics:false,reject_reason:'QC rejected'}]}});
      await new BatchStorage().saveBatch({id:'active',batchId:'test',folderName:'synthetic',items,currentIndex:5});
    }"""
    page.evaluate(awaitable, dict(image=image,calibration=calibration))
    page.reload(wait_until="networkidle")
    page.click("#tab-review")
    page.select_option("#review-scope","batch")
    expect(page.locator("#review-count")).to_have_text("5 / 6")
    report = json.loads(download("json"))
    assert report["interval"]["unit"] == "image" and report["image_mean"] == 3
    page.locator("#review-valid summary").click()
    page.fill("#review-scale","-1")
    expect(page.locator("#review-export-json")).to_be_disabled()
    page.select_option("#review-scope","current")
    expect(page.locator("#review-count")).to_have_text("0 / 1")
    assert json.loads(download("json"))["excluded"][0]["label"] == "QC rejected"
    assert not errors, errors
    page.close()
    print(root.name, "manual, QC, interval, saved fields, CSV, JSON, dark, 320–1440 px OK")


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="msedge",headless=True)
        for path in sys.argv[1:] or [Path(__file__).resolve().parents[1]]:
            run(browser, Path(path).resolve())
        browser.close()
