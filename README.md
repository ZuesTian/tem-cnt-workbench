# TEM CNT Workbench

TEM 碳纳米管分析的静态浏览器前端，连接独立部署的 TEM 分析 API。

**[打开当前在线工作台](https://tem-cnt.47.236.76.214.nip.io/)** · [全部 CNT 工具](https://zuestian.github.io/Cnanotools/)

## 仓库职责

本仓库保存 `index.html` 和 `static/` 前端资源。分析 API、模型权重和训练数据由后端部署维护。

GitHub Pages 地址：[zuestian.github.io/tem-cnt-workbench](https://zuestian.github.io/tem-cnt-workbench/)。静态页面调用的接口版本应与后端匹配，日常使用以上方当前在线工作台为入口。

## 本地预览

```bash
python -m http.server 8080
```

打开 `http://127.0.0.1:8080/`。自动分析功能需要可访问的 TEM API。

在项目根目录运行 `node --test tests/workspace.test.mjs` 可检查重复提交、切图保护、重试上限和禁用存储下的会话行为。浏览器拒绝会话存储时，当前页面仍能使用内存会话，刷新后可能无法找回任务。批处理期间请通过批处理队列切换图像，退出队列后可重新拖入外部文件。

## 目录

| 路径 | 内容 |
| --- | --- |
| `index.html` | 工作台页面 |
| `static/` | JavaScript、样式和图标 |
| `.nojekyll` | GitHub Pages 静态资源配置 |

## 质控复核

选择结果区的「质控复核」，检查当前图或批处理队列中已确认的快照。仅服务端明确纳入、标定有效、管径为正且无版本冲突的测量参与复核分布。清单中的尾部点仍参与统计。检测分数筛选与标定变化仅用于敏感性分析。导出 CSV 或 JSON 包含文件名、图片摘要、测点坐标和复核参数，分享前请检查这些字段。

单图按测量记录重采样，批次按有有效记录的图像均值等权重采样。区间均为有条件的均值估计，未计入比例尺系统误差、漏检与取景偏差。重复视野或同一根管多次测量会降低有效样本量，图片摘要只能识别内容完全相同的文件。

运行 `node --test` 检查统计、导出与工作台回归。安装 Python Playwright、Pillow 和 Edge 后可运行 `python tests/browser_review.py`。该测试在浏览器中使用合成图与模拟 API，覆盖手工测量、批次恢复、窄屏、深色与下载，不涉及真实模型或生产会话。
