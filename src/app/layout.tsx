import type { Metadata, Viewport } from "next";
import { WorkbenchShell } from "@/ui/workbench/workbench-shell";
import "./globals.css";

const BRAND_TITLE = "RigMate · PC 装机决策工作台";
const BRAND_DESCRIPTION = "一句话描述装机目标，自动检索已核目录、跑兼容规则，给出可核验的装机方案。";

/** 首屏渲染前同步写入 data-theme，杜绝暗黑模式闪白。 */
const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem("rigmate-theme");document.documentElement.dataset.theme=t==="dark"?"dark":"light";}catch(e){document.documentElement.dataset.theme="light";}})();`;

export const metadata: Metadata = {
  // 内部 Alpha（见 docs/DEPLOYMENT.md）：单实例 localhost 访问，无公网域名
  metadataBase: new URL("http://localhost:3000"),
  title: BRAND_TITLE,
  description: BRAND_DESCRIPTION,
  applicationName: "RigMate",
  openGraph: {
    title: BRAND_TITLE,
    description: BRAND_DESCRIPTION,
    type: "website",
    locale: "zh_CN",
    siteName: "RigMate",
  },
  twitter: {
    card: "summary_large_image",
    title: BRAND_TITLE,
    description: BRAND_DESCRIPTION,
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f8f9fb" },
    { media: "(prefers-color-scheme: dark)", color: "#0a0c10" },
  ],
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>
        <WorkbenchShell>{children}</WorkbenchShell>
      </body>
    </html>
  );
}
