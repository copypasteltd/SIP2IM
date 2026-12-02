# SIP2IM · 02 Soft Pillow 全平台定稿

用户选择：全面使用 02-soft-pillow.png。母版为 [sip2im-soft-pillow-master.png](../media/brand/sip2im-soft-pillow-master.png)，SHA-256 为 `fb890014397b017cbe569621f41d19f10477f59ac23f635c84ca79e8624e2faa`，1024×1024 RGBA。

| 编号 | 范围 | 实施 |
| --- | --- | --- |
| B01 | App | 五套 mdpi–xxxhdpi legacy/round/adaptive 资源、App 页头标志，同源母版；versionCode 3 |
| B02 | Android 通知 | 彩色 largeIcon 使用02；smallIcon遵循Android单色规则，继续表达后台服务状态 |
| B03 | Web | 侧栏、登录页、favicon、192/512和Apple touch全部重新导出，URL版本化，移除CSS第二次圆角裁切 |
| B04 | README | 页首品牌图和中英说明统一；49张后台与9张当前App截图重新采集，SIM号码遮挡；旧图标的绑定/记录合成示例移入archive并明确标注 |
| B05 | 文档资产 | 旧T13概念移至archive，当前logo/source/icon别名与母版字节一致；导出脚本和hash清单入库 |
| B06 | 平台例外 | 普通PNG保留透明外缘和底部；Android自适应图标及Apple touch按平台要求使用匹配紫色底；不绘制白底/黑底 |

品牌资源说明与复现命令见 [README](../media/brand/README.md)。不修改绑定、队列、短信/通话业务、语言和主题。

验证记录由本次构建、资源校验、PNG/APK像素比对、静态站点MIME/字节读回、实际启动器/App/通知观察和截图组成；真实短信、拨号不在本次操作范围内。Android签名沿用已部署debug证书，覆盖升级保留数据。

Web 验证：四语言资源检查、TypeScript类型检查、Vite生产构建通过；后台侧栏导航4项测试通过。49张后台桌面/手机/俄文截图重新生成，截图进程已关闭；合成站与公网7个品牌文件的MIME和精确字节均与构建输出一致，版本查询参数已检查。公网登录页图像decode得到192×192并完成实际截屏。

本轮后台采用静态资源部署，不重启Core或数据库；旧静态dist在服务器保留回滚副本。所有浏览器截图进程与QA服务在结束时关闭。本轮以正式升级后的页面核验，不创建新QA绑定。

## Android 实际验收

- 正式 assembleDebug 与 testDebugUnitTest 已完成：22类、123项通过、0失败/错误/跳过。SDK AAPT2 35.0.0 用于本轮本机资源链接恢复；该路径只用于构建命令，不写入项目配置。
- 密度图标 + App标志共16张图的解码RGBA像素与APK打包内容一致；母版hash、adaptive安全区、manifest引用全部通过。
- APK包名 io.voipgw.gateway，versionName 0.1.0，versionCode 3，沿用现有debug证书，签名验证通过。文件 SIP2IM-0.1.0-soft-pillow-v3-debug.apk，2,312,926 bytes，SHA-256 c18ef01c704565cba9edc8971049df15ddab896f61e551bb0b9aeda057c6a9bf。
- adb install -r 覆盖安装成功，原绑定保留；从原页面请求服务启动后握手完成，服务器在线。启动画面、页头与通知largeIcon目视确认为02。
- 当前浅/深/俄文/英文/检查/设置9张图来自升级手机，SIM号码按文字边界遮挡；详见 docs/media/app/privacy-notes.json。未打开真实通话/短信内容页。旧4张示例保留在 docs/media/app/archive/scheme2-before-pillow/，不是当前图标。
- 可选QA包重建因主机JAR读取过慢而中止，不影响已完成的正式包构建和123项测试，也没有将中止任务记为成功。
- 本轮没有发送真实短信、拨号、清理绑定/业务数据或重启Core。
