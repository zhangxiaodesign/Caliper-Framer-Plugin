import { defineConfig, type Plugin } from "vite"
import react from "@vitejs/plugin-react"
import mkcert from "vite-plugin-mkcert"
import framer from "vite-plugin-framer"

/**
 * `vite-plugin-framer` 在 `transformIndexHtml` 里注入一段
 * 「// Override Favicon」脚本,把我们的 `/icon.svg` 换成一个 base64 的 Framer logo。
 *
 * 这一段**不是我们写的**,来自官方构建插件(`vite-plugin-framer@1.1.1`
 * 的 `transformIndexHtml`)。这里在它之后(post)删掉「替换 favicon」那一段,
 * 保留「非 Framer 环境检测」那一段。
 *
 * 🔴 匹配不到就**让构建报错**,不要悄悄放过 —— 以后升级 `vite-plugin-framer`、
 * 注入内容变了,我们要第一时间知道。
 */
function stripFaviconOverride(): Plugin {
  return {
    name: "caliper-strip-favicon-override",
    enforce: "post",
    transformIndexHtml: {
      order: "post",
      handler(html: string) {
        const pattern = /\n[ \t]*\/\/ Override Favicon[\s\S]*?link\.href = "[^"]*";/
        if (!pattern.test(html)) {
          throw new Error(
            "caliper-strip-favicon-override: expected the vite-plugin-framer favicon override " +
              "was not found in index.html. The injection format likely changed — update this plugin."
          )
        }
        const next = html.replace(pattern, "")
        if (next.includes("data:image/svg+xml;base64")) {
          throw new Error(
            "caliper-strip-favicon-override: base64 favicon still present after removal."
          )
        }
        return next
      },
    },
  }
}

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react(), mkcert(), framer(), stripFaviconOverride()],
})
