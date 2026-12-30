# 使用发布镜像部署

[English](README.md) | [简体中文](README.zh-CN.md)

只需要 Docker Engine/Desktop、Compose v2.24+ 和 POSIX 终端（Linux、macOS 或 WSL）。不需要本机安装 Node.js、Rust、重新构建镜像或单独搭建文件存储。Web 和 API 共用一个网关入口；PostgreSQL、Redis 和默认 SeaweedFS S3 服务只在 Compose 内网访问，数据卷按项目隔离。

## 首次安装

从所选 GitHub Release 下载 `sourceweft-selfhost-vX.Y.Z.tar.gz` 并解压，也可以在 Git 中切换到同一个发布标签。不要把 main 分支的 Compose 文件与旧镜像混用。在包含 `docker/` 的目录中执行：

```sh
VERSION=v0.3.0-rc.3 # 改成所下载的发布版本
IMAGE=ghcr.io/sourceweft/sourceweft:$VERSION
docker run --rm --user "$(id -u):$(id -g)" --entrypoint node \
  -e SOURCEWEFT_IMAGE="$IMAGE" -v "$PWD/docker:/config" "$IMAGE" \
  /app/docker/init-config.mjs /config
docker compose --env-file docker/.env -f docker/docker-compose.yml up -d --wait --wait-timeout 300
```

初始化命令生成 `.env`，其中包含独立随机的数据库、存储、认证和加密密钥。已有 `.env` 时会拒绝覆盖。不要在已有安装上重新初始化，也不要随意更换模型凭据加密密钥。

打开 **http://localhost:3000** 注册登录。数据库迁移和存储桶初始化成功后，API 和 worker 才会启动。邮件、OAuth、支付和模型账号不是启动应用的前提；聊天和依赖向量的索引需要配置模型 Provider（例如分别设置 `OPENROUTER_ENABLED` 和 API key）或授权的 BYOK 模型。缺少模型时不会自动改用其他供应商。

默认私有桶用于上传文件；可选的 `PUBLIC_S3_*` 配置用于公开博客资源，两者用途不同。

## 修改地址或端口

修改 `docker/.env` 后重新执行相同的 `up` 命令，无需重建镜像。

```dotenv
WEB_PORT=8080
# 留空时使用 http://localhost:WEB_PORT；通过域名/IP 访问时设置实际 origin。
PUBLIC_WEB_BASE_URL=https://notes.example.com
# 留空时使用同一入口；仅在明确分离 API 时设置。
PUBLIC_API_BASE_URL=
```

只发布网关端口，外部 HTTPS 代理可以转发到该端口。公开地址应与浏览器使用的 origin 一致。网关禁用 SSE 缓冲并转发 WebSocket Upgrade。Web 容器通过 `INTERNAL_API_BASE_URL=http://api:3001` 访问 API，不依赖公开地址。

## Agent 单次运行上限

`SOURCEWEFT_AGENT_MAX_STEPS` 默认为 `400` 步常规执行，`SOURCEWEFT_AGENT_CLOSING_STEPS` 默认为额外 `40` 步可用工具收尾。根 Agent 与每个子 Agent 各自独立计数；440 不是整个任务树的总额。一轮逻辑模型决策及其整批工具算一步，并行工具和工具重试不逐个加步；辅助模型调用与重试仍沿现有网关计费。

常规预算耗尽后，当前已授权工具批次先完成，再自动进入核验、修复、保存和发布当前交付的收尾阶段。原权限和发布校验继续生效；收尾禁止新增委派或扩大可用工具身份。最后一轮常规批次已请求的子任务仍使用自己的独立预算。任一阶段自然完成即正常结束。收尾预算耗尽后，最后工具批次完成，再由同一模型最多额外生成一次禁用工具的总结。总结不能把未发布报告说成交付成功；总结失败明确报错并保留进度。同一会话新消息开启新预算，Retry 与审批恢复保留原策略和计数。

两个变量均须为正十进制安全整数，且总和必须为安全整数。

显式空值或非法值会使启动失败。请从已有 `.env` 中移除 `SOURCEWEFT_AGENT_TOOL_CALL_RUN_LIMIT` 和 `SOURCEWEFT_AGENT_TOOL_CALL_THREAD_LIMIT`；即使同时设置了新变量，任一旧变量仍会触发明确迁移错误。旧 checkpoint 的工具计数保留为历史记录，不换算为步数，也不再作为会话终身上限。

## 可选服务

- 外部 S3：设置 `COMPOSE_PROFILES=` 停用内置存储，填写 `S3_ENDPOINT`、`S3_REGION`、`S3_BUCKET`、`S3_ACCESS_KEY_ID`、`S3_SECRET_ACCESS_KEY` 和路径样式配置。使用已有桶时设置 `S3_CREATE_BUCKET=false`。初始化会检查桶是否可用，缺失或无权访问时明确失败。
- 默认 `SOURCE_UPLOAD_MODE=proxy`：文件上传、预览和下载经过 API。直传模式需要浏览器可访问的 S3 地址及相应 CORS 配置。两种模式都要求私有桶。
- 外部 PostgreSQL：设置完整的 `DATABASE_URL`，明确安排好外部数据库后再停止或覆盖内置 PostgreSQL 服务。默认部署中保持 `DATABASE_URL` 留空，由入口脚本对 `DB_*` 字段进行 URL 编码后生成连接串。`DB_*` 用于初始化新数据库；修改已有数据库密码时，还需要同步修改数据库角色密码。
- OAuth、邮件、公开博客存储、OCR、沙箱和商业计费均为可选功能，配置项见 `.env.example`。Google One Tap 的公开参数使用 `PUBLIC_GOOGLE_ONE_TAP_*`，在运行时注入。
- 网页搜索和抓取可使用 AnyCrawl（`ANYCRAWL_API_KEY`）或 DeepSeek。设置 `WEB_PROVIDER=deepseek` 后使用 DeepSeek，密钥取 `DEEPSEEK_WEB_API_KEY`，为空时取 `DEEPSEEK_API_KEY`。仅有密钥不会选中任何 Provider；已选中的 Provider 缺少密钥时不会改用另一个。未配置时不阻塞普通模型聊天；显式调用网页工具会报告未配置 Provider，不会自动更换数据源。DeepSeek 搜索和抓取各按每千次成功请求 $0.75 计费，单账号限额为搜索 100 次/秒、抓取 25 次/秒，且没有浏览器渲染兜底，纯 JavaScript 页面可能返回空内容。

