// 临时诊断用配置 —— 在正式配置之上加一层请求日志,用来看 Framer 到底请求了哪些资源。
// 查完就删。启动:npm run dev -- --config vite.config.debug.mts
import base from "./vite.config.ts"

export default {
  ...base,
  plugins: [
    ...(base.plugins ?? []),
    {
      name: "request-logger",
      configureServer(server: any) {
        server.middlewares.use((req: any, res: any, next: any) => {
          const t = new Date().toLocaleTimeString("en-GB")
          const ua = (req.headers["user-agent"] ?? "").slice(0, 40)
          res.on("finish", () => {
            console.log(`[REQ ${t}] ${res.statusCode} ${req.method} ${req.url}  ua="${ua}"`)
          })
          next()
        })
      },
    },
  ],
}
