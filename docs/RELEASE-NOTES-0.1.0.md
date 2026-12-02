# SIP2IM v0.1.0 · 首次正式发行 / First formal release

## 下载与启动 / Download and start

| 成品 / Artifact | 用途 / Purpose |
| --- | --- |
| sip2im-0.1.0-linux-x64.tar.gz | Linux x86-64 整合 Core/Web，含运行时、图标与36个迁移；无需Node/npm / self-contained Core/Web |
| sip2im-0.1.0-windows-x64.zip | Windows x64整合EXE与登录任务脚本 / self-contained EXE and optional logon task |
| SIP2IM-v0.1.0-android.apk | 正式签名 Android 0.1.0 / versionCode4 / release-signed Android |
| sip2im-0.1.0-web.zip | 独立静态前端 / standalone built browser assets, Core required |
| sip2im-0.1.0-backend-source.tar.gz | 完整后端、协议、适配器源码与Node dist；需Node/npm / source and Node distribution, not a standalone runtime |

PostgreSQL 15+ 必须单独安装并准备专用空库。下载后先核对 SHA256SUMS，解压并执行：

```bash
./sip2im serve --data-dir ./data
```

```powershell
.\sip2im.exe serve --data-dir .\data
```

浏览器打开 http://127.0.0.1:47860；从本机data/setup.token读取初始化口令，在四语向导填写数据库、自己的管理员和公开主机。首次安装沿用当前监听主机/端口，完成后立即关闭所有安装写接口。远程初装建议SSH隧道，勿把HTTP口令页公开。

PostgreSQL is external. Verify SHA256SUMS, extract, start the command above, open the local address and read the initialization key from the local data directory. Complete the four-language wizard with your database and chosen administrator. Use an SSH tunnel for remote setup.

完整[How to start](https://github.com/copypasteltd/SIP2IM/blob/v0.1.0/README.md)、[安装/升级/备份](https://github.com/copypasteltd/SIP2IM/blob/v0.1.0/docs/INSTALL.md)、[快速上手](https://github.com/copypasteltd/SIP2IM/blob/v0.1.0/docs/QUICKSTART.md)、[精确验收与限制](https://github.com/copypasteltd/SIP2IM/blob/v0.1.0/docs/RELEASE-0.1.0.md)。

## 本次交付 / Included

- 一体化服务启动、DB连接测试/空库迁移/管理员创建、失败围栏、安装完成后正常配置修改和重启。 / Integrated first-run initialization and fenced recovery.
- Linux和Windows最终二进制各33项专用原生空库验收通过；Windows无需Node/npm，Linux在Ubuntu22.04/glibc2.35验证。 / Both final binaries pass 33 dedicated native installation checks.
- 正式APK Release build/Lint/signature通过，RSA3072专用证书SHA256：5bc3a78318492ee883f7175d41cff65e62082403a202413cdbffe76676c5845d。元数据见release-apk.json。 / Dedicated release signer, package/version/nondebuggable verified.
- 49张当前Admin、13张同源码同证书独立QA真机、8张实际安装页面截图。 / Complete current galleries.

![Admin](https://raw.githubusercontent.com/copypasteltd/SIP2IM/v0.1.0/docs/media/admin/light-dashboard.png)

<img src="https://raw.githubusercontent.com/copypasteltd/SIP2IM/v0.1.0/docs/media/app/light-status-zh.png" width="260" alt="Release-signed isolated QA on a physical phone">

![Setup](https://raw.githubusercontent.com/copypasteltd/SIP2IM/v0.1.0/docs/media/install/setup-complete-light.png)

## 重要边界 / Important limits

- PostgreSQL、QQ/Telegram后端、Python/ntgcalls、QQ/NapCat/Koishi、Asterisk不内置；平台默认关闭。Windows本版不支持Unix IPC平台桥接或Asterisk。 / External optional dependencies remain separate.
- 新release证书不能覆盖已有debug安装。本轮不卸载现有网关、不清绑定/队列；旧debug迁移另行规划。 / Existing debug installs cannot be overwritten with the new signer. Preserve data and plan migration separately.
- 本轮未发真实短信或拨号，未外推全部机型、平台账号和双向电话验收；服务脚本有合成/语法验证但未实际注册systemd/登录任务。 / No claim of real communications or every device/platform.
- 主代码MIT；随包保留Bun/JavaScriptCore及全部依赖许可证。 / MIT application with preserved runtime/dependency notices.