## 检查、停止与重启

```sh
docker compose --env-file docker/.env -f docker/docker-compose.yml ps -a
docker compose --env-file docker/.env -f docker/docker-compose.yml logs --tail=100 migrate storage-init api worker
curl -f http://localhost:3000/v1/health
docker compose --env-file docker/.env -f docker/docker-compose.yml down
# 重新执行 up 可再次启动，数据卷会保留。
```

`down` 保留数据。**`down -v` 会删除当前实例的数据**，仅用于明确需要丢弃的临时实例。健康检查返回 HTTP 200 不能代替登录、文件上传和模型响应验证。

执行 `down` 或 `restart` 时，worker 会先停止接收新任务，再最多等待
`WORKER_SHUTDOWN_DRAIN_SECONDS`（默认 45 秒）让正在进行的聊天回复和任务完成；
这段时间内的新消息会在队列中等待，直到 worker 恢复。如需调整这个时限，请同时
修改 `WORKER_SHUTDOWN_DRAIN_SECONDS` 和 `docker-compose.yml` 中 worker 的
`stop_grace_period`，并让后者至少比前者多 15 秒：到达时限后，worker 还需要最多
13 秒来中断回复并把任务交还队列。如果 Docker 先到达 stop grace period 并杀掉
worker，那一刻被中断的回复不会收到重启提示，会一直显示为进行中，直到陈旧运行
恢复机制将其清理。

## 健康检查

外部监控可以调用 API 的 `GET /v1/health/ready`：它会在各自的时间预算内执行一次数据库探测和一次公开目录读取，全部通过时返回 200 和每项检查的耗时，否则返回 503 并列出失败的检查。请给监控自身设置请求超时（10 秒即可）：进程完全卡死时无法作出任何响应。容器健康检查不使用这个接口。

API 在 3001 端口响应 `GET /v1/health`，Web 在 3000 端口响应 `GET /`。worker 和 scheduler 没有 HTTP 端口：它们在健康时定期更新心跳，用下面的命令检查（健康时退出码为 0）：

```sh
node /app/apps/backend/dist/launch.js health worker     # 或：health scheduler
```

Compose 已经使用该命令。在其他平台上，把它配置为容器命令型健康检查（例如 Kubernetes 的 `exec` 探针）。它不需要数据库或网络。worker 在事件循环正常且各队列 worker 仍在运行时视为健康；scheduler 在没有任何一轮调度卡住超过 10 分钟时视为健康。仅数据库或 Redis 故障不会判定为不健康，因为重启也无法解决。

## 数据库迁移

每个容器在执行自身命令之前，都会先在镜像入口中执行待执行的迁移：通过 PostgreSQL 锁保证同一时间只有一个容器在迁移，其他容器等待完成后再启动。`migrate` 服务会先单独执行同样的步骤。迁移失败时容器不会启动，请查看其日志。如果迁移由其他方式执行（例如应用使用的数据库账号没有 DDL 权限），设置 `MIGRATION_ENABLED=false`：此时只要存在未执行的迁移，容器就会拒绝启动。详见 [apps/backend/docs/database-migrations.md](../apps/backend/docs/database-migrations.md)。

## 升级

1. 停止写入，使用现有备份工具备份 PostgreSQL 和 S3 数据，并保存 `.env` 及加密密钥。
2. 下载新版本对应的 Compose 文件，保留现有 `.env`，对照新 `.env.example` 补充配置，不要重新生成密钥。
3. 将 `SOURCEWEFT_IMAGE` 改为准确的新标签，执行 `docker compose ... pull`，然后执行相同的 `up -d --wait` 命令。迁移失败会阻止 API 启动，需要先检查日志。
4. 验证登录、已有文件和对话。如果迁移后需要回退，必须将兼容的数据库及存储备份与旧镜像一起恢复；仅降级镜像不等于数据库回滚。

## 旧版本固定数据卷

旧 Compose 使用 `sourceweft-postgres` 和 `sourceweft-redis` 固定卷名。升级时如需保留这些卷，应在每条 Compose 命令中显式加入覆盖文件：

```sh
docker compose --env-file docker/.env -f docker/docker-compose.yml \
  -f docker/compose.legacy-volumes.yml up -d --wait
```

覆盖文件将旧数据卷声明为外部卷，卷不存在时会失败。不要在首次安装或第二个实例中使用该覆盖文件。新实例可以使用 `-p another-instance`、独立配置目录和不同 `WEB_PORT`，保持数据隔离。

## 自动验收

CI 构建通用镜像，使用随包模板初始化全新项目和数据卷，启动真实 Compose 服务，并验证注册登录、私有文件上传/下载、聊天流式响应、停止生成和换端口重启。

模型使用明确声明的 OpenAI 兼容测试服务；认证、PostgreSQL、Redis、S3、网关和应用均为真实组件。该验收不代表已验证外部模型供应商的响应质量。
