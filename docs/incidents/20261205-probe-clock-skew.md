# 2026-12-05 probe clock skew / 探测时钟偏差复盘

[发行说明 / Notes](<../RELEASE-NOTES-0.1.5.md>) · [验收 / Acceptance](<../RELEASE-0.1.5.md>)

## 简体中文

### 已确证事实

- 2026-12-05 09:24（本次授权操作记录时间），用户明确授权手机同签名原位升级至正式 Android 0.1.4 / code8。包字节摘要匹配；bindingId、UID、表数量及原数据保留；前台 OPEN、服务端心跳新鲜；有效 AppOp 16 / 10018 均 mode 0。
- 随后 raw `status.snapshot` 每分钟出现新的 receive=ok / detail=null，而 Core `probe.smsReceive` 仍为 11 月 30 日旧 ok；当前权限与旧投影是不同证据，旧绿不证明本次接收。
- 三份服务端原始事件的安全元数据如下；偏差按整毫秒记录，不含短信正文、号码、OTP 或秘密。

| 首次服务端 received_at（UTC） | device_ts 领先 | 原始 receive.probedAt 领先 | raw receive |
| --- | --- | --- | --- |
| 2026-12-05 01:34:27.388155+00 | 755 ms | 750 ms | ok / null |
| 2026-12-05 01:35:27.446483+00 | 789 ms | 784 ms | ok / null |
| 2026-12-05 01:36:27.543009+00 | 783 ms | 778 ms | ok / null |

### 原因与修复边界

- 原 probe 投影严格要求 `probedAt <= now()`；不足一秒的正向时钟偏差使新 raw 被保存却未更新当前 probe，留下旧状态。重复事件不重新投影，等待服务器追上或重放旧事件不是修复。
- v0.1.5 是服务端运行时修复，范围含 probe 与当前 required-permission 投影；权限 observed_at 在未来也会影响当前短信资格。最终实现以冻结源码为准，不把在途实现当作验收。
- 目标仅容纳有界 ≤5 秒小偏差：投影 `observed_at` 截至原事件首次服务端接收时间，保持 `observed_at <= received_at`；大幅未来时间仍不投影，不修改手机时间。
- raw event payload、`probedAt`、`device_ts` 保持原值；权限 value 仍为原数组。用原始时间与原事件证明保持排序 / 同时间 first-wins、当前快照门槛，不让旧缓存、raw 排队或事务提交延迟洗新证据。
- 不新增表，不回放旧短信，不放宽设备、账号、配对、策略或鉴权保护。当前投影可用不等于真实短信接收 / 转发成功。

### 当前限制与收口

- 手机当前为 0.1.4 / code8；0.1.5 正式 Android code9 仅发行版本元数据、同证书，不代表再次升级手机。
- 未主动探测真实短信、邮箱或电话；未重启 QQ / NapCat。QQ 等待用户扫码是独立前提，不因本修复无条件 reset；不再以等待自然 SMS 作为本次修复门槛。
- 本文冻结时测试、原生 PostgreSQL、构建、生产部署及正式发行尚未收口；不得沿用 0.1.4 数字或宣称已发布。[验收页](<../RELEASE-0.1.5.md>)由负责人补实际命令、退出结果及部署 / immutableRelease 身份。

## English

### Confirmed facts

- At 2026-12-05 09:24 (the recorded authorized operation time), the user explicitly authorized a same-signer in-place update to official Android 0.1.4 / code8. Package bytes matched the digest; bindingId, UID, table count and data were retained. Foreground OPEN and fresh server heartbeat were observed; effective AppOps 16 / 10018 both read mode 0.
- New raw `status.snapshot` events reported receive=ok / detail=null each minute, while Core `probe.smsReceive` retained an old November 30 ok. Current permission and an old projection are different evidence; old green is not receipt proof.
- The UTC table above records three raw events: device timestamps led receipt by 755–789 ms and raw receive probe times by 750–784 ms (whole-millisecond metadata). No SMS body, number, OTP or secret is included.

### Cause and repair boundary

- The previous strict `probedAt <= now()` condition persisted raw events but rejected their current-probe projection under subsecond positive clock skew. Duplicates do not re-project; waiting for the clock to catch up or replaying old events is not a repair.
- v0.1.5 is a server-runtime fix covering probes and current required-permission projection; future permission observed_at also affects current SMS eligibility. Final frozen source is authoritative; in-flight implementation is not acceptance.
- The intended ≤5-second small-skew allowance clamps projected `observed_at` to the original event’s first server receipt, preserving `observed_at <= received_at`. Large future timestamps stay nonprojected; device time is unchanged.
- Original raw payload, `probedAt` and `device_ts` remain intact; permission value stays the original array. Original times and event evidence preserve ordering / timestamp-tie first-wins and current-snapshot gating; cached evidence, raw queue delay and commit delay cannot launder freshness.
- No new tables, old-SMS replay or relaxed device / account / pairing / policy / authentication guards. Usable current projections do not prove real SMS receipt or forwarding.

### Limits and closure

- The phone remains on 0.1.4 / code8. Official Android 0.1.5 / code9 is same-certificate version metadata only, not another phone update.
- No active real SMS, email or call probe; no QQ / NapCat restart. The user’s pending QR scan is an independent prerequisite, not a reason for an unconditional reset. Waiting for natural SMS is not this fix’s completion gate.
- At this document freeze, tests, native PostgreSQL, builds, deployment and formal publication remain unclosed. Do not reuse 0.1.4 counts or claim publication. The owner must fill the [acceptance record](<../RELEASE-0.1.5.md>) with actual commands, results and deployed / immutableRelease identities.
