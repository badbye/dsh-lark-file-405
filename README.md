# dsh-lark-file-405

为 DeepSeek Harness **0.4.0-rc.1** 官方 IM Bundle 提供临时修复。用 `im_send_file` 向飞书或 Lark 发送本地文件、图片、音频或视频时，如果读取 `file:` URL 因 GET 大小写不规范返回 HTTP 405，插件会把这一次读取的方法改成 `GET`。

## 判断是否适用

典型表现是发送 PDF 时看到以下错误，且请求尚未到达飞书的文件上传接口。

> The chat platform refused the publication: the platform rejected the request

这条提示有多种成因。可先运行下方隔离测试。预期故障特征为同一文件用 `get` 读取返回 405，用 `GET` 返回 200。若基线测试已经能用小写方法成功读取，请跳过安装。

已测试的组合为 DSH Desktop 和 Web 0.4.0-rc.1、Node 24、Cordis 4.3.0、HTTP 1.7.0、IM Core 5.1.0 和 Lark Adapter 4.1.0。需要启用官方 `@deepseek-ai/dsh-im-bundle`。插件本身仅使用 Node 内置模块。

## 安装与启用

从 [v0.2.0 Release](https://github.com/badbye/dsh-lark-file-405/releases/tag/v0.2.0) 获取安装包和校验文件。在空目录中执行以下命令。Linux 也可用 `sha256sum -c SHA256SUMS` 校验。

```sh
base=https://github.com/badbye/dsh-lark-file-405/releases/download/v0.2.0
pkg=dsh-lark-file-405-0.2.0.tgz
curl -fLSsO "$base/$pkg"
curl -fLSsO "$base/SHA256SUMS"
shasum -a 256 -c SHA256SUMS
```

确认校验结果为 `OK`。备份目标 profile，选择一个安装方式。若已装过同名本地包，先备好旧包和回退命令，在空闲时移除旧版本。

**使用固定版本的 GitHub 地址**

```sh
profile=web
dsh plugin --profile "$profile" add "$base/$pkg" --ignore-scripts
```

**使用已校验的本地文件**

```sh
profile=web
dsh plugin --profile "$profile" add "file:$PWD/$pkg" --ignore-scripts
```

Desktop 用户将 `profile=web` 换成 `profile=desktop` 并使用桌面版提供的 CLI。选择本地文件时应保留安装包，以便重新解析依赖。

DSH 会将新 bundle 加入该 profile。用以下命令确认安装版本，再在 DSH 插件管理中确认条目已启用、加载正常。运行清单中的 `enabled` 应为 `true`，`fiberPhase` 应为 `active`。如果宿主提示需要重启，请等待工作结束后正常重启。

```sh
dsh plugin --profile "$profile" list dsh-lark-file-405 --depth 0
```

## 卸载

```sh
dsh plugin --profile "$profile" remove dsh-lark-file-405
```

确认运行清单中已无该条目。插件不修改 DSH 源码和系统配置，无需还原依赖源码。升级 DSH 前建议移除，并在新版本上复查是否仍需要。

## 隔离测试

在源码仓库根目录执行，需要 Python 3.10+ 和已有 RC1 安装。测试在临时目录中运行，使用真实 Cordis Loader、原生工具注册表、IM 服务和 Lark 适配器的发送逻辑。测试生成带中文和空格的模拟文件，使用内存存储、测试会话、文件系统夹具和模拟飞书接收端。不会启动机器人连接或向飞书发送消息。

macOS Desktop 默认使用标准应用目录和当前用户的 desktop profile。

```sh
python3 -B test/run.py
python3 -B test/run.py --tarball dsh-lark-file-405-0.2.0.tgz
python3 -B test/run.py --installed
```

Web 使用宿主的 Node 24，并将下面两个环境变量分别设为宿主及 Web profile 对应的 `node_modules` 目录。测试要求两处依赖已安装且可从顶层解析。可将 `--installed` 换成 `--tarball 文件名`，或省略以测试源码。

```sh
python3 -B test/run.py --host-modules "$HOST_MODULES" \
  --profile-modules "$PROFILE_MODULES" --installed
```

| 阶段 | 预期结果 |
| --- | --- |
| 启用前 | 小写 get 返回 405，模拟上传 0 次 |
| 启用后 | GET 返回 200，文件名与内容一致，模拟上传和发送各 1 次 |
| 隔离卸载后 | 恢复原始 405，模拟上传 0 次 |

测试还覆盖 PNG/JPG 带引用与不带引用、音视频、只读聊天、路径拒绝、大小限制、策略拒绝、并发同 URL 读取、其他协议、操作重放及已经大写的请求。模拟成功仅验证本地处理链，不代表真实飞书授权或送达。

重新打包可运行 `npm pack --offline --ignore-scripts`。仓库中的测试和宿主依赖不会打入安装包。

## 作用范围和局限

参考 [Cordis PR #365](https://github.com/cordiverse/cordis/pull/365)。RC1 中 IM Core 使用 `http.get`，HTTP 组件的文件处理器只接受大写 `GET`。插件通过 `AsyncLocalStorage` 关联 `tools/execute` 和 `im/publish`，检查会话、操作 ID、Lark 机器人和单个附件元素（`file`、`img`、`audio`、`video`）。在 IM 专用的 HTTP 隔离域内，仅对本次发布中与文件 URL 匹配的首次资源读取处理方法大小写。兼容 GET 的全部 8 种 ASCII 大小写组合，标准 `GET` 和其他方法保持原样。

- 不自行读取文件、不改写路径、不接管全局 fetch，也不重试发送。原有聊天权限、路径约束和资源检查仍由宿主执行。
- 不处理普通 Web 上传、跨工作区内联数据、QQ 和第三方连接器，也无法解决平台权限、网络和服务端拒绝。
- 若另一个扩展在同一发布内抢先发起完全相同的资源读取，可能提前消耗这一次匹配。其他 DSH 版本的操作 ID 或事件结构可能不同。
