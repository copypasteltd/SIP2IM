# v0.1.5 release acceptance / 发行验收

[发行说明 / Notes](<RELEASE-NOTES-0.1.5.md>) · [事件 / Incident](<incidents/20261205-probe-clock-skew.md>)

## 简体中文

2026-12-05。**最终构建与生产部署验收。** 原始证据、实际运行结果和剩余真实短信边界分别记录；正式源码以不可变tag / release-input.json标识，资产以同Release的SHA256SUMS及下载核对。

### 已确证与边界

| 项目 | 当前证据 / 限制 |
| --- | --- |
| 手机升级 | 2026-12-05 09:24 明确授权同签名原位 update 至同签名调试修复版 0.1.4 / code8；包字节摘要匹配，bindingId / UID / 表数量 / 数据保留 |
| 手机当前 | 前台 OPEN、服务端心跳新鲜；AppOp 16 / 10018 有效 mode 0；本版没有 code9 phone update |
| 投影缺口 | 每分钟新 raw receive=ok / null；Core `probe.smsReceive` 保留 11 月 30 日旧 ok |
| 偏差样本 | 3 份 raw：device_ts 超前首次 receipt 755–789 ms；raw receive.probedAt 超前 750–784 ms；见 incident UTC 表 |
| 修复目标 | 仅服务端运行时，含 probe + required-permission 投影；有界 ≤5 秒小偏差按首次 receipt 截断 observed_at；权限 value 仍原数组，最终以冻结源码为准 |
| 不变保护 | observed_at ≤ received_at；原始时间排序 / first-wins / 当前快照门槛；duplicate 不重投影、大幅未来不投影、raw / commit 延迟不洗新、旧 SMS 不 replay、不新增表、不放宽鉴权 |
| Android 发行 | 正式 0.1.5 / code9 仅版本元数据、原证书；本轮构建 / 摘要 / 原证书签名实测通过；手机仍 0.1.4 / code8 |

### 本轮实际验收

| 验收门槛 | 实际结果与限制 |
| --- | --- |
| 最终 source / 版本 / 范围 | events.ts + probe-timestamps.ts及聚焦/真实PG测试；原始快照与权限数组不变，无新迁移 |
| 聚焦回归与全套 / CI | 实际Node22.23.5，Core1734pass/9条件skip，Web428、Protocol43、QQ与演示148；类型 / lint / i18n通过 |
| 原生 PostgreSQL | 真实PG新时差矩阵1test通过（内部0/783/5000/5001、缓存/乱序/tie/poison/权限拒绝/重复/旧SMS不变）；PG42新装及升级各通过 |
| 最终 native / Web / Android 构建 | 最终Linux/Windows各61检查及同Linux38业务检查；正式APK177tests、Lint0错误/51警告、原证书、非debug/code9通过；SHA256 `90733d9ac06adbdd98bb83a2a1da1da0541c4ee555c47e652b7a2fc2041fd3d9`；无再次手机安装 |
| 备份与生产部署 | 生产0.1.5二进制 `a2dd5135d1b7b149f32e70eaddded59a8d3cc1b59b9496749919223584adc8c5`；schema42/单owner/备份/业务原行/配对/邮件revision4与秘密摘要保留；自然probe与权限fresh已回读 |
| immutableRelease / 下载复核 | 不可变v0.1.5 tag / release-input.json和同Release摘要识别；公开发布与下载核对另有发布记录 |

- 对比 original raw 时间与首次 receipt，确认新的自然 status snapshot 更新当前投影且保留原始时间；不能靠重发旧事件、清状态或更改手机时间制造成功。
- 本次无真实短信、邮箱、电话探测，不再等待用户验证自然 SMS。新的当前投影不证明广播进入 App、平台首次转发或终端送达。
- 未重启 QQ / NapCat；当前待用户扫码是独立账号前提，不无条件 reset，不属于投影修复的成功或失败证明；原账号 / 设备 / 配对 / 策略保护保留。

## English

2026-12-05. **Final-build and production-deployment acceptance.** Raw evidence, actual runs and remaining live-SMS limits are separated. Immutable tag / release-input.json identifies source; same-Release hashes and downloads identify assets.

### Confirmed evidence and boundary

| Item | Current evidence / limit |
| --- | --- |
| Phone update | Explicitly authorized same-signer in-place update at 2026-12-05 09:24 to same-signer debug repair build 0.1.4 / code8; package bytes matched; bindingId / UID / table count / data retained |
| Current phone | Foreground OPEN, fresh server heartbeat; effective AppOps 16 / 10018 mode 0; no code9 phone update |
| Projection gap | New raw receive=ok / null every minute; Core `probe.smsReceive` retained November 30 ok |
| Clock samples | Three raw events: device_ts led first receipt by 755–789 ms; raw receive.probedAt by 750–784 ms; exact UTC receipts are in the incident |
| Repair scope | Server runtime only, covering probe + required-permission projections; intended ≤5-second allowance clamps observed_at to first receipt; permission value stays the original array; final source is authoritative |
| Invariants | observed_at ≤ received_at; original-time ordering / first-wins / current-snapshot gating; no duplicate re-projection, large-future projection, stale laundering via raw / commit delay, old-SMS replay, new tables or relaxed authentication |
| Android release | Official 0.1.5 / code9 is same-certificate version metadata only; actual build / digest / signer checks passed; phone stays 0.1.4 / code8 |

### Actual acceptance in this release

| Gate | Actual outcomes and limits |
| --- | --- |
| Final source / version / scope | events.ts, probe-timestamps.ts and focused/actual-PG tests; raw snapshot/permission arrays unchanged, no new migration |
| Focused / full tests / CI | Node22.23.5 Core1734 passed/9 conditional skips, Web428, Protocol43, QQ/demo148; types/lint/i18n passed |
| Native PostgreSQL | Actual-PG clock matrix1test passed, including0/783/5000/5001/cached/order/tie/poison/permission denial/duplicate/unchanged historical SMS; PG42 fresh and upgrade passed |
| Final native / Web / Android builds | Final native Linux/Windows61 each and Linux business38 passed; official APK177 tests, Lint0errors/51warnings, original signer/nondebug/code9 verified; no further phone installation |
| Backup / production | Production0.1.5, backup/schema42/single owner/original records/pairing/mailrevision4/secrets preserved; natural receive probe and permissions fresh in live readback |
| immutableRelease / downloads | Immutablev0.1.5 tag/release-input.json and same-Release hashes identify source/assets; publication and downloads have a separate release record |

Compare original raw times with first receipt and observe a new natural status snapshot updating current projection without rewriting raw time; do not clear state, replay old events or change device time to manufacture success. No real SMS / email / call probe and no waiting for natural-SMS verification. Current projections do not prove app broadcast ingress, first forwarding or delivery. QQ / NapCat were not restarted; the pending user QR scan is independent, not a reason for unconditional reset, and original identity / pairing / policy guards remain.
