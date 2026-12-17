# 12306 MCP Server

A read-only China Railway search service for MCP clients. Use Node.js 22.12+ and run `npm ci` followed by `npm test`. For local stdio, run `node build/index.js --transport stdio` from the repository root. For ModelScope, use the [npx configuration](deploy/modelscope-12306.json) after verifying the exact package version is available on the target registry. For HTTP run `npm run start:http` and connect to `http://127.0.0.1:8080/mcp`. Keep this unauthenticated server local unless protected by an authenticated gateway.

Use `search-trains` to return up to five options by default, or `recommend-train-trips` for three ranked options. For example, pass the following arguments.

```json
{"from":"北京南站","to":"天津站","date":"tomorrow","seatTypes":["二等座"],"maxPrice":70,"strategy":"cheapest"}
```

A bare Chinese city name matches the city. A named station or station code is exact by default. The boarding day uses China Standard Time. For one transfer specify `mode: "transfer"` and optionally `via`. Cross-station transfers are opt-in. Total fare limits apply across both legs. Check partial before claiming a result is exhaustive. Check isError before interpreting availability. Prices and seats are snapshots, always verify with the official railway service.

`npm run benchmark` exercises a local HTTP server with synthetic data. `npm run test:live` makes a small number of real railway requests and is excluded from CI. See the [Chinese guide](README.md) for parameters and migration details.
