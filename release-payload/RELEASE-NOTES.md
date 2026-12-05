# v0.1.5 release notes / 发行说明

[验收 / Acceptance](https://github.com/copypasteltd/SIP2IM/blob/v0.1.5/docs/RELEASE-0.1.5.md) · [事件证据 / Incident](https://github.com/copypasteltd/SIP2IM/blob/v0.1.5/docs/incidents/20261205-probe-clock-skew.md)

## 简体中文

2026-12-05。**最终实现与生产部署已验收；正式发行身份由同 Release 元数据标识。**

- 服务端运行时修复设备小幅正向时钟偏差导致的当前状态投影缺口，范围含 probe 与 required-permission；已观测 raw 每分钟 receive=ok / null，而 Core probe 仍显示 11 月 30 日旧状态。
- 有界 ≤5 秒小偏差的实现语义：仅将投影 `observed_at` 截至原事件首次服务端接收时间；保留 raw payload / `probedAt` / `device_ts`，权限 value 仍为原数组，不突破 `observed_at <= received_at`。冻结实现已通过真实 PostgreSQL 边界矩阵。
- 原始时间排序、同时间 first-wins、当前快照门槛、duplicate 不重投影与旧缓存不洗新保留；大幅未来时间仍不投影，raw / commit 延迟不得变新证据。不改手机时间，不新增表，不回放旧短信，不放宽鉴权。
- 手机已于本次明确授权的 2026-12-05 09:24 操作中原位升级到同签名调试修复版 0.1.4 / code8：包摘要一致，bindingId / UID / 表数量 / 数据保留，前台 OPEN、心跳新鲜，AppOp 16 / 10018 均 mode 0。
- 正式 Android 0.1.5 / code9 仅版本元数据并沿用原证书；**本版未升级手机，当前手机仍为 0.1.4 / code8**。

本轮实际Core1734通过/9条件跳过、Web428、Protocol43、QQ/演示148、最终原生Linux/Windows各61、同Linux38业务检查、PG42新装/升级及新真实PG时差矩阵通过；正式APK177测试、Lint0错误/51警告及原签名通过。新自然快照probe与必需权限均已当前fresh，raw时间保留。当前投影不是短信送达证明：未主动探测真实短信、邮箱或电话，不要求等待自然 SMS。未重启 QQ / NapCat；其等待用户扫码为独立前提，不无条件 reset。

## English

2026-12-05. **Final implementation and production deployment accepted; same-Release metadata identifies formal publication.**

- Server-runtime repair for small positive device-clock skew blocking current-state projection, covering probes and required permissions. Raw snapshots reported receive=ok / null each minute while Core retained November 30 probe state.
- Implemented bounded ≤5-second small-skew semantics clamp only projected `observed_at` to the original event’s first server receipt. Raw payload / `probedAt` / `device_ts` remain intact, permission value stays the original array, and `observed_at <= received_at` remains mandatory. Frozen behavior passed actual PostgreSQL boundary matrices.
- Original-time ordering, timestamp-tie first-wins, current-snapshot gating, no duplicate re-projection and no stale-cache freshness laundering remain. Large future timestamps stay nonprojected; raw queue / commit delay cannot manufacture freshness. No device-clock change, new table, old-SMS replay or relaxed authentication.
- The explicitly authorized 2026-12-05 09:24 operation updated the phone in place to same-signer debug repair build 0.1.4 / code8: package digest matched, bindingId / UID / table count / data remained, foreground OPEN and fresh heartbeat were observed, and AppOps 16 / 10018 both read mode 0.
- Official Android 0.1.5 / code9 changes version metadata only and retains the original certificate. **No v0.1.5 phone update occurred; the phone remains on 0.1.4 / code8.**

Actual Core1734/9 conditional skips, Web428, Protocol43, QQ/demo148, native Linux/Windows61 each, Linux business38, PG42 fresh/upgrade and new actual-PG clock matrices passed. Official APK177 tests, Lint0errors/51warnings and original-signature checks passed. Natural production snapshots now project fresh probe/permissions while retaining raw time. Current projections are not SMS-delivery proof: no active real SMS, email or call probe, and no waiting-for-natural-SMS gate. QQ / NapCat were not restarted; the user’s pending QR scan is independent, not a reason for an unconditional reset.
