# SIP2IM 品牌素材 / Brand assets

当前唯一视觉母版是 [sip2im-soft-pillow-master.png](sip2im-soft-pillow-master.png)，用户于 2026-12-02 明确选择 `02-soft-pillow.png` 全面使用。保留原图的枕形紫色底座、粉色听筒、白色箭头和蓝色纸飞机圆牌；不重新生图或改变轮廓。母版为 1024×1024 RGBA PNG，四周和底部保留真正 Alpha 透明。

The approved 02 Soft Pillow master is used by Android, the console, browser icons and README branding. Derivatives only trim transparent margins, resize or add platform-required backing; the artwork is not redrawn.

| 用途 / Use | 素材与规则 / Asset and rule |
| --- | --- |
| 通用母版 | `sip2im-soft-pillow-master.png`；SHA-256 `fb890014397b017cbe569621f41d19f10477f59ac23f635c84ca79e8624e2faa` |
| 文档标志 | `sip2im-logo.png`、`sip2im-icon-1024.png`、`sip2im-logo-source.png` 均是母版的字节相同别名 |
| Android | `android-soft-pillow-master.png` 为字节相同别名；五套密度和 App 标志由 `tools/export-android-brand.py` 生成，`tools/check-android-brand.py [APK]` 校验 |
| Android 自适应 / adaptive | 108dp 前景中央60dp放置完整轮廓，背景 `#D5C0F4`，由启动器决定最终遮罩；见 `android-soft-pillow-preview.png` |
| Android 通知 / notification | 大图使用彩色品牌图；smallIcon 保持 Android 单色语义图，避免整块白方形 |
| Web | `web/public/` 下 favicon、192/512、sidebar mark；`tools/build-brand-assets.py` 导出，`--check` 检查尺寸/Alpha/字节与清单；CSS contain，不二次裁圆角 |
| Apple touch | 180px，无Alpha；按平台要求在透明外侧填匹配的 `#C9B6F2`，不是白边/黑边 |
| 历史概念 | `archive/T13-original-concept.png` 仅保留来历，不用于当前界面 |

重新生成 / Rebuild from the repository root:

```bash
python tools/export-android-brand.py
python tools/check-android-brand.py
python tools/build-brand-assets.py
python tools/build-brand-assets.py --check
```

实机局部证据：[启动器图标](launcher-soft-pillow.png) · [通知品牌大图](notification-soft-pillow.png)。截图仅保留本项目区域，排除壁纸、其他通知及号码。

全平台定稿及交付范围见 [定稿记录](../../design/20261202-SoftPillow全平台定稿.md)。

Web/document derivative hashes are recorded in [manifest.json](manifest.json). Current console screenshots are rendered from the synthetic demo. Current App status/checks/settings captures come from the upgraded phone with SIM numbers redacted; no real message/call content views were opened. Pre-pillow binding/history examples are explicitly archived.
