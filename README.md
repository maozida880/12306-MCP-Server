# 12306 MCP Server

用中文车站名、日期、席别和预算查找直达或一次换乘行程。面向 MCP 客户端，也可在本机运行 HTTP 服务。仅提供只读查询，余票和价格以铁路官方渠道为准。

Search China Railway timetables, seat availability and fares. Compare direct and one-transfer itineraries with a single MCP call. [English guide](README.en.md)

## 魔搭 ModelScope 与其他 stdio 客户端

运行时需要 Node.js 22.12 或更高版本，建议使用 Node 24。平台启动命令选择 npx。配置前先运行 `npm view 12306-mcp-server@1.4.0-rc.1 version`，确认当前 npm 源可以读取对应版本。只有版本已发布且平台镜像已同步时，下方配置才能使用。

```json
{
  "mcpServers": {
    "12306": {
      "command": "npx",
      "args": [
        "-y",
        "12306-mcp-server@1.4.0-rc.1",
        "--transport",
        "stdio"
      ]
    }
  }
}
```

在魔搭的服务配置里使用上面的 JSON。请勿把本机目录、示例路径或 GitHub 令牌填入配置。使用 stdio 模式时不要配置 --host、--port 或 /sse 地址。校验时应能发现 11 个工具，包括 search-trains 与 recommend-train-trips。

## 本地源码与打包

```sh
npm ci
npm test
npm run test:modelscope
node build/index.js --transport stdio
```

stdio 启动后等待 MCP 输入。仅在自己编译过的机器上，用 node 启动该机器上真实存在的入口文件。可用 `node -p "require.resolve('./build/index.js')"` 获取真实路径。使用 npm scripts 启动 stdio 时执行 `npm run --silent start:modelscope`，避免 npm 日志进入协议流。HTTP 可通过 `npm run start:http` 单独启动。

发布者在干净目录执行 `npm ci`、`npm test`、`npm run test:modelscope` 和 `npm pack`。生产依赖已包含在 tarball 中，可减少冷启动时的安装请求。检查包内容和版本后使用 `npm publish ./12306-mcp-server-1.4.0-rc.1.tgz --access public --tag next` 发布候选版。旧命令 12306-mcp 保留兼容。

## 试一次带约束的查询

> 明天从北京南站到天津站，二等座预算 70 元，上午 10 点前到，按价格选三趟。

客户端可直接调用 `recommend-train-trips`，无需预先获取站码。输入为工具参数，客户端负责将用户的自然语言转成这些字段。

```json
{
  "from": "北京南站",
  "to": "天津站",
  "date": "明天",
  "seatTypes": ["二等座"],
  "maxPrice": 70,
  "arriveBy": "10:00",
  "strategy": "cheapest",
  "limit": 3
}
```

> 明天北京南到上海虹桥，经南京南换乘，至少留 30 分钟，优先用时短的方案。

```json
{
  "from": "北京南",
  "to": "上海虹桥",
  "date": "tomorrow",
  "mode": "transfer",
  "via": "南京南",
  "minTransferMinutes": 30,
  "strategy": "fastest"
}
```

## 工具和查询语义

| 工具 | 用途 |
| --- | --- |
| search-trains | 默认返回最多 5 个方案，含分段日期、席别、余量、价格和总耗时 |
| recommend-train-trips | 默认最多 3 个方案，综合模式下按出发时刻、价格和换乘次数做多样性重排 |
| get-tickets | 原直达明细，保留 text、csv、json 和 limitedNum 为 0 时返回全部的语义 |
| get-interline-tickets | 原换乘明细，保留 text、json 和默认返回 10 条的语义 |
| get-train-route-stations | 用 trainCode 与列车始发日 departDate 查询经停时刻 |
| get-stations-code-in-city / get-station-code-of-citys | 按 city 列出全市车站，或按 citys 查询各城市代表站 |
| get-station-code-by-names / get-station-by-telecode | 由 stationNames 查站码，或由 stationTelecode 反查 |
| get-current-date / health-check | 北京时间日期、当前传输方式与本地会话池状态 |

