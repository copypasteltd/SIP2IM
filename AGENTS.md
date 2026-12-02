# Repository intake / 仓库接入

## 简体中文

- 接手前先读当前实现说明和中文开发入口，随后打开负责路径及相关测试。历史路径、环境和验证记录仅供参考。以当前工作区和实际代码为准，区分设计、实现和验证结论。[实现说明](docs/IMPLEMENTATION.md) · [原中文开发入口](docs/开发约束文档/00-入口与阅读指南.md)
- 使用原生工具和合成数据，不使用 Docker、WSL 或 Android 模拟器。对外的 SIP / SMPP 接口按 [20261201 方案](docs/20261201SIP-SMPP接口接入适配方案.md) 实现（D17）。访问网络、浏览器、账号、SIM、真实短信或电话、服务器、部署与发布时，遵循本次任务的授权范围。禁止私有客户端注入。没有自动调度任务的默认授权。
- 读取后再修改，尊重文件责任。遇到冲突先沟通和复核，不回退他人改动，不清理或覆盖业务记录。运行聚焦测试，报告精确路径、命令、结果及限制。[贡献指南](CONTRIBUTING.md)
- 相关变更应同步代码、双语变更记录及受影响的文档、演示和素材。只有获得授权的维护者将已经审核的变更推送到已配置的远端。[变更记录](CHANGELOG.md) · [发布检查清单](docs/RELEASE-CHECKLIST.md)
- **长期交付约定（用户于 2026-12-03 明确要求）：后续本项目所有需求默认同步进行服务部署，保持生产运行已验证的最新实现。完成标准包括代码与文档、相关测试、部署前状态核对与可用备份、生产部署和线上验证；不再把“仅本地完成”当作需求完成。若存在阻塞或风险不能部署，明确报告具体原因和线上/本地版本差异，不冒称已上线，不绕过失败验收。该持续部署授权不包含真实邮箱/短信/电话探测、账号登录/退出、破坏性数据操作、手机升级、宿主计划任务或无关系统升级；这些仍需具体授权。公开版本发布与线上提交部署分别记录，不覆盖旧发行资产。**

## English

- Start with the current implementation guide and original Chinese intake, then read the scoped code and related tests. Historical paths, environments and validation records provide context. Use the current workspace and source to distinguish plans, implementation and verified behavior. [Implementation](docs/IMPLEMENTATION.md) · [Original Chinese intake](docs/开发约束文档/00-入口与阅读指南.md)
- Use native tools and synthetic data. Docker, WSL and Android emulators are outside the project constraints. External SIP / SMPP interfaces follow the [20261201 plan](docs/20261201SIP-SMPP接口接入适配方案.md) (D17). Network and browser access, real accounts or SIMs, real SMS or calls, servers, deployment and publication follow the task’s authorization. Private client injection is prohibited. Scheduling requires explicit authorization.
- Read files before editing them and respect ownership. Coordinate conflicting edits, preserve collaborators’ work and leave business records intact. Run focused tests and state exact paths, commands, results, and limits. [Contributing](CONTRIBUTING.md)
- Keep code, both languages of release notes, and affected documentation, demos and media in sync. An authorized maintainer pushes reviewed changes to the configured remote. [Changelog](CHANGELOG.md) · [Release checklist](docs/RELEASE-CHECKLIST.md)
- **Standing delivery agreement (explicit user instruction, 2026-12-03): future requirements for this project include deploying verified changes and keeping production current. Done means code/documentation, relevant tests, a preflight and usable backup, production deployment, and live verification—not local implementation alone. Report concrete blockers and local/production revision differences if deployment cannot safely complete; never claim an undeployed change is live or bypass failed acceptance. This standing deployment authorization excludes live email/SMS/call probes, account sign-in/out, destructive data operations, phone updates, host scheduling, and unrelated system upgrades; obtain specific authorization for those. Track public releases separately from deployed source revisions, and never overwrite historical release assets.**
