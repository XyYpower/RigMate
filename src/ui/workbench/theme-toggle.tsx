"use client";

import { useSyncExternalStore } from "react";
import { Moon, Sun } from "lucide-react";

type ThemeMode = "light" | "dark";

const THEME_STORAGE_KEY = "rigmate-theme";
const listeners = new Set<() => void>();

function readTheme(): ThemeMode {
  if (typeof document === "undefined") return "light";
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

function subscribe(callback: () => void): () => void {
  listeners.add(callback);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== THEME_STORAGE_KEY) return;
    const next: ThemeMode = event.newValue === "dark" ? "dark" : "light";
    document.documentElement.dataset.theme = next;
    callback();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(callback);
    window.removeEventListener("storage", onStorage);
  };
}

function applyTheme(next: ThemeMode): void {
  document.documentElement.dataset.theme = next;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch {
    // 隐私模式或禁用存储时仅切换当前会话
  }
  for (const listener of listeners) listener();
}

/** 左侧栏底部双主题分段切换器（浅色 / 暗黑），无首屏水合闪烁。 */
export function ThemeToggle() {
  const theme = useSyncExternalStore(subscribe, readTheme, () => "light");

  return (
    <div className="theme-toggle" role="group" aria-label="切换主题">
      <button
        type="button"
        className={`theme-toggle-btn${theme === "light" ? " active" : ""}`}
        aria-pressed={theme === "light"}
        onClick={() => applyTheme("light")}
      >
        <Sun size={13} strokeWidth={1.85} aria-hidden />
        <span>浅色</span>
      </button>
      <button
        type="button"
        className={`theme-toggle-btn${theme === "dark" ? " active" : ""}`}
        aria-pressed={theme === "dark"}
        onClick={() => applyTheme("dark")}
      >
        <Moon size={13} strokeWidth={1.85} aria-hidden />
        <span>暗黑</span>
      </button>
    </div>
  );
}
