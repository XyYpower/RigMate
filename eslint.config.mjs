import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    ".next-e2e/**",
    // 并行开发时另起的 dev server 构建产物（截图审计用，见 .gitignore）
    ".next-audit/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Local git worktrees (codex/v2-product) and their build artifacts
    ".worktrees/**",
    // 本机其他工具的临时产物（非项目代码）
    ".tmp-ppt/**",
    "tmp-shots/**",
  ]),
]);

export default eslintConfig;