- 两个新工具均返回 structuredContent 和兼容文本。默认直达且仅返回可售方案。mode 可设为 direct、transfer 或 both。指定 via 时使用 transfer。换站需显式允许 allowStationChange，换乘时间请结合实际交通情况确认。
- 自动模式将“北京”理解为城市范围，“北京站”“北京南”和三字码精确匹配。fromScope、toScope、viaScope 可设为 auto、city、exact。原中转工具的中转范围参数为 middleScope。上游可能只返回城市内的部分车站。
- 日期支持 YYYY-MM-DD、今天、明天、后天、下周三等。departAfter 和 arriveBy 为乘车当日的闭区间边界，格式 HH:mm。preferredDeparture 是综合模式的软偏好。maxPrice 按每人全程票价计算。seatTypes 和 trainTypes 限制所有分段。G 沿用含 C 的旧筛选规则。
- strategy 可用 balanced、fastest、cheapest、comfortable、earliest_arrival、least_transfer。硬约束优先。综合评分权重依次为时间 30%、票价 25%、可售 20%、便利与席别 15%、换乘余量 10%。这是可解释的启发式规则，没有使用用户历史记录训练模型。
- total 是已获取、去重且匹配站点的候选数。matched 是进一步满足偏好与限制的数量。returned 是实际展示数。中转最多取 5 页，遇到重复游标、数据不全或部分线路失败时请检查 partial。旧 JSON 明细仍使用数组，需完整性提示时优先使用新工具。
- NO_ROUTE 为未查到匹配线路，NO_MATCH 为没有满足筛选条件的方案，SOLD_OUT 为匹配席别没有可售票，INCOMPLETE 为数据不足。工具执行失败时检查 isError 和文本中的 code、retryable。NOT_ON_SALE 由上游或可配置预售窗口判断，预计日期不保证实际开售。上游异常不可解释为无票。

## HTTP 与 Docker

```sh
npm run start:http
# 在另一个终端执行
npm run test:http
```

`http://127.0.0.1:8080/mcp` 提供 Streamable HTTP。旧版 SSE 使用 `/sse` 与 `/message`。请求采用 MCP JSON-RPC。健康探针 `/health` 仅证明进程存活，`/health/detailed` 查看会话池状态。首次真实查询才建立会话，初始 idle 属正常情况。

```sh
docker compose up --build -d 12306-mcp
curl -fsS http://127.0.0.1:8080/health
```

默认只允许本机 Host 和同源浏览器请求。远程部署需配置 ALLOWED_HOSTS，并在网关设置认证、TLS 和访问限制。服务本身没有用户认证。容器对宿主机仅发布回环端口。使用 `--transport stdio` 可以显式覆盖环境变量。配置项见 .env.example，运行前需通过环境或 Node 的 --env-file 加载。站表按日刷新，更新失败优先使用已校验的旧副本。余票不写入磁盘。

## 验证与维护

| 命令 | 范围 |
| --- | --- |
| npm run lint | TypeScript 源码规则 |
| npm test | 构建、模拟会话、业务边界、stdio、HTTP、SSE。离线运行 |
| npm run benchmark | 本机 MCP 调用 120 个参数组合，输出 benchmark-results.json 和 Token 对照 |
| npm run test:live | 显式访问铁路公开页面，检查直达、经停、首批中转。不要并发压测上游 |
| npm run build && npm pack | 创建可在本机安装的 tgz 包 |

样例测试数据不代表当前票额。参见 [测试说明](doc/validation.md) 和 [更新记录](CHANGELOG.md)。首次迁移请先检查 Node 版本、三字码范围及错误处理。部署工作流保留原仓库的镜像发布步骤，请在合并到 main 或 develop 前检查仓库 Secrets。生产部署仅在 Release 且配置 ENABLE_ECS_DEPLOY 时触发，应用前需替换示例 ECS 与健康检查地址。

[MIT](LICENSE) · [提交问题](https://github.com/maozida880/12306-MCP-Server/issues) · 感谢。
